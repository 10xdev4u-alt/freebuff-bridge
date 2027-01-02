import { execFile as execFileCallback } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { asBridgeError } from './errors.js';
import { locateFreebuff, resolveConfigDir, type FreebuffLocation } from './locator.js';
import { redactString } from './redact.js';
import { BRIDGE_NAME, VERSION } from './version.js';

const execFile = promisify(execFileCallback);

export type DoctorCheckName = 'node' | 'native_pty' | 'freebuff_cli' | 'freebuff_version' | 'config_dir' | 'workspace' | 'bridge';
export type DoctorCheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface DoctorCheck {
  name: DoctorCheckName;
  status: DoctorCheckStatus;
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  schemaVersion: 1;
  ok: boolean;
  bridge: { name: string; version: string };
  node: string;
  platform: string;
  workspace: string;
  flags: { trustAgents: boolean; debug: boolean; allowedRoots?: number };
  checks: DoctorCheck[];
  summary: { pass: number; warn: number; fail: number; skip: number };
}

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  cwd?: string;
  /** Run the official CLI with --version (bounded, opt-in; launcher may download). */
  probe?: boolean;
  probeTimeoutMs?: number;
}

function isLauncherPath(file: string): boolean {
  const normalized = file.replace(/\\/g, '/');
  return normalized.endsWith('.js') || normalized.endsWith('.cjs') || normalized.includes('/node_modules/freebuff/');
}

function isInsideGitWorktree(dir: string): boolean {
  let current = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function safeExecMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; killed?: unknown; signal?: unknown; message?: unknown };
    if (record.killed === true) return 'probe timed out';
    if (typeof record.code === 'string' || typeof record.code === 'number') return `exit ${String(record.code)}`;
    if (typeof record.message === 'string' && record.message.length > 0) return record.message.slice(0, 200);
  }
  return 'unknown error';
}

/**
 * Read-only environment diagnostics. Reports presence and paths; never prints
 * environment values, credential contents, or file listings from the config dir.
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const checks: DoctorCheck[] = [];
  const add = (name: DoctorCheckName, status: DoctorCheckStatus, detail: string, hint?: string): void => {
    checks.push({ name, status, detail: redactString(detail), ...(hint ? { hint: redactString(hint) } : {}) });
  };

  // 1. Node.js
  const nodeMajor = Number.parseInt(process.version.replace(/^v/, '').split('.')[0] ?? '0', 10);
  if (nodeMajor >= 22) add('node', 'pass', `${process.version} (requires >=22)`);
  else add('node', 'fail', `${process.version} is too old; requires >=22`, 'Install Node.js 22 or newer and rerun.');

  // 2. Native PTY module
  try {
    const pty = await import('node-pty');
    if (typeof pty.spawn === 'function') {
      add('native_pty', 'pass', 'node-pty loaded and exposes spawn()');
    } else {
      add('native_pty', 'fail', 'node-pty loaded but has no spawn function', 'Reinstall dependencies: npm ci --ignore-scripts (or approve node-pty install scripts).');
    }
  } catch (error) {
    add('native_pty', 'fail', `node-pty failed to load: ${safeExecMessage(error)}`, 'Reinstall dependencies for this Node.js version and architecture.');
  }

  // 3. Official Freebuff CLI resolution
  let location: FreebuffLocation | undefined;
  try {
    location = locateFreebuff({ env, platform, home });
    const launcherNote = isLauncherPath(location.path) ? ' (npm launcher; first run may download the native binary)' : '';
    add('freebuff_cli', 'pass', `${location.source}: ${location.path}${launcherNote}`);
  } catch (error) {
    const bridgeError = asBridgeError(error, 'freebuff_not_installed');
    add('freebuff_cli', 'fail', bridgeError.message, bridgeError.hint ?? 'Install with `npm install -g freebuff` or set FREEBUFF_BIN.');
  }

  // 4. Optional bounded version probe
  if (!options.probe) {
    add('freebuff_version', 'skip', 'not probed (pass --probe to run `freebuff --version`; the npm launcher may download a binary)');
  } else if (!location) {
    add('freebuff_version', 'skip', 'skipped because the Freebuff CLI was not found');
  } else {
    try {
      const result = await execFile(location.path, ['--version'], {
        env,
        timeout: options.probeTimeoutMs ?? 8_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      });
      const version = String(result.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? '(no output)';
      add('freebuff_version', 'pass', `reported ${version.slice(0, 120)}`);
    } catch (error) {
      add('freebuff_version', 'warn', `probe failed: ${safeExecMessage(error)}`, 'Run `freebuff --version` manually; the launcher may need network access to download the native binary.');
    }
  }

  // 5. Config directory presence (never list or read contents)
  try {
    const configDir = resolveConfigDir(env, home);
    try {
      const stat = fs.statSync(configDir);
      if (stat.isDirectory()) add('config_dir', 'pass', `${configDir} (exists; contents not inspected)`);
      else add('config_dir', 'fail', `${configDir} exists but is not a directory`, 'Set FREEBUFF_CONFIG_DIR to an absolute directory.');
    } catch {
      add('config_dir', 'warn', `${configDir} does not exist yet (created by Freebuff on first run/login)`, 'Run `freebuff login` or Freebuff once in a terminal.');
    }
  } catch (error) {
    const bridgeError = asBridgeError(error, 'invalid_input');
    add('config_dir', 'fail', bridgeError.message, bridgeError.hint ?? 'Set FREEBUFF_CONFIG_DIR to an absolute path or unset it.');
  }

  // 6. Default workspace
  const rawWorkspace = env.FREEBUFF_BRIDGE_WORKSPACE?.trim();
  const workspace = rawWorkspace ? path.resolve(cwd, rawWorkspace) : path.resolve(cwd);
  try {
    const stat = fs.statSync(workspace);
    if (!stat.isDirectory()) throw new Error('not a directory');
    const gitNote = isInsideGitWorktree(workspace) ? ', inside a git worktree' : '';
    add('workspace', 'pass', `${workspace} (existing directory${gitNote})`);
  } catch {
    add(
      'workspace',
      'fail',
      `workspace does not exist or is not a directory: ${workspace}`,
      rawWorkspace ? 'Fix FREEBUFF_BRIDGE_WORKSPACE or unset it to use the current directory.' : 'Run the bridge from an existing project directory.',
    );
  }

  // 7. Bridge version
  add('bridge', 'pass', `${BRIDGE_NAME} ${VERSION}`);

  const summary = {
    pass: checks.filter((check) => check.status === 'pass').length,
    warn: checks.filter((check) => check.status === 'warn').length,
    fail: checks.filter((check) => check.status === 'fail').length,
    skip: checks.filter((check) => check.status === 'skip').length,
  };

  const envRoots = env.FREEBUFF_BRIDGE_ALLOWED_ROOTS?.split(path.delimiter).map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  return {
    schemaVersion: 1,
    ok: summary.fail === 0,
    bridge: { name: BRIDGE_NAME, version: VERSION },
    node: process.version,
    platform,
    workspace,
    flags: {
      trustAgents: env.FREEBUFF_BRIDGE_TRUST_AGENTS === '1',
      debug: env.FREEBUFF_BRIDGE_DEBUG === '1',
      ...(envRoots && envRoots.length > 0 ? { allowedRoots: envRoots.length } : {}),
    },
    checks,
    summary,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    `${report.bridge.name} ${report.bridge.version} doctor`,
    `platform: ${report.platform} · node: ${report.node}`,
    `workspace: ${report.workspace}`,
    '',
  ];
  for (const check of report.checks) {
    lines.push(`[${check.status.toUpperCase()}] ${check.name}: ${check.detail}`);
    if (check.hint) lines.push(`       hint: ${check.hint}`);
  }
  lines.push(
    '',
    `summary: ${report.summary.pass} pass, ${report.summary.warn} warn, ${report.summary.fail} fail, ${report.summary.skip} skip`,
    report.ok ? 'result: OK' : 'result: FAILED — resolve the failing checks above',
  );
  return `${lines.join('\n')}\n`;
}
