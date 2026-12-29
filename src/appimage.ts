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
