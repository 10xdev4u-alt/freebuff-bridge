import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BridgeError } from './errors.js';

export type FreebuffLocationSource = 'env' | 'native' | 'path';

export interface FreebuffLocation {
  /** Absolute or PATH-resolved path to the executable the bridge will spawn. */
  path: string;
  source: FreebuffLocationSource;
}

export interface LocateFreebuffOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolve the official CLI config directory the same way the CLI does. */
export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const configured = env.FREEBUFF_CONFIG_DIR?.trim();
  if (configured) {
    if (!path.isAbsolute(configured)) {
      throw new BridgeError('invalid_input', 'FREEBUFF_CONFIG_DIR must be an absolute path.', {
        hint: 'Point FREEBUFF_CONFIG_DIR at an absolute directory or unset it to use ~/.config/manicode.',
      });
    }
    return configured;
  }
  return path.join(home, '.config', 'manicode');
}

function binaryNames(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['freebuff.exe', 'freebuff.cmd', 'freebuff'] : ['freebuff'];
}

/**
 * Find the installed Freebuff CLI. Resolution order:
 *   1. explicit `FREEBUFF_BIN` (preferred) or legacy `FREEBUFF_CLI_PATH`
 *   2. native binary in the Freebuff config dir
 *   3. `freebuff` on PATH
 *
 * The launcher npm installs is accepted (it is the official install path), but
 * the native binary is preferred because spawning the launcher can trigger a
 * download/update. Credential files are never inspected.
 */
export function locateFreebuff(options: LocateFreebuffOptions = {}): FreebuffLocation {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();

  const explicitName = env.FREEBUFF_BIN?.trim() ? 'FREEBUFF_BIN' : env.FREEBUFF_CLI_PATH?.trim() ? 'FREEBUFF_CLI_PATH' : undefined;
  if (explicitName) {
    const explicit = env[explicitName]!.trim();
    const resolved = path.resolve(explicit);
    if (isExecutableFile(resolved, platform)) return { path: resolved, source: 'env' };
    throw new BridgeError('freebuff_not_installed', `${explicitName} does not point to an executable file: ${explicit}`, {
      hint: 'Point FREEBUFF_BIN at the official Freebuff CLI (for example the output of `which freebuff`), or unset it.',
    });
  }

  let configDir: string | undefined;
  try {
    configDir = resolveConfigDir(env, home);
  } catch {
    configDir = undefined;
  }
  if (configDir) {
    for (const name of binaryNames(platform)) {
      const native = path.join(configDir, name);
      if (isExecutableFile(native, platform)) return { path: native, source: 'native' };
    }
  }

  for (const entry of (env.PATH ?? '').split(path.delimiter)) {
    if (!entry) continue;
    for (const name of binaryNames(platform)) {
      const candidate = path.join(entry, name);
      if (isExecutableFile(candidate, platform)) return { path: candidate, source: 'path' };
    }
  }

  throw new BridgeError('freebuff_not_installed', 'The official Freebuff CLI was not found.', {
    hint: 'Install it with `npm install -g freebuff`, run `freebuff login`, or set FREEBUFF_BIN to the executable.',
  });
}
