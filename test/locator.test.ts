import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { BridgeError } from '../src/errors.js';
import { locateFreebuff, resolveConfigDir } from '../src/locator.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-locator-'));
}

function makeExecutable(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
}

test('FREEBUFF_BIN wins and is resolved to an executable path', () => {
  const root = tempDir();
  const bin = path.join(root, 'my-freebuff');
  makeExecutable(bin);
  const found = locateFreebuff({ env: { FREEBUFF_BIN: bin, PATH: '' }, home: root });
  assert.deepEqual(found, { path: bin, source: 'env' });
});

test('an invalid explicit FREEBUFF_BIN fails fast instead of silently falling back', () => {
  const root = tempDir();
  const pathDir = path.join(root, 'bin');
  makeExecutable(path.join(pathDir, 'freebuff'));
  assert.throws(
    () => locateFreebuff({ env: { FREEBUFF_BIN: path.join(root, 'missing'), PATH: pathDir }, home: root }),
    (error: unknown) => error instanceof BridgeError && error.code === 'freebuff_not_installed' && /FREEBUFF_BIN/.test(error.message),
  );
});

test('legacy FREEBUFF_CLI_PATH is honored when FREEBUFF_BIN is unset', () => {
  const root = tempDir();
  const bin = path.join(root, 'legacy-freebuff');
  makeExecutable(bin);
  assert.equal(locateFreebuff({ env: { FREEBUFF_CLI_PATH: bin, PATH: '' }, home: root }).source, 'env');
});

test('native binary in the config dir beats PATH', () => {
  const root = tempDir();
  const configDir = path.join(root, 'config');
  const native = path.join(configDir, 'freebuff');
  const pathDir = path.join(root, 'pathbin');
  makeExecutable(native);
  makeExecutable(path.join(pathDir, 'freebuff'));
  const found = locateFreebuff({ env: { FREEBUFF_CONFIG_DIR: configDir, PATH: pathDir }, home: root, platform: 'linux' });
  assert.deepEqual(found, { path: native, source: 'native' });
});

test('PATH fallback finds the official launcher', () => {
  const root = tempDir();
  const pathDir = path.join(root, 'bin');
  const bin = path.join(pathDir, 'freebuff');
  makeExecutable(bin);
  const found = locateFreebuff({ env: { PATH: `${path.join(root, 'nope')}:${pathDir}` }, home: root, platform: 'linux' });
  assert.deepEqual(found, { path: bin, source: 'path' });
});

test('missing CLI throws a recoverable not-installed error with a hint', () => {
  const root = tempDir();
  assert.throws(
    () => locateFreebuff({ env: { PATH: path.join(root, 'empty') }, home: root, platform: 'linux' }),
    (error: unknown) => error instanceof BridgeError && error.code === 'freebuff_not_installed' && /npm install -g freebuff/.test(error.hint ?? ''),
  );
});

test('resolveConfigDir defaults to ~/.config/manicode and validates overrides', () => {
  assert.equal(resolveConfigDir({}, '/home/tester'), path.join('/home/tester', '.config', 'manicode'));
  assert.equal(resolveConfigDir({ FREEBUFF_CONFIG_DIR: '/tmp/custom' }, '/home/tester'), '/tmp/custom');
  assert.throws(() => resolveConfigDir({ FREEBUFF_CONFIG_DIR: 'relative/path' }, '/home/tester'), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');
});
