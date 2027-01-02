import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BridgeError, asBridgeError } from './errors.js';
import { redactString, redactValue } from './redact.js';
import { stripAnsi } from './terminal-screen.js';

const MAX_APPIMAGE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ASAR_BYTES = 512 * 1024 * 1024;
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024;
const MAX_ASAR_FILE_BYTES = 16 * 1024 * 1024;
const MAX_ORCHESTRATOR_BYTES = 256 * 1024 * 1024;
const MAX_ORCHESTRATOR_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_DESKTOP_ENTRY_BYTES = 64 * 1024;
const MAX_EXTRACTED_ENTRIES = 100_000;
const MAX_EXTRACTED_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_EXTRACT_TIMEOUT_MS = 90_000;
const KILL_GRACE_MS = 500;
const VERSION_TIMEOUT_MS = 5_000;

export interface InspectedWarning {
  level: 'warn' | 'error';
  message: string;
}

export interface AppIdentity {
  name?: string;
  version?: string;
  main?: string;
}

export interface AppMarkers {
  healthzRoute: boolean;
  launchTokenHeader: boolean;
  apiLaunchTokenGuard: boolean;
  orchestratorReadyLine: boolean;
  legacyLaunchIdEnvRead: boolean;
  localMcpBridge: boolean;
  harnessMcpServer: boolean;
  mcpConsentBridge: boolean;
  nativeAcpMarkers: boolean;
}

export interface InspectedResource {
  path: string;
  kind: 'file' | 'dir';
  size?: number;
  entries?: number;
}

export interface AppImageFileInfo {
  size: number;
  sha256: string;
  elf: boolean;
  appImageMagic: boolean;
  runtimeVersion?: string;
}

export interface AppImageInspectReport {
  schemaVersion: 1;
  ok: boolean;
  kind: 'appimage' | 'appdir';
  source: string;
  desktop?: { name?: string; exec?: string; appImageVersion?: string };
  identity: AppIdentity;
  hashes: { appAsar?: string; orchestrator?: string };
  sizes: { appAsar?: number; orchestrator?: number };
  markers: AppMarkers;
  buildInfo?: Record<string, unknown>;
  resources: InspectedResource[];
  warnings: InspectedWarning[];
  appimage?: AppImageFileInfo;
  extractedDir?: string;
}

export interface InspectAppImageOptions {
  keepExtracted?: boolean;
  timeoutMs?: number;
  /** Test seam: override where the temporary extraction directory is created. */
  tempRoot?: string;
  /** Test seam: override post-extraction tree caps (defaults 100,000 entries / 4 GiB). */
  extractLimits?: { maxEntries?: number; maxBytes?: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Remove ANSI/VT sequences, terminal/bidi/zero-width controls from untrusted artifact text. */
function stripControlChars(value: string): string {
  // eslint-disable-next-line no-control-regex
  return stripAnsi(value).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2028\u2029\ufeff]/g, '');
}

function sanitizeField(value: string, maxLength = 200): string {
  const clean = stripControlChars(redactString(value)).trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}

/** Resolve `relative` under `rootReal`, refusing symlinks that escape the root. */
function containedPath(rootReal: string, relative: string): string | undefined {
  const candidate = path.join(rootReal, relative);
  try {
    const real = fs.realpathSync(candidate);
    const rel = path.relative(rootReal, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    return real;
  } catch {
    return undefined;
  }
}

async function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function readFilePrefix(filePath: string, maxBytes: number): Buffer {
  const size = fs.statSync(filePath).size;
  const length = Math.min(size, maxBytes);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return buffer;
}

/**
 * Read one file out of an Electron asar archive without unpacking it or trusting
 * its header. The header layout is:
 *   [u32 4][u32 headerPickleSize][u32 headerPayloadSize][u32 jsonLength][json…][pad]
 * File data starts at 8 + headerPickleSize. Every size and offset is bounded
 * against the real file length before any bytes are read.
 */
export async function readAsarFile(
  asarPath: string,
  relativePath: string,
  options: { maxFileBytes?: number; maxHeaderBytes?: number } = {},
): Promise<Buffer> {
  const maxHeaderBytes = options.maxHeaderBytes ?? MAX_ASAR_HEADER_BYTES;
  const maxFileBytes = options.maxFileBytes ?? MAX_ASAR_FILE_BYTES;
  const stat = await fs.promises.stat(asarPath);
  if (!stat.isFile()) throw new Error('asar path is not a file');
  if (stat.size > MAX_ASAR_BYTES) throw new Error(`asar archive is too large (${stat.size} bytes)`);

  const handle = await fs.promises.open(asarPath, 'r');
  try {
    const head = Buffer.alloc(16);
    const headRead = await handle.read(head, 0, 16, 0);
    if (headRead.bytesRead < 16) throw new Error('asar file is shorter than its header');
    const prefix = head.readUInt32LE(0);
    const headerPickleSize = head.readUInt32LE(4);
    const headerPayloadSize = head.readUInt32LE(8);
    const jsonLength = head.readUInt32LE(12);
    if (prefix !== 4) throw new Error('not an asar archive (unexpected header prefix)');
    if (headerPickleSize < 8 || headerPickleSize > maxHeaderBytes) {
      throw new Error(`asar header size is out of range (${headerPickleSize})`);
    }
    if (headerPayloadSize > headerPickleSize || jsonLength === 0 || jsonLength > headerPayloadSize || jsonLength > maxHeaderBytes) {
      throw new Error('asar header lengths are inconsistent');
    }
    const dataOffset = 8 + headerPickleSize;
    if (dataOffset > stat.size || 16 + jsonLength > dataOffset) {
      throw new Error('asar header extends past the end of the file');
    }

    const jsonBuffer = Buffer.alloc(jsonLength);
    const jsonRead = await handle.read(jsonBuffer, 0, jsonLength, 16);
    if (jsonRead.bytesRead !== jsonLength) throw new Error('asar header ended early');
    let header: unknown;
    try {
      header = JSON.parse(jsonBuffer.toString('utf8'));
    } catch {
      throw new Error('asar header is not valid JSON');
    }
    if (!isRecord(header) || !isRecord(header.files)) throw new Error('asar header is missing its file table');

    const segments = relativePath.split('/').filter((segment) => segment.length > 0);
    if (segments.length === 0) throw new Error('asar lookup path is empty');
    let current: Record<string, unknown> = header;
    for (const segment of segments) {
      if (segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0')) {
        throw new Error('asar lookup path contains an unsafe segment');
      }
      const files = current.files;
      if (!isRecord(files)) throw new Error(`asar path is not a directory: ${relativePath}`);
      const next = files[segment];
      if (!isRecord(next)) throw new Error(`file not found in asar: ${relativePath}`);
      current = next;
    }

    if (current.unpacked === true) throw new Error(`file is stored outside the asar archive: ${relativePath}`);
    const size = current.size;
    const offsetText = current.offset;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > maxFileBytes) {
      throw new Error(`asar entry size is invalid or too large: ${relativePath}`);
    }
    if (typeof offsetText !== 'string' || !/^\d+$/.test(offsetText)) throw new Error(`asar entry offset is invalid: ${relativePath}`);
    const offset = Number(offsetText);
    if (!Number.isSafeInteger(offset) || offset > stat.size - dataOffset || size > stat.size - dataOffset - offset) {
      throw new Error(`asar entry points outside the archive: ${relativePath}`);
    }

    const output = Buffer.alloc(size);
    if (size > 0) {
      const read = await handle.read(output, 0, size, dataOffset + offset);
      if (read.bytesRead !== size) throw new Error(`asar entry ended early: ${relativePath}`);
    }
    return output;
  } finally {
    await handle.close();
  }
}

function findAppDirRoot(inputDir: string): string {
  const resolved = path.resolve(inputDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new BridgeError('invalid_input', `Path does not exist: ${inputDir}`);
  }
  if (!stat.isDirectory()) throw new BridgeError('invalid_input', `Not an extracted AppDir (not a directory): ${inputDir}`);
  const hasResources = (candidate: string): boolean => fs.existsSync(path.join(candidate, 'resources', 'app.asar')) || fs.existsSync(path.join(candidate, 'resources', 'orchestrator'));
  if (hasResources(resolved)) return resolved;
  const nested = path.join(resolved, 'squashfs-root');
  if (fs.existsSync(nested) && fs.statSync(nested).isDirectory() && hasResources(nested)) return nested;
  throw new BridgeError('invalid_input', `Not an extracted Freebuff AppDir (no resources/app.asar or resources/orchestrator): ${inputDir}`, {
    hint: 'Pass an AppImage file, an extracted AppDir, or a directory containing squashfs-root.',
  });
}

function parseDesktopEntry(filePath: string): { name?: string; exec?: string; appImageVersion?: string } | undefined {
  let text: string;
  try {
    text = readFilePrefix(filePath, MAX_DESKTOP_ENTRY_BYTES).toString('utf8');
  } catch {
    return undefined;
  }
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]!] = match[2]!.trim();
  }
  const entry: { name?: string; exec?: string; appImageVersion?: string } = {};
  if (values.Name) entry.name = sanitizeField(values.Name);
  if (values.Exec) entry.exec = sanitizeField(values.Exec, 300);
  if (values['X-AppImage-Version']) entry.appImageVersion = sanitizeField(values['X-AppImage-Version'], 80);
  return Object.keys(entry).length > 0 ? entry : undefined;
}

function inspectResources(rootReal: string): InspectedResource[] {
  const known = [
    'resources/app.asar',
    'resources/app-update.yml',
    'resources/bun/bun',
    'resources/node/node',
    'resources/git/bin/git',
    'resources/electron-updater.cjs',
    'resources/orchestrator/orchestrator.js',
    'resources/orchestrator/orchestrator-loader.mjs',
    'resources/orchestrator/orchestrator-bundle.cjs',
    'resources/orchestrator/build-info.json',
    'resources/orchestrator/wasm',
  ];
  const resources: InspectedResource[] = [];
  for (const relative of known) {
    const full = containedPath(rootReal, relative);
    if (!full) continue;
    try {
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        let entries: number | undefined;
        try {
          entries = fs.readdirSync(full).length;
        } catch {
          entries = undefined;
        }
        resources.push({ path: relative, kind: 'dir', ...(entries !== undefined ? { entries } : {}) });
      } else if (stat.isFile()) {
        resources.push({ path: relative, kind: 'file', size: stat.size });
      }
    } catch {
      // Known optional path is absent.
    }
  }
  return resources;
}

function detectMarkers(orchestratorText: string): AppMarkers {
  const has = (needle: string): boolean => orchestratorText.includes(needle);
  return {
    healthzRoute: has('/healthz'),
    launchTokenHeader: has('x-freebuff-launch-id'),
    apiLaunchTokenGuard: has('requiresLaunchToken') && has('checkApiRequest'),
    orchestratorReadyLine: has('[orchestrator-ready]'),
    legacyLaunchIdEnvRead: has('FREEBUFF_LAUNCH_ID'),
    localMcpBridge: has('LocalMcpBridge'),
    harnessMcpServer: has('startFreebuffMcpServer') || has('harness/mcp-server.ts'),
    mcpConsentBridge: has('FREEBUFF_MCP_CONSENT_PORT') || has('mcp-consent.ts'),
    nativeAcpMarkers: has('agent-client-protocol') || has('--acp'),
  };
}

/**
 * Inspect an already-extracted Freebuff AppDir (or a directory containing
 * `squashfs-root`). Pure file reads; nothing is executed and nothing is written.
 */
export async function inspectAppDir(inputDir: string, options: { source?: string; kind?: 'appimage' | 'appdir' } = {}): Promise<AppImageInspectReport> {
  const root = fs.realpathSync(findAppDirRoot(inputDir));
  const warnings: InspectedWarning[] = [];
  const addWarning = (level: InspectedWarning['level'], message: string): void => {
    warnings.push({ level, message: sanitizeField(message, 600) });
  };

  const desktopPath = containedPath(root, 'freebuff.desktop');
  const desktop = desktopPath ? parseDesktopEntry(desktopPath) : undefined;
  const identity: AppIdentity = {};
  const hashes: { appAsar?: string; orchestrator?: string } = {};
  const sizes: { appAsar?: number; orchestrator?: number } = {};

  const asarPath = containedPath(root, 'resources/app.asar');
  if (!asarPath) {
    addWarning('error', 'resources/app.asar: missing or resolves outside the AppDir');
  } else {
    try {
      const stat = fs.statSync(asarPath);
      if (!stat.isFile()) throw new Error('not a file');
      if (stat.size > MAX_ASAR_BYTES) throw new Error(`archive is too large (${stat.size} bytes; limit ${MAX_ASAR_BYTES})`);
      sizes.appAsar = stat.size;
      hashes.appAsar = await hashFile(asarPath);
      try {
        const packageBuffer = await readAsarFile(asarPath, 'package.json');
        let parsed: unknown;
        try {
          parsed = JSON.parse(packageBuffer.toString('utf8'));
        } catch {
          throw new Error('package.json is not valid JSON');
        }
        if (!isRecord(parsed)) throw new Error('package.json is not an object');
        if (typeof parsed.name === 'string') identity.name = sanitizeField(parsed.name);
        if (typeof parsed.version === 'string') identity.version = sanitizeField(parsed.version, 80);
        if (typeof parsed.main === 'string') identity.main = sanitizeField(parsed.main, 200);
        if (!identity.name && !identity.version) addWarning('warn', 'resources/app.asar package.json has no name/version fields');
      } catch (error) {
        addWarning('error', `resources/app.asar package.json: ${errorMessage(error)}`);
      }
    } catch (error) {
      addWarning('error', `resources/app.asar: ${errorMessage(error)}`);
    }
  }

  const orchestratorPath = containedPath(root, 'resources/orchestrator/orchestrator.js');
  let markers: AppMarkers = {
    healthzRoute: false,
    launchTokenHeader: false,
    apiLaunchTokenGuard: false,
    orchestratorReadyLine: false,
    legacyLaunchIdEnvRead: false,
    localMcpBridge: false,
    harnessMcpServer: false,
    mcpConsentBridge: false,
    nativeAcpMarkers: false,
  };
  if (!orchestratorPath) {
    addWarning('error', 'resources/orchestrator/orchestrator.js: missing or resolves outside the AppDir');
  } else {
    try {
      const stat = fs.statSync(orchestratorPath);
      if (!stat.isFile()) throw new Error('not a file');
      if (stat.size > MAX_ORCHESTRATOR_BYTES) {
        throw new Error(`orchestrator.js is too large (${stat.size} bytes; limit ${MAX_ORCHESTRATOR_BYTES})`);
      }
      sizes.orchestrator = stat.size;
      hashes.orchestrator = await hashFile(orchestratorPath);
      const text = readFilePrefix(orchestratorPath, MAX_ORCHESTRATOR_SCAN_BYTES).toString('utf8');
      if (stat.size > MAX_ORCHESTRATOR_SCAN_BYTES) {
        addWarning('warn', `orchestrator.js is ${stat.size} bytes; marker scan was limited to the first ${MAX_ORCHESTRATOR_SCAN_BYTES} bytes`);
      }
      markers = detectMarkers(text);
    } catch (error) {
      addWarning('error', `resources/orchestrator/orchestrator.js: ${errorMessage(error)}`);
    }
  }

  let buildInfo: Record<string, unknown> | undefined;
  try {
    const infoPath = containedPath(root, 'resources/orchestrator/build-info.json');
    if (infoPath) {
      const infoStat = fs.statSync(infoPath);
      if (infoStat.isFile() && infoStat.size <= 64 * 1024) {
        const parsed: unknown = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
        if (isRecord(parsed)) buildInfo = redactValue(parsed, { maxDepth: 3, maxItems: 30, maxString: 200 }) as Record<string, unknown>;
      }
    }
  } catch {
    // build-info.json is optional.
  }

  return {
    schemaVersion: 1,
    ok: !warnings.some((warning) => warning.level === 'error'),
    kind: options.kind ?? 'appdir',
    source: sanitizeField(options.source ?? path.resolve(inputDir), 500),
    ...(desktop ? { desktop } : {}),
    identity,
    hashes,
    sizes,
    markers,
    ...(buildInfo ? { buildInfo } : {}),
    resources: inspectResources(root),
    warnings,
  };
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

function minimalRuntimeEnv(cwd: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '',
    HOME: cwd,
    TMPDIR: cwd,
    TMP: cwd,
    TEMP: cwd,
    LANG: 'C.UTF-8',
    ...(process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
}

/**
 * Run a helper executable with no shell and a minimal environment (never the
 * caller's secrets). The child gets its own process group so a timeout or a
 * lingering background grandchild can be terminated with SIGTERM → SIGKILL.
 */
function runExecutable(file: string, args: string[], options: { cwd: string; timeoutMs: number; maxBuffer?: number }): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const maxBuffer = options.maxBuffer ?? 8 * 1024 * 1024;
    const label = `${path.basename(file)} ${args.join(' ')}`;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: minimalRuntimeEnv(options.cwd),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (error) {
      reject(new Error(`${label} failed to start: ${sanitizeField(errorMessage(error), 200)}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    let timedOut = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;
    let hardTimer: NodeJS.Timeout | undefined;

    const append = (current: string, chunk: Buffer): string => {
      if (current.length >= maxBuffer) {
        truncated = true;
        return current;
      }
      const text = chunk.toString('utf8');
      if (current.length + text.length > maxBuffer) {
        truncated = true;
        return current + text.slice(0, maxBuffer - current.length);
      }
      return current + text;
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });

    const killTree = (signal: NodeJS.Signals): void => {
      const pid = child.pid;
      if (!pid) return;
      if (process.platform !== 'win32') {
        try {
          process.kill(-pid, signal);
        } catch {
          // group already gone
        }
      }
      try {
        process.kill(pid, signal);
      } catch {
        // child already gone
      }
    };
    const finish = (complete: () => void): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (hardTimer) clearTimeout(hardTimer);
      // Even after a clean exit, kill anything left in the helper's process group.
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // no group members left
        }
      }
      complete();
    };
    const timeoutError = (): Error => new Error(`${label} timed out after ${options.timeoutMs} ms`);

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      graceTimer = setTimeout(() => {
        killTree('SIGKILL');
        hardTimer = setTimeout(() => {
          finish(() => reject(timeoutError()));
        }, 250);
      }, KILL_GRACE_MS);
    }, options.timeoutMs);

    child.on('error', (error) => {
      finish(() => reject(new Error(`${label} failed to start: ${sanitizeField(errorMessage(error), 200)}`)));
    });
    child.on('close', (code, signal) => {
      if (timedOut) {
        finish(() => reject(timeoutError()));
        return;
      }
      if (code === 0) {
        finish(() => resolve({ stdout, stderr }));
        return;
      }
      const detail = sanitizeField(stderr.trim().slice(0, 300), 300);
      const status = code !== null ? `exit ${code}` : `signal ${signal ?? 'unknown'}`;
      finish(() => reject(new Error(`${label} failed: ${status}${detail ? ` (${detail})` : ''}${truncated ? ' [output truncated]' : ''}`)));
    });
  });
}

/** Enforce caps on an extracted tree before reading from it (decompression/disk-bomb guard). */
function assertExtractedTreeWithinLimits(rootDir: string, limits: { maxEntries: number; maxBytes: number }): void {
  let entries = 0;
  let bytes = 0;
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    entries += 1;
    if (entries > limits.maxEntries) {
      throw new BridgeError('appimage_failed', `Extracted tree exceeds the safety limit of ${limits.maxEntries} entries.`, {
        hint: 'The AppImage may be malformed or a decompression bomb; inspect it in an isolated environment.',
      });
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      let names: string[];
      try {
        names = fs.readdirSync(current);
      } catch {
        continue;
      }
      for (const name of names) stack.push(path.join(current, name));
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > limits.maxBytes) {
        throw new BridgeError('appimage_failed', `Extracted tree exceeds the safety limit of ${limits.maxBytes} bytes.`, {
          hint: 'The AppImage may be malformed or a decompression bomb; inspect it in an isolated environment.',
        });
      }
    }
  }
}

async function readAppImageFileInfo(filePath: string): Promise<AppImageFileInfo> {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new BridgeError('invalid_input', `AppImage path is not a file: ${filePath}`);
  if (stat.size === 0 || stat.size > MAX_APPIMAGE_BYTES) {
    throw new BridgeError('invalid_input', `AppImage size is out of range (${stat.size} bytes; limit ${MAX_APPIMAGE_BYTES}).`);
  }
  const header = readFilePrefix(filePath, 16);
  const elf = header.length >= 4 && header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
  // AppImage type 2 magic "AI\x02" at offset 8.
  const appImageMagic = header.length >= 11 && header[8] === 0x41 && header[9] === 0x49 && header[10] === 0x02;
  return { size: stat.size, sha256: await hashFile(filePath), elf, appImageMagic };
}

/**
 * Inspect an AppImage or extracted AppDir.
 *
 * For a file: the AppImage runtime is executed only with `--appimage-version`
 * (best-effort) and `--appimage-extract`, inside a private temp cwd; the
 * Electron app and orchestrator are never started. For a directory: only file
 * reads. No network calls, no credentials, no launch secrets.
 */
export async function inspectAppImage(target: string, options: InspectAppImageOptions = {}): Promise<AppImageInspectReport> {
  const resolved = path.resolve(target);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new BridgeError('invalid_input', `Path does not exist: ${target}`);
  }
  if (stat.isDirectory()) {
    return inspectAppDir(resolved, { source: resolved, kind: 'appdir' });
  }
  if (!stat.isFile()) throw new BridgeError('invalid_input', `Unsupported input type (expected AppImage file or AppDir): ${target}`);

  let fileInfo: AppImageFileInfo;
  try {
    fileInfo = await readAppImageFileInfo(resolved);
  } catch (error) {
    throw asBridgeError(error, 'invalid_input');
  }

  const tempRoot = options.tempRoot ?? os.tmpdir();
  fs.mkdirSync(tempRoot, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'freebuff-bridge-appimage-'));
  let keepWorkDir = false;
  try {
    fs.chmodSync(workDir, 0o700);
    let executable = resolved;
    try {
      fs.accessSync(resolved, fs.constants.X_OK);
    } catch {
      // The AppImage runtime ignores a missing +x bit when invoked through its loader,
      // but execFile needs a real executable; copy so the inspected original stays untouched.
      executable = path.join(workDir, 'input.AppImage');
      fs.copyFileSync(resolved, executable);
      fs.chmodSync(executable, 0o700);
    }

    try {
      const versionResult = await runExecutable(executable, ['--appimage-version'], {
        cwd: workDir,
        timeoutMs: VERSION_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
      });
      // The AppImage runtime prints --appimage-version on stderr; accept either stream.
      const line = `${versionResult.stdout}\n${versionResult.stderr}`
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .find((entry) => entry.length > 0);
      if (line) fileInfo.runtimeVersion = sanitizeField(line, 120);
    } catch {
      // Runtime version is optional; extraction below is the authoritative check.
    }

    const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_EXTRACT_TIMEOUT_MS);
    try {
      await runExecutable(executable, ['--appimage-extract'], { cwd: workDir, timeoutMs });
    } catch (error) {
      const looksLikeAppImage = fileInfo.elf && fileInfo.appImageMagic;
      const detail = sanitizeField(errorMessage(error), 300);
      const summary = looksLikeAppImage
        ? `AppImage extraction failed: ${detail}`
        : `Not a valid type-2 AppImage (missing ELF header or AppImage magic at offset 8); extraction failed: ${detail}`;
      throw new BridgeError('appimage_failed', summary, {
        hint: 'Verify this is an executable Type-2 Freebuff AppImage, or pass an already-extracted AppDir to inspect without extraction.',
      });
    }

    const extractedDir = path.join(workDir, 'squashfs-root');
    let extractedStat: fs.Stats | undefined;
    try {
      extractedStat = fs.statSync(extractedDir);
    } catch {
      extractedStat = undefined;
    }
    if (!extractedStat?.isDirectory() || !fs.existsSync(path.join(extractedDir, 'resources'))) {
      throw new BridgeError('appimage_failed', 'AppImage extraction produced no squashfs-root/resources directory.', {
        hint: 'The file may not be a type-2 AppImage or extraction may be unsupported on this platform.',
      });
    }

    assertExtractedTreeWithinLimits(extractedDir, {
      maxEntries: Math.max(1, options.extractLimits?.maxEntries ?? MAX_EXTRACTED_ENTRIES),
      maxBytes: Math.max(1, options.extractLimits?.maxBytes ?? MAX_EXTRACTED_BYTES),
    });

    const report = await inspectAppDir(extractedDir, { source: resolved, kind: 'appimage' });
    report.appimage = fileInfo;
    if (!fileInfo.elf) report.warnings.unshift({ level: 'warn', message: 'Input file is not an ELF executable; extraction succeeded but this is unusual.' });
    if (!fileInfo.appImageMagic) report.warnings.unshift({ level: 'warn', message: 'AppImage type-2 magic (AI\\x02) was not found at offset 8.' });
    report.ok = !report.warnings.some((warning) => warning.level === 'error');
    if (options.keepExtracted) {
      report.extractedDir = extractedDir;
      keepWorkDir = true;
    }
    return report;
  } finally {
    if (!keepWorkDir) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup; the report (if returned) does not point at this directory
      }
    }
  }
}

export function formatAppImageReport(report: AppImageInspectReport): string {
  const safe = (value: string, max = 500): string => sanitizeField(value, max);
  const lines: string[] = ['Freebuff AppImage inspection', `source: ${safe(report.source)}`, `kind: ${report.kind}`];
  const desktopVersion = report.desktop?.appImageVersion ? safe(report.desktop.appImageVersion, 80) : undefined;
  const identity =
    report.identity.name || report.identity.version
      ? `${safe(report.identity.name ?? '(unnamed)', 120)}@${safe(report.identity.version ?? '(unknown)', 80)}`
      : 'unavailable';
  lines.push(`identity: ${identity}${report.identity.main ? ` (main: ${safe(report.identity.main, 160)})` : ''}`);
  if (desktopVersion) {
    const desktopName = report.desktop?.name ? ` (${safe(report.desktop.name, 120)})` : '';
    lines.push(`desktop entry version: ${desktopVersion}${desktopName}`);
  }
  if (report.appimage) {
    const info = report.appimage;
    lines.push(`appimage: ${info.size} bytes · sha256 ${info.sha256}`);
    const runtimeVersion = info.runtimeVersion ? ` · ${safe(info.runtimeVersion, 120)}` : '';
    lines.push(`runtime: ELF=${info.elf ? 'yes' : 'no'} · AppImage-magic=${info.appImageMagic ? 'yes' : 'no'}${runtimeVersion}`);
  }
  if (report.sizes.appAsar !== undefined) lines.push(`app.asar: ${report.sizes.appAsar} bytes${report.hashes.appAsar ? ` · sha256 ${report.hashes.appAsar}` : ''}`);
  if (report.sizes.orchestrator !== undefined) lines.push(`orchestrator.js: ${report.sizes.orchestrator} bytes${report.hashes.orchestrator ? ` · sha256 ${report.hashes.orchestrator}` : ''}`);
  const markerEntries = Object.entries(report.markers).map(([key, value]) => `${key}=${value ? 'yes' : 'no'}`);
  lines.push(`markers (static string checks): ${markerEntries.join(' · ')}`);
  if (report.resources.length > 0) {
    lines.push('resources:');
    for (const resource of report.resources) {
      lines.push(`  ${safe(resource.path, 160)}${resource.kind === 'dir' ? ` (dir${resource.entries !== undefined ? `, ${resource.entries} entries` : ''})` : resource.size !== undefined ? ` (${resource.size} bytes)` : ''}`);
    }
  }
  if (report.buildInfo) lines.push(`build-info: ${safe(JSON.stringify(report.buildInfo), 600)}`);
  if (report.warnings.length > 0) {
    lines.push('warnings:');
    for (const warning of report.warnings) lines.push(`  [${warning.level}] ${safe(warning.message, 600)}`);
  }
  if (report.extractedDir) lines.push(`extracted: ${safe(report.extractedDir, 500)} (kept)`);
  lines.push('', 'Static inspection only: markers are string presence checks, not proof of runtime behavior or security.');
  lines.push(`result: ${report.ok ? 'OK' : 'FAILED'}`);
  return `${lines.join('\n')}\n`;
}

export type AppImageDiffValue = string | number | boolean | null;

export interface AppImageDiffChange {
  path: string;
  before: AppImageDiffValue;
  after: AppImageDiffValue;
  /** True for fields that commonly change on every build (version, hashes, whole-file size). */
  expected: boolean;
}

export interface AppImageDiffSide {
  source: string;
  kind: AppImageInspectReport['kind'];
  ok: boolean;
  identity: AppIdentity;
}

export interface AppImageDiffReport {
  schemaVersion: 1;
  ok: boolean;
  kind: 'appimage_diff';
  before: AppImageDiffSide;
  after: AppImageDiffSide;
  changed: boolean;
  changes: AppImageDiffChange[];
  notes: string[];
  warnings: InspectedWarning[];
}

export type DiffAppImageOptions = Omit<InspectAppImageOptions, 'keepExtracted'>;

const MARKER_ORDER: Array<keyof AppMarkers> = [
  'healthzRoute',
  'launchTokenHeader',
  'apiLaunchTokenGuard',
  'orchestratorReadyLine',
  'legacyLaunchIdEnvRead',
  'localMcpBridge',
  'harnessMcpServer',
  'mcpConsentBridge',
  'nativeAcpMarkers',
];

const EXPECTED_BUILD_INFO_KEYS = new Set(['commitSha', 'builtAt']);

function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (current: unknown): unknown => {
    if (typeof current === 'bigint') return String(current);
    if (current !== null && typeof current === 'object') {
      if (seen.has(current)) return '[circular]';
      seen.add(current);
      if (Array.isArray(current)) return current.map(walk);
      const record = current as Record<string, unknown>;
      const sorted = Object.create(null) as Record<string, unknown>;
      for (const key of Object.keys(record).sort()) sorted[key] = walk(record[key]);
      return sorted;
    }
    return current;
  };
  try {
    return JSON.stringify(walk(value)) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Normalize an untrusted value for safe JSON/text diff output. */
function normalizeDiffValue(value: unknown, maxLength = 300): AppImageDiffValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'string') return sanitizeField(value, maxLength);
  return sanitizeField(stableStringify(value), maxLength);
}

function resourceSignature(resource: InspectedResource | undefined): string | null {
  if (!resource) return null;
  if (resource.kind === 'dir') return `dir (${resource.entries ?? 'unknown'} entries)`;
  return `file (${resource.size ?? 'unknown'} bytes)`;
}

function warningsSignature(warnings: InspectedWarning[]): string | null {
  if (warnings.length === 0) return null;
  return [...warnings].map((warning) => `[${warning.level}] ${warning.message}`).sort().join('; ');
}

function diffSide(report: AppImageInspectReport): AppImageDiffSide {
  const identity: AppIdentity = {};
  if (report.identity.name !== undefined) identity.name = sanitizeField(report.identity.name);
  if (report.identity.version !== undefined) identity.version = sanitizeField(report.identity.version, 80);
  if (report.identity.main !== undefined) identity.main = sanitizeField(report.identity.main, 200);
  return {
    source: sanitizeField(report.source, 500),
    kind: report.kind,
    ok: report.ok,
    identity,
  };
}

/**
 * Diff two inspection reports offline. Pure function: no file access, no
 * execution, no network. `source`, `extractedDir` and warning order are not
 * treated as content; untrusted values and change paths are sanitized.
 */
export function diffAppImageReports(before: AppImageInspectReport, after: AppImageInspectReport): AppImageDiffReport {
  const changes: AppImageDiffChange[] = [];
  const notes: string[] = [];
  const add = (fieldPath: string, beforeValue: unknown, afterValue: unknown, expected = false, maxLength = 300): void => {
    const beforeNormalized = normalizeDiffValue(beforeValue, maxLength);
    const afterNormalized = normalizeDiffValue(afterValue, maxLength);
    if (beforeNormalized === afterNormalized) return;
    changes.push({
      path: sanitizeField(fieldPath, 240),
      before: beforeNormalized,
      after: afterNormalized,
      expected,
    });
  };

  add('kind', before.kind, after.kind);
  add('identity.name', before.identity.name, after.identity.name);
  add('identity.version', before.identity.version, after.identity.version, true);
  add('identity.main', before.identity.main, after.identity.main);
  add('desktop.name', before.desktop?.name, after.desktop?.name);
  add('desktop.exec', before.desktop?.exec, after.desktop?.exec);
  add('desktop.appImageVersion', before.desktop?.appImageVersion, after.desktop?.appImageVersion, true);

  if (before.kind !== after.kind) {
    notes.push(`Input kinds differ (${before.kind} vs ${after.kind}); appimage.* fields are not compared.`);
  } else if (before.kind === 'appimage') {
    add('appimage.size', before.appimage?.size, after.appimage?.size, true);
    add('appimage.sha256', before.appimage?.sha256, after.appimage?.sha256, true);
    add('appimage.elf', before.appimage?.elf, after.appimage?.elf);
    add('appimage.appImageMagic', before.appimage?.appImageMagic, after.appimage?.appImageMagic);
    add('appimage.runtimeVersion', before.appimage?.runtimeVersion, after.appimage?.runtimeVersion);
  }

  add('hashes.appAsar', before.hashes.appAsar, after.hashes.appAsar, true);
  add('hashes.orchestrator', before.hashes.orchestrator, after.hashes.orchestrator, true);
  add('sizes.appAsar', before.sizes.appAsar, after.sizes.appAsar, true);
  add('sizes.orchestrator', before.sizes.orchestrator, after.sizes.orchestrator, true);

  for (const key of MARKER_ORDER) add(`markers.${key}`, before.markers[key], after.markers[key]);

  const beforeBuild = before.buildInfo ?? {};
  const afterBuild = after.buildInfo ?? {};
  for (const key of Array.from(new Set([...Object.keys(beforeBuild), ...Object.keys(afterBuild)])).sort()) {
    add(`buildInfo.${key}`, beforeBuild[key], afterBuild[key], EXPECTED_BUILD_INFO_KEYS.has(key));
  }

  const beforeResources = new Map(before.resources.map((resource) => [resource.path, resource]));
  const afterResources = new Map(after.resources.map((resource) => [resource.path, resource]));
  const resourcePaths = Array.from(new Set([...beforeResources.keys(), ...afterResources.keys()])).sort();
  for (const resourcePath of resourcePaths) {
    add(`resources[${resourcePath}]`, resourceSignature(beforeResources.get(resourcePath)), resourceSignature(afterResources.get(resourcePath)));
  }

  add('warnings', warningsSignature(before.warnings), warningsSignature(after.warnings), false, 600);

  changes.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const warnings: InspectedWarning[] = [
    ...before.warnings.map((warning) => ({ level: warning.level, message: sanitizeField(`before: ${warning.message}`, 650) })),
    ...after.warnings.map((warning) => ({ level: warning.level, message: sanitizeField(`after: ${warning.message}`, 650) })),
  ];

  return {
    schemaVersion: 1,
    ok: before.ok && after.ok,
    kind: 'appimage_diff',
    before: diffSide(before),
    after: diffSide(after),
    changed: changes.length > 0,
    changes,
    notes,
    warnings,
  };
}

export const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_REPORT_RAW_STRING = 4096;
const MAX_REPORT_RAW_KEY = 512;
const MAX_REPORT_RESOURCES = 500;
const MAX_REPORT_WARNINGS = 200;
const MAX_REPORT_BUILD_INFO_KEYS = 30;
const MAX_REPORT_BUILD_INFO_ITEMS = 30;
const MAX_REPORT_BUILD_INFO_DEPTH = 3;
const REDACTED_VALUE = '[redacted]';
const SENSITIVE_BUILD_INFO_KEY = /password|passwd|secret|token|api[_-]?key|authorization|cookie|fingerprint/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

function reportRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new BridgeError('invalid_input', `Invalid inspection report: ${label} must be an object`);
  return value;
}

function reportString(record: Record<string, unknown>, key: string, label: string, maxLength: number): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BridgeError('invalid_input', `Invalid inspection report: ${label} must be a string`);
  if (value.length > MAX_REPORT_RAW_STRING) {
    throw new BridgeError('invalid_input', `Invalid inspection report: ${label} exceeds raw size limit of ${MAX_REPORT_RAW_STRING} characters`);
  }
  return sanitizeField(value, maxLength);
}

function reportNonNegativeInt(record: Record<string, unknown>, key: string, label: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value)) {
    throw new BridgeError('invalid_input', `Invalid inspection report: ${label} must be a non-negative integer`);
  }
  return value;
}

function reportHash(record: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !SHA256_HEX.test(value)) {
    throw new BridgeError('invalid_input', `Invalid inspection report: ${label} must be a 64-character hex SHA-256`);
  }
  return value.toLowerCase();
}

function sanitizeReportBuildInfoString(value: string): string {
  // Match `redactValue(..., { maxString: 200 })` truncation marker so a saved
  // inspect report round-trips unchanged, then strip controls and redact.
  const clipped = value.length > 200 ? `${value.slice(0, 200)}…[truncated]` : value;
  return stripControlChars(redactString(clipped)).trim();
}

function sanitizeReportBuildInfoValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    if (value.length > MAX_REPORT_RAW_STRING) {
      throw new BridgeError('invalid_input', `Invalid inspection report: buildInfo string exceeds raw size limit of ${MAX_REPORT_RAW_STRING} characters`);
    }
    return sanitizeReportBuildInfoString(value);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (depth >= MAX_REPORT_BUILD_INFO_DEPTH) return '[depth-limit]';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_REPORT_BUILD_INFO_ITEMS).map((item) => sanitizeReportBuildInfoValue(item, depth + 1));
  }
  if (isRecord(value)) {
    const out = Object.create(null) as Record<string, unknown>;
    let kept = 0;
    for (const key of Object.keys(value)) {
      if (kept >= MAX_REPORT_BUILD_INFO_KEYS) break;
      if (key.length > MAX_REPORT_RAW_KEY) {
        throw new BridgeError('invalid_input', `Invalid inspection report: buildInfo key exceeds raw size limit of ${MAX_REPORT_RAW_KEY} characters`);
      }
      // Sanitize first: zero-width/control stripping can collapse obfuscated keys
      // (e.g. "__pro\u200bto__") into prototype-sensitive names.
      const safeKey = sanitizeField(key, 200);
      if (!safeKey || safeKey === '__proto__' || safeKey === 'constructor' || safeKey === 'prototype') continue;
      if (Object.prototype.hasOwnProperty.call(out, safeKey)) continue;
      const item = value[key];
      if (item === undefined) continue;
      out[safeKey] = SENSITIVE_BUILD_INFO_KEY.test(safeKey.toLowerCase())
        ? REDACTED_VALUE
        : sanitizeReportBuildInfoValue(item, depth + 1);
      kept += 1;
    }
    return out;
  }
  return null;
}

/**
 * Parse and validate a saved `appimage inspect --json` report for use as a diff
 * baseline. Bounded, strict, read-only. Untrusted strings are sanitized/capped;
 * unknown fields and `extractedDir` are dropped; no artifact code is executed.
 */
export function parseInspectReportJson(text: string, options: { source?: string } = {}): AppImageInspectReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Never echo JSON.parse snippets: they can contain bytes from an arbitrary
    // file the user pointed at (e.g. a symlinked .json path).
    throw new BridgeError('invalid_input', 'Invalid inspection report JSON');
  }
  const root = reportRecord(parsed, 'root');
  if (root.schemaVersion !== undefined && root.schemaVersion !== 1) {
    throw new BridgeError('invalid_input', 'Invalid inspection report: schemaVersion must be 1');
  }
  const kind = root.kind;
  if (kind !== 'appimage' && kind !== 'appdir') throw new BridgeError('invalid_input', 'Invalid inspection report: kind must be "appimage" or "appdir"');
  if (typeof root.ok !== 'boolean') throw new BridgeError('invalid_input', 'Invalid inspection report: ok must be a boolean');
  const source = sanitizeField(options.source ?? (typeof root.source === 'string' ? root.source : 'inspection report'), 500);

  const identityRaw = reportRecord(root.identity, 'identity');
  const identity: AppIdentity = {};
  const identityName = reportString(identityRaw, 'name', 'identity.name', 200);
  const identityVersion = reportString(identityRaw, 'version', 'identity.version', 80);
  const identityMain = reportString(identityRaw, 'main', 'identity.main', 200);
  if (identityName !== undefined) identity.name = identityName;
  if (identityVersion !== undefined) identity.version = identityVersion;
  if (identityMain !== undefined) identity.main = identityMain;

  let desktop: AppImageInspectReport['desktop'];
  if (root.desktop !== undefined) {
    const desktopRaw = reportRecord(root.desktop, 'desktop');
    const parsedDesktop: NonNullable<AppImageInspectReport['desktop']> = {};
    const desktopName = reportString(desktopRaw, 'name', 'desktop.name', 200);
    const desktopExec = reportString(desktopRaw, 'exec', 'desktop.exec', 300);
    const desktopVersion = reportString(desktopRaw, 'appImageVersion', 'desktop.appImageVersion', 80);
    if (desktopName !== undefined) parsedDesktop.name = desktopName;
    if (desktopExec !== undefined) parsedDesktop.exec = desktopExec;
    if (desktopVersion !== undefined) parsedDesktop.appImageVersion = desktopVersion;
    desktop = parsedDesktop;
  }

  const hashesRaw = reportRecord(root.hashes, 'hashes');
  const hashes: AppImageInspectReport['hashes'] = {};
  const appAsarHash = reportHash(hashesRaw, 'appAsar', 'hashes.appAsar');
  const orchestratorHash = reportHash(hashesRaw, 'orchestrator', 'hashes.orchestrator');
  if (appAsarHash !== undefined) hashes.appAsar = appAsarHash;
  if (orchestratorHash !== undefined) hashes.orchestrator = orchestratorHash;

  const sizesRaw = reportRecord(root.sizes, 'sizes');
  const sizes: AppImageInspectReport['sizes'] = {};
  const appAsarSize = reportNonNegativeInt(sizesRaw, 'appAsar', 'sizes.appAsar');
  const orchestratorSize = reportNonNegativeInt(sizesRaw, 'orchestrator', 'sizes.orchestrator');
  if (appAsarSize !== undefined) sizes.appAsar = appAsarSize;
  if (orchestratorSize !== undefined) sizes.orchestrator = orchestratorSize;

  const markersRaw = reportRecord(root.markers, 'markers');
  const markers = {} as AppMarkers;
  for (const key of MARKER_ORDER) {
    const value = markersRaw[key];
    if (typeof value !== 'boolean') throw new BridgeError('invalid_input', `Invalid inspection report: markers.${key} must be a boolean`);
    markers[key] = value;
  }

  let buildInfo: Record<string, unknown> | undefined;
  if (root.buildInfo !== undefined) {
    const buildInfoRaw = reportRecord(root.buildInfo, 'buildInfo');
    buildInfo = sanitizeReportBuildInfoValue(buildInfoRaw, 0) as Record<string, unknown>;
  }

  if (!Array.isArray(root.resources)) throw new BridgeError('invalid_input', 'Invalid inspection report: resources must be an array');
  if (root.resources.length > MAX_REPORT_RESOURCES) {
    throw new BridgeError('invalid_input', `Invalid inspection report: resources exceeds limit of ${MAX_REPORT_RESOURCES} entries`);
  }
  const resources: InspectedResource[] = root.resources.map((item, index) => {
    const record = reportRecord(item, `resources[${index}]`);
    const resourcePath = reportString(record, 'path', `resources[${index}].path`, 200);
    if (!resourcePath) throw new BridgeError('invalid_input', `Invalid inspection report: resources[${index}].path must be a non-empty string`);
    const resourceKind = record.kind;
    if (resourceKind !== 'file' && resourceKind !== 'dir') {
      throw new BridgeError('invalid_input', `Invalid inspection report: resources[${index}].kind must be "file" or "dir"`);
    }
    const resource: InspectedResource = { path: resourcePath, kind: resourceKind };
    const size = reportNonNegativeInt(record, 'size', `resources[${index}].size`);
    const entries = reportNonNegativeInt(record, 'entries', `resources[${index}].entries`);
    if (size !== undefined) resource.size = size;
    if (entries !== undefined) resource.entries = entries;
    return resource;
  });

  if (!Array.isArray(root.warnings)) throw new BridgeError('invalid_input', 'Invalid inspection report: warnings must be an array');
  if (root.warnings.length > MAX_REPORT_WARNINGS) {
    throw new BridgeError('invalid_input', `Invalid inspection report: warnings exceeds limit of ${MAX_REPORT_WARNINGS} entries`);
  }
  const warnings: InspectedWarning[] = root.warnings.map((item, index) => {
    const record = reportRecord(item, `warnings[${index}]`);
    const level = record.level;
    if (level !== 'warn' && level !== 'error') {
      throw new BridgeError('invalid_input', `Invalid inspection report: warnings[${index}].level must be "warn" or "error"`);
    }
    const message = reportString(record, 'message', `warnings[${index}].message`, 600);
    if (message === undefined) throw new BridgeError('invalid_input', `Invalid inspection report: warnings[${index}].message must be a string`);
    return { level, message };
  });

  let appimage: AppImageFileInfo | undefined;
  if (root.appimage !== undefined) {
    const appimageRaw = reportRecord(root.appimage, 'appimage');
    const size = reportNonNegativeInt(appimageRaw, 'size', 'appimage.size');
    const sha256 = reportHash(appimageRaw, 'sha256', 'appimage.sha256');
    if (size === undefined) throw new BridgeError('invalid_input', 'Invalid inspection report: appimage.size must be a non-negative integer');
    if (sha256 === undefined) throw new BridgeError('invalid_input', 'Invalid inspection report: appimage.sha256 must be a 64-character hex SHA-256');
    if (typeof appimageRaw.elf !== 'boolean') throw new BridgeError('invalid_input', 'Invalid inspection report: appimage.elf must be a boolean');
    if (typeof appimageRaw.appImageMagic !== 'boolean') throw new BridgeError('invalid_input', 'Invalid inspection report: appimage.appImageMagic must be a boolean');
    const runtimeVersion = reportString(appimageRaw, 'runtimeVersion', 'appimage.runtimeVersion', 120);
    appimage = {
      size,
      sha256,
      elf: appimageRaw.elf,
      appImageMagic: appimageRaw.appImageMagic,
      ...(runtimeVersion !== undefined ? { runtimeVersion } : {}),
    };
  }

  const ok = root.ok && !warnings.some((warning) => warning.level === 'error');

  return {
    schemaVersion: 1,
    ok,
    kind,
    source,
    ...(desktop !== undefined ? { desktop } : {}),
    identity,
    hashes,
    sizes,
    markers,
    ...(buildInfo !== undefined ? { buildInfo } : {}),
    resources,
    warnings,
    ...(appimage !== undefined ? { appimage } : {}),
  };
}

function readBoundedReportFile(filePath: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const chunks: Buffer[] = [];
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_REPORT_BYTES) {
        throw new BridgeError('invalid_input', `Inspection report is too large (exceeds limit ${MAX_REPORT_BYTES} bytes)`);
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    throw new BridgeError('invalid_input', `Could not read inspection report: ${sanitizeField(errorMessage(error), 200)}`);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // best-effort close
      }
    }
  }
}

async function inspectDiffInput(target: string, options: InspectAppImageOptions): Promise<AppImageInspectReport> {
  const resolved = path.resolve(target);
  if (path.extname(resolved).toLowerCase() === '.json') {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new BridgeError('invalid_input', `Path does not exist: ${target}`);
    }
    if (stat.isFile()) {
      if (stat.size > MAX_REPORT_BYTES) {
        throw new BridgeError('invalid_input', `Inspection report is too large (${stat.size} bytes; limit ${MAX_REPORT_BYTES})`);
      }
      // Bounded read (MAX_REPORT_BYTES + 1 max) avoids a stat -> unbounded readFile TOCTOU.
      const text = readBoundedReportFile(resolved);
      return parseInspectReportJson(text, { source: resolved });
    }
    if (!stat.isDirectory()) {
      throw new BridgeError('invalid_input', `Unsupported input type (expected AppImage, AppDir, or inspection report JSON): ${target}`);
    }
  }
  return inspectAppImage(target, options);
}

/**
 * Diff two targets offline. AppImage/AppDir targets are inspected normally;
 * targets whose path ends in `.json` are parsed as saved `appimage inspect
 * --json` reports (validated, bounded, sanitized, never executed). If both
 * targets resolve to the same path, it is read/inspected once and compared
 * with itself.
 */
export async function diffAppImages(beforeTarget: string, afterTarget: string, options: DiffAppImageOptions = {}): Promise<AppImageDiffReport> {
  const inspectOptions: InspectAppImageOptions = { ...options, keepExtracted: false };
  const before = await inspectDiffInput(beforeTarget, inspectOptions);
  if (path.resolve(beforeTarget) === path.resolve(afterTarget)) return diffAppImageReports(before, before);
  const after = await inspectDiffInput(afterTarget, inspectOptions);
  return diffAppImageReports(before, after);
}

function formatDiffValue(value: AppImageDiffValue): string {
  if (value === null) return '(absent)';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return String(value);
  return JSON.stringify(sanitizeField(value, 600));
}

function formatDiffSideIdentity(identity: AppIdentity): string {
  if (!identity.name && !identity.version) return 'unavailable';
  const main = identity.main ? ` (main: ${sanitizeField(identity.main, 160)})` : '';
  return `${sanitizeField(identity.name ?? '(unnamed)', 120)}@${sanitizeField(identity.version ?? '(unknown)', 80)}${main}`;
}

const MARKDOWN_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '|': '&#124;',
  '`': '&#96;',
  '\\': '&#92;',
  '*': '&#42;',
  '_': '&#95;',
  '[': '&#91;',
  ']': '&#93;',
  '~': '&#126;',
  // Entity `@` plus a static word-break element breaks GFM email autolinks (incl. prerelease
  // versions like `0.16.0-beta` or arbitrary `foo@1.2.3-beta` values) while rendering `@` normally.
  '@': '&#64;<wbr>',
};

/** Escape Markdown/HTML metacharacters and neutralize bare URL/www autolinks. */
function escapeMarkdownFragment(value: string): string {
  return (
    value
      .replace(/[&<>`\\*_\[\]~|@]/g, (ch) => MARKDOWN_ENTITIES[ch]!)
      // GFM autolinks bare `scheme://...` and `www....`; hide the colon/dot so they render literally.
      .replace(/\b([A-Za-z][A-Za-z0-9+.-]*):\/\//g, (_match, scheme: string) => `${scheme}&#58;//`)
      .replace(/\b(www)\./gi, (_match, prefix: string) => `${prefix}&#46;`)
  );
}

/** Sanitize, HTML-entity-escape, and neutralize autolinks for one GFM cell/inline span. */
function escapeMarkdownCell(value: string, maxLength = 600): string {
  return escapeMarkdownFragment(sanitizeField(value.replace(/[\r\n\t]+/g, ' '), maxLength).replace(/\s+/g, ' '));
}

function formatMarkdownDiffValue(value: AppImageDiffValue): string {
  if (value === null) return '(absent)';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return String(value);
  // Quote strings so `true` vs `"yes"` and `null` vs `"(absent)"` cannot collide. Encode
  // literal backslashes and U+2423 open-box characters before replacing spaces with the
  // visible `␣` marker (`&#9251;`), making the mapping injective:
  //   `\` -> `\\`, literal `␣` -> `\␣`, space -> `␣`.
  // This keeps `"a b"` (`"a␣b"`), `"a␣b"` (`"a\␣b"`), and `"a\\b"` distinct after HTML decoding.
  const visible = sanitizeField(value, 600)
    .replace(/\\/g, '\\\\')
    .replace(/\u2423/g, '\\\u2423');
  const escaped = escapeMarkdownFragment(visible);
  return `"${escaped.replace(/ /g, '&#9251;')}"`;
}

function formatMarkdownIdentity(identity: AppIdentity): string {
  if (!identity.name && !identity.version) return 'unavailable';
  const main = identity.main ? ` (main: ${escapeMarkdownCell(identity.main, 200)})` : '';
  // `@` (including this separator) becomes `&#64;<wbr>`, so GFM's email autolink rule cannot
  // treat `name@version` as a mailto link while the rendered identity still shows `@`.
  return `${escapeMarkdownCell(identity.name ?? '(unnamed)', 200)}&#64;<wbr>${escapeMarkdownCell(identity.version ?? '(unknown)', 80)}${main}`;
}

/**
 * Render a GitHub-flavored Markdown inspection summary for CI job summaries/release notes.
 * Uses the same hardened Markdown escaping/neutralization as the diff summary for every
 * untrusted field, resource, warning, buildInfo JSON and enum-like cell.
 */
export function formatAppImageMarkdown(report: AppImageInspectReport): string {
  const result = report.ok ? 'OK' : 'FAILED';
  const presentMarkers = MARKER_ORDER.filter((key) => report.markers[key]).length;
  const lines: string[] = [
    '## Freebuff AppImage inspection',
    '',
    `**Result:** ${result} · **Kind:** ${escapeMarkdownCell(report.kind, 20)} · **Warnings:** ${report.warnings.length} · **Markers:** ${presentMarkers}/${MARKER_ORDER.length} present`,
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Source | ${escapeMarkdownCell(report.source, 500)} |`,
    `| Kind | ${escapeMarkdownCell(report.kind, 20)} |`,
    `| Result | ${result} |`,
    `| Identity | ${formatMarkdownIdentity(report.identity)} |`,
  ];
  const desktopParts: string[] = [];
  if (report.desktop?.name) desktopParts.push(`name: ${escapeMarkdownCell(report.desktop.name, 200)}`);
  if (report.desktop?.exec) desktopParts.push(`exec: ${escapeMarkdownCell(report.desktop.exec, 300)}`);
  if (report.desktop?.appImageVersion) desktopParts.push(`version: ${escapeMarkdownCell(report.desktop.appImageVersion, 80)}`);
  if (desktopParts.length > 0) lines.push(`| Desktop | ${desktopParts.join(' · ')} |`);
  if (report.appimage) {
    const info = report.appimage;
    const runtime = info.runtimeVersion ? ` · runtime ${escapeMarkdownCell(info.runtimeVersion, 120)}` : '';
    lines.push(
      `| AppImage | ${info.size} bytes · sha256 ${escapeMarkdownCell(info.sha256, 64)} · ELF ${info.elf ? 'yes' : 'no'} · magic ${info.appImageMagic ? 'yes' : 'no'}${runtime} |`,
    );
  }
  if (report.sizes.appAsar !== undefined || report.hashes.appAsar !== undefined) {
    const size = report.sizes.appAsar !== undefined ? `${report.sizes.appAsar} bytes` : 'size unknown';
    const hash = report.hashes.appAsar ? ` · sha256 ${escapeMarkdownCell(report.hashes.appAsar, 64)}` : '';
    lines.push(`| app.asar | ${size}${hash} |`);
  }
  if (report.sizes.orchestrator !== undefined || report.hashes.orchestrator !== undefined) {
    const size = report.sizes.orchestrator !== undefined ? `${report.sizes.orchestrator} bytes` : 'size unknown';
    const hash = report.hashes.orchestrator ? ` · sha256 ${escapeMarkdownCell(report.hashes.orchestrator, 64)}` : '';
    lines.push(`| orchestrator.js | ${size}${hash} |`);
  }
  if (report.buildInfo) lines.push(`| Build info | ${escapeMarkdownCell(JSON.stringify(report.buildInfo), 600)} |`);
  if (report.extractedDir) lines.push(`| Extracted | ${escapeMarkdownCell(report.extractedDir, 500)} (kept) |`);

  lines.push('', `### Markers (${MARKER_ORDER.length})`, '', '| Marker | Present |', '| --- | --- |');
  for (const key of MARKER_ORDER) lines.push(`| ${key} | ${report.markers[key] ? 'yes' : 'no'} |`);

  lines.push('', `### Resources (${report.resources.length})`, '');
  if (report.resources.length === 0) {
    lines.push('No known resources found.', '');
  } else {
    lines.push('| Path | Kind | Size / Entries |', '| --- | --- | --- |');
    for (const resource of report.resources.slice(0, 100)) {
      const detail = resource.kind === 'dir' ? `${resource.entries ?? 'unknown'} entries` : resource.size !== undefined ? `${resource.size} bytes` : 'unknown';
      lines.push(
        `| ${escapeMarkdownCell(resource.path, 240)} | ${escapeMarkdownCell(resource.kind, 10)} | ${escapeMarkdownCell(detail, 40)} |`,
      );
    }
    if (report.resources.length > 100) lines.push('', `… and ${report.resources.length - 100} more resources (see --json).`);
    lines.push('');
  }

  if (report.warnings.length > 0) {
    lines.push(`### Warnings (${report.warnings.length})`, '', '| Level | Message |', '| --- | --- |');
    for (const warning of report.warnings) {
      lines.push(`| ${escapeMarkdownCell(warning.level, 20)} | ${escapeMarkdownCell(warning.message, 650)} |`);
    }
    lines.push('');
  }
  lines.push(
    '---',
    'Static inspection only: markers are string presence checks, not proof of runtime behavior or security. This report does not start Electron/orchestrator or call Freebuff services.',
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Render a GitHub-flavored Markdown summary for CI job summaries/release notes.
 * Every untrusted value, path, note and warning is passed through the diff
 * sanitizers, Markdown/HTML-entity escaping, and bare-URL neutralization so table
 * structure, inline formatting, and autolinks cannot be injected by artifact or
 * saved-report content. String values are quoted to stay distinct from
 * booleans/null/numbers, and cells keep the sanitized diff-value length limits.
 */
export function formatAppImageDiffMarkdown(diff: AppImageDiffReport): string {
  const expectedCount = diff.changes.filter((change) => change.expected).length;
  const signalCount = diff.changes.length - expectedCount;
  const result = diff.ok ? (diff.changed ? 'CHANGED' : 'SAME') : 'FAILED';
  const lines: string[] = [
    '## Freebuff AppImage diff',
    '',
    `**Result:** ${result} · **Changes:** ${diff.changes.length} total (${expectedCount} expected, ${signalCount} unexpected signal)`,
    '',
    '| Side | Source | Kind | Identity | Result |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const [label, side] of [['Before', diff.before], ['After', diff.after]] as const) {
    lines.push(
      `| ${label} | ${escapeMarkdownCell(side.source, 500)} | ${escapeMarkdownCell(side.kind, 20)} | ${formatMarkdownIdentity(side.identity)} | ${side.ok ? 'OK' : 'FAILED'} |`,
    );
  }
  lines.push('');
  if (diff.notes.length > 0) {
    lines.push('**Notes:**', '');
    for (const note of diff.notes) lines.push(`- ${escapeMarkdownCell(note, 600)}`);
    lines.push('');
  }
  lines.push(`### Changes (${diff.changes.length})`, '');
  if (diff.changes.length === 0) {
    lines.push('No changes: the inputs are equivalent under the diff rules.', '');
  } else {
    lines.push('| Field | Before | After | Expected |', '| --- | --- | --- | --- |');
    for (const change of diff.changes) {
      lines.push(
        `| ${escapeMarkdownCell(change.path, 300)} | ${formatMarkdownDiffValue(change.before)} | ${formatMarkdownDiffValue(change.after)} | ${change.expected ? 'yes' : 'no'} |`,
      );
    }
    lines.push('');
  }
  if (diff.warnings.length > 0) {
    lines.push(`### Warnings (${diff.warnings.length})`, '', '| Level | Message |', '| --- | --- |');
    for (const warning of diff.warnings) lines.push(`| ${escapeMarkdownCell(warning.level, 20)} | ${escapeMarkdownCell(warning.message, 650)} |`);
    lines.push('');
  }
  lines.push(
    '---',
    'Static inspection only: markers are string presence checks, not proof of runtime behavior or security. `expected` marks fields that commonly change on every build (version, hashes, whole-file size).',
  );
  return `${lines.join('\n')}\n`;
}

export function formatAppImageDiffReport(diff: AppImageDiffReport): string {
  const safe = (value: string, max = 500): string => sanitizeField(value, max);
  const lines: string[] = ['Freebuff AppImage diff'];
  for (const [label, side] of [['before', diff.before], ['after', diff.after]] as const) {
    lines.push(`${label}: ${safe(side.source)} · kind=${side.kind} · identity=${formatDiffSideIdentity(side.identity)} · result=${side.ok ? 'OK' : 'FAILED'}`);
  }
  if (diff.notes.length > 0) {
    lines.push('notes:');
    for (const note of diff.notes) lines.push(`  - ${safe(note, 600)}`);
  }
  if (diff.changes.length === 0) {
    lines.push('changes: none');
  } else {
    lines.push(`changes (${diff.changes.length}):`);
    for (const change of diff.changes) {
      const expected = change.expected ? ' [expected]' : '';
      lines.push(`  ${safe(change.path, 300)}: ${formatDiffValue(change.before)} -> ${formatDiffValue(change.after)}${expected}`);
    }
  }
  if (diff.warnings.length > 0) {
    lines.push('warnings:');
    for (const warning of diff.warnings) lines.push(`  [${warning.level}] ${safe(warning.message, 650)}`);
  }
  lines.push('', 'Static inspection only: markers are string presence checks, not proof of runtime behavior or security.');
  lines.push('Tag [expected] marks fields that commonly change on every build (version, hashes, whole-file size).');
  lines.push(`result: ${diff.ok ? (diff.changed ? 'CHANGED' : 'SAME') : 'FAILED'}`);
  return `${lines.join('\n')}\n`;
}
