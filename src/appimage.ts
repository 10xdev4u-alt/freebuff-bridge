import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BridgeError, asBridgeError } from './errors.js';
import { redactString, redactValue } from './redact.js';

const MAX_APPIMAGE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ASAR_BYTES = 512 * 1024 * 1024;
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024;
const MAX_ASAR_FILE_BYTES = 16 * 1024 * 1024;
const MAX_ORCHESTRATOR_SCAN_BYTES = 64 * 1024 * 1024;
const DEFAULT_EXTRACT_TIMEOUT_MS = 90_000;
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
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]!] = match[2]!.trim();
  }
  const entry: { name?: string; exec?: string; appImageVersion?: string } = {};
  if (values.Name) entry.name = values.Name;
  if (values.Exec) entry.exec = values.Exec;
  if (values['X-AppImage-Version']) entry.appImageVersion = values['X-AppImage-Version'];
  return Object.keys(entry).length > 0 ? entry : undefined;
}

function inspectResources(root: string): InspectedResource[] {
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
    const full = path.join(root, relative);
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
  const root = findAppDirRoot(inputDir);
  const warnings: InspectedWarning[] = [];
  const addWarning = (level: InspectedWarning['level'], message: string): void => {
    warnings.push({ level, message: redactString(message) });
  };

  const desktop = parseDesktopEntry(path.join(root, 'freebuff.desktop'));
  const identity: AppIdentity = {};
  const hashes: { appAsar?: string; orchestrator?: string } = {};
  const sizes: { appAsar?: number; orchestrator?: number } = {};

  const asarPath = path.join(root, 'resources', 'app.asar');
  try {
    const stat = fs.statSync(asarPath);
    if (!stat.isFile()) throw new Error('not a file');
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
      if (typeof parsed.name === 'string') identity.name = parsed.name;
      if (typeof parsed.version === 'string') identity.version = parsed.version;
      if (typeof parsed.main === 'string') identity.main = parsed.main;
      if (!identity.name && !identity.version) addWarning('warn', 'resources/app.asar package.json has no name/version fields');
    } catch (error) {
      addWarning('error', `resources/app.asar package.json: ${errorMessage(error)}`);
    }
  } catch (error) {
    addWarning('error', `resources/app.asar: ${errorMessage(error)}`);
  }

  const orchestratorPath = path.join(root, 'resources', 'orchestrator', 'orchestrator.js');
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
  try {
    const stat = fs.statSync(orchestratorPath);
    if (!stat.isFile()) throw new Error('not a file');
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

  let buildInfo: Record<string, unknown> | undefined;
  try {
    const infoPath = path.join(root, 'resources', 'orchestrator', 'build-info.json');
    const infoStat = fs.statSync(infoPath);
    if (infoStat.isFile() && infoStat.size <= 64 * 1024) {
      const parsed: unknown = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
      if (isRecord(parsed)) buildInfo = redactValue(parsed, { maxDepth: 3, maxItems: 30, maxString: 200 }) as Record<string, unknown>;
    }
  } catch {
    // build-info.json is optional.
  }

  return {
    ok: !warnings.some((warning) => warning.level === 'error'),
    kind: options.kind ?? 'appdir',
    source: redactString(options.source ?? path.resolve(inputDir)),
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

function runExecutable(file: string, args: string[], options: { cwd: string; timeoutMs: number; maxBuffer?: number }): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFileCallback(
      file,
      args,
      { cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const record = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          const reason = record.killed ? `timed out after ${options.timeoutMs} ms` : String(record.code ?? record.message);
          const detail = String(stderr ?? '').trim().slice(0, 300);
          reject(new Error(`${path.basename(file)} ${args.join(' ')} failed: ${reason}${detail ? ` (${detail})` : ''}`));
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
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
      if (line) fileInfo.runtimeVersion = redactString(line).slice(0, 120);
    } catch {
      // Runtime version is optional; extraction below is the authoritative check.
    }

    const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_EXTRACT_TIMEOUT_MS);
    try {
      await runExecutable(executable, ['--appimage-extract'], { cwd: workDir, timeoutMs });
    } catch (error) {
      const looksLikeAppImage = fileInfo.elf && fileInfo.appImageMagic;
      const summary = looksLikeAppImage
        ? `AppImage extraction failed: ${redactString(errorMessage(error))}`
        : `Not a valid type-2 AppImage (missing ELF header or AppImage magic at offset 8); extraction failed: ${redactString(errorMessage(error))}`;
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
  const lines: string[] = ['Freebuff AppImage inspection', `source: ${report.source}`, `kind: ${report.kind}`];
  const desktopVersion = report.desktop?.appImageVersion;
  const identity = report.identity.name || report.identity.version ? `${report.identity.name ?? '(unnamed)'}@${report.identity.version ?? '(unknown)'}` : 'unavailable';
  lines.push(`identity: ${identity}${report.identity.main ? ` (main: ${report.identity.main})` : ''}`);
  if (desktopVersion) lines.push(`desktop entry version: ${desktopVersion}${report.desktop?.name ? ` (${report.desktop.name})` : ''}`);
  if (report.appimage) {
    const info = report.appimage;
    lines.push(`appimage: ${info.size} bytes · sha256 ${info.sha256}`);
    lines.push(`runtime: ELF=${info.elf ? 'yes' : 'no'} · AppImage-magic=${info.appImageMagic ? 'yes' : 'no'}${info.runtimeVersion ? ` · ${info.runtimeVersion}` : ''}`);
  }
  if (report.sizes.appAsar !== undefined) lines.push(`app.asar: ${report.sizes.appAsar} bytes${report.hashes.appAsar ? ` · sha256 ${report.hashes.appAsar}` : ''}`);
  if (report.sizes.orchestrator !== undefined) lines.push(`orchestrator.js: ${report.sizes.orchestrator} bytes${report.hashes.orchestrator ? ` · sha256 ${report.hashes.orchestrator}` : ''}`);
  const markerEntries = Object.entries(report.markers).map(([key, value]) => `${key}=${value ? 'yes' : 'no'}`);
  lines.push(`markers (static string checks): ${markerEntries.join(' · ')}`);
  if (report.resources.length > 0) {
    lines.push('resources:');
    for (const resource of report.resources) {
      lines.push(`  ${resource.path}${resource.kind === 'dir' ? ` (dir${resource.entries !== undefined ? `, ${resource.entries} entries` : ''})` : resource.size !== undefined ? ` (${resource.size} bytes)` : ''}`);
    }
  }
  if (report.buildInfo) lines.push(`build-info: ${JSON.stringify(report.buildInfo)}`);
  if (report.warnings.length > 0) {
    lines.push('warnings:');
    for (const warning of report.warnings) lines.push(`  [${warning.level}] ${warning.message}`);
  }
  if (report.extractedDir) lines.push(`extracted: ${report.extractedDir} (kept)`);
  lines.push('', 'Static inspection only: markers are string presence checks, not proof of runtime behavior or security.');
  lines.push(`result: ${report.ok ? 'OK' : 'FAILED'}`);
  return `${lines.join('\n')}\n`;
}
