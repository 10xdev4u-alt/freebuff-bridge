import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  diffAppImageReports,
  formatAppImageDiffReport,
  parseInspectReportJson,
  type AppImageInspectReport,
} from '../src/appimage.js';
import { BridgeError } from '../src/errors.js';

/** Deterministic 32-bit PRNG (mulberry32) so fuzz cases are reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MARKERS = {
  healthzRoute: true,
  launchTokenHeader: true,
  apiLaunchTokenGuard: true,
  orchestratorReadyLine: true,
  legacyLaunchIdEnvRead: true,
  localMcpBridge: true,
  harnessMcpServer: true,
  mcpConsentBridge: true,
  nativeAcpMarkers: false,
};

const BASE_REPORT = {
  ok: true,
  kind: 'appdir',
  source: '/tmp/base',
  identity: { name: '@codebuff/freebuff-desktop', version: '1.2.3', main: 'electron/main.cjs' },
  desktop: { name: 'Freebuff', exec: 'AppRun --no-sandbox %U', appImageVersion: '1.2.3' },
  hashes: { appAsar: 'a'.repeat(64), orchestrator: 'b'.repeat(64) },
  sizes: { appAsar: 10, orchestrator: 20 },
  markers: MARKERS,
  buildInfo: { builtAt: '2026-01-01T00:00:00.000Z', apiOrigin: 'https://example.test' },
  resources: [{ path: 'resources/app.asar', kind: 'file', size: 10 }],
  warnings: [] as Array<{ level: string; message: string }>,
};

const STRING_POOL = [
  'plain',
  'hello world',
  'foo@example.com',
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  'sk-abcdefghijklmnop',
  'password=hunter2',
  '\u001b[31mred\u001b[0m',
  'bidi\u202etext',
  'zero\u200bwidth',
  '__proto__',
  'constructor',
  'apiKey',
  'x'.repeat(300),
  'y'.repeat(5000),
];

function randomString(rand: () => number, maxParts = 4): string {
  const parts = 1 + Math.floor(rand() * maxParts);
  let out = '';
  for (let i = 0; i < parts; i += 1) out += STRING_POOL[Math.floor(rand() * STRING_POOL.length)]!;
  return out;
}

function randomScalar(rand: () => number): unknown {
  switch (Math.floor(rand() * 7)) {
    case 0:
      return null;
    case 1:
      return rand() < 0.5;
    case 2:
      return Math.floor(rand() * 2000) - 500;
    case 3:
      return rand() * 1.5;
    case 4:
      return {};
    case 5:
      return [];
    default:
      return randomString(rand);
  }
}

function randomValue(rand: () => number, depth: number): unknown {
  if (depth >= 5) return randomScalar(rand);
  const choice = Math.floor(rand() * 10);
  if (choice < 5) return randomScalar(rand);
  if (choice < 7) {
    const items = Math.floor(rand() * 8);
    return Array.from({ length: items }, () => randomValue(rand, depth + 1));
  }
  if (choice < 9) {
    const count = Math.floor(rand() * 8);
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < count; i += 1) {
      const keys = ['a', 'b', 'c', 'password', 'apiKey', '__proto__', '__pro\u200bto__', 'a\u200bb', 'ab', 'builtAt', 'description'];
      obj[keys[Math.floor(rand() * keys.length)]!] = randomValue(rand, depth + 1);
    }
    return obj;
  }
  // Occasionally build a deep chain to probe depth limits without unbounded work.
  let node: unknown = randomScalar(rand);
  const levels = 1 + Math.floor(rand() * 6);
  for (let i = 0; i < levels; i += 1) node = { nested: node };
  return node;
}

function mutateReport(rand: () => number, base: typeof BASE_REPORT): Record<string, unknown> {
  const report: Record<string, unknown> = JSON.parse(JSON.stringify(base));
  const mutations = Math.floor(rand() * 5);
  for (let i = 0; i < mutations; i += 1) {
    switch (Math.floor(rand() * 16)) {
      case 0:
        delete report[['ok', 'kind', 'identity', 'hashes', 'sizes', 'markers', 'resources', 'warnings'][Math.floor(rand() * 8)]!];
        break;
      case 1:
        report.ok = randomScalar(rand);
        break;
      case 2:
        report.kind = randomScalar(rand);
        break;
      case 3:
        (report.markers as Record<string, unknown>)[Object.keys(MARKERS)[Math.floor(rand() * 9)]!] = randomScalar(rand);
        break;
      case 4:
        report.hashes = { appAsar: randomScalar(rand), orchestrator: randomScalar(rand) };
        break;
      case 5:
        report.sizes = { appAsar: randomScalar(rand), orchestrator: randomScalar(rand) };
        break;
      case 6:
        report.resources = Array.from({ length: Math.floor(rand() * 8) + (rand() < 0.15 ? 505 : 0) }, () => ({
          path: rand() < 0.8 ? randomString(rand, 2) : '',
          kind: rand() < 0.7 ? (rand() < 0.5 ? 'file' : 'dir') : randomScalar(rand),
          ...(rand() < 0.5 ? { size: randomScalar(rand) } : {}),
          ...(rand() < 0.5 ? { entries: randomScalar(rand) } : {}),
        }));
        break;
      case 7:
        report.warnings = Array.from({ length: Math.floor(rand() * 4) + (rand() < 0.1 ? 205 : 0) }, () => ({
          level: rand() < 0.6 ? (rand() < 0.5 ? 'warn' : 'error') : randomScalar(rand),
          message: randomScalar(rand),
        }));
        break;
      case 8:
        report.buildInfo = randomValue(rand, 0);
        break;
      case 9:
        report.identity = {
          name: randomScalar(rand),
          version: randomScalar(rand),
          main: randomScalar(rand),
        };
        break;
      case 10:
        report.desktop = {
          name: randomScalar(rand),
          exec: rand() < 0.5 ? `AppRun ${'x'.repeat(310)}` : randomScalar(rand),
          appImageVersion: randomScalar(rand),
        };
        break;
      case 11:
        report.appimage = {
          size: randomScalar(rand),
          sha256: rand() < 0.5 ? 'A'.repeat(64) : randomScalar(rand),
          elf: randomScalar(rand),
          appImageMagic: randomScalar(rand),
          runtimeVersion: randomScalar(rand),
        };
        break;
      case 12:
        report.source = randomScalar(rand);
        break;
      case 13:
        report.extractedDir = randomString(rand);
        break;
      case 14:
        report.unknownField = randomValue(rand, 0);
        break;
      default:
        report.identity = randomScalar(rand);
    }
  }
  return report;
}

const VALID_STRING_POOL = [
  'plain',
  'hello world',
  'foo@example.com',
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  'sk-abcdefghijklmnop',
  'password=hunter2',
  '\u001b[31mred\u001b[0m',
  'bidi\u202etext',
  'zero\u200bwidth',
  '__proto__',
  'constructor',
  'apiKey',
  'x'.repeat(80),
  'y'.repeat(120),
];

function randomValidString(rand: () => number, maxParts = 3): string {
  const parts = 1 + Math.floor(rand() * maxParts);
  const chunks: string[] = [];
  for (let i = 0; i < parts; i += 1) chunks.push(VALID_STRING_POOL[Math.floor(rand() * VALID_STRING_POOL.length)]!);
  return chunks.join(' ').slice(0, 380);
}

function randomHex(rand: () => number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += '0123456789abcdef'[Math.floor(rand() * 16)]!;
  return out;
}

/** Build a schema-valid saved report with hostile but accepted strings for direct diff fuzzing. */
function makeValidRawReport(rand: () => number): Record<string, unknown> {
  const markers: Record<string, boolean> = {};
  for (const key of Object.keys(MARKERS)) markers[key] = rand() < 0.5;
  const resources = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => {
    const kind = rand() < 0.5 ? 'file' : 'dir';
    const resource: Record<string, unknown> = { path: `r-${randomValidString(rand, 2)}`, kind };
    if (kind === 'file' && rand() < 0.8) resource.size = Math.floor(rand() * 5000);
    if (kind === 'dir' && rand() < 0.8) resource.entries = Math.floor(rand() * 50);
    return resource;
  });
  const warnings = Array.from({ length: Math.floor(rand() * 3) }, () => ({
    level: rand() < 0.6 ? 'warn' : 'error',
    message: randomValidString(rand, 2),
  }));
  const buildInfo: Record<string, unknown> = {};
  const buildKeys = ['builtAt', 'apiOrigin', 'apiKey', 'password', 'note', 'nested', 'token', 'commitSha'];
  for (let i = 0; i < 2 + Math.floor(rand() * 5); i += 1) {
    const key = buildKeys[Math.floor(rand() * buildKeys.length)]!;
    buildInfo[key] =
      key === 'nested'
        ? { token: randomValidString(rand, 1), note: randomValidString(rand, 2), deep: { a: { b: randomValidString(rand, 1) } } }
        : randomValidString(rand, 2);
  }
  buildInfo['__pro\u200bto__'] = randomValidString(rand, 1);
  const kind = rand() < 0.5 ? 'appdir' : 'appimage';
  const report: Record<string, unknown> = {
    ok: rand() < 0.7,
    kind,
    source: `/tmp/${randomValidString(rand, 2)}`,
    identity: { name: randomValidString(rand, 2), version: randomValidString(rand, 1), main: randomValidString(rand, 2) },
    desktop: {
      name: randomValidString(rand, 1),
      exec: rand() < 0.5 ? `AppRun --no-sandbox ${'x'.repeat(310)}` : randomValidString(rand, 2),
      appImageVersion: randomValidString(rand, 1),
    },
    hashes: { appAsar: randomHex(rand, 64).toUpperCase(), orchestrator: randomHex(rand, 64) },
    sizes: { appAsar: Math.floor(rand() * 100000), orchestrator: Math.floor(rand() * 100000) },
    markers,
    buildInfo,
    resources,
    warnings,
  };
  if (kind === 'appimage') {
    report.appimage = {
      size: Math.floor(rand() * 1000000),
      sha256: randomHex(rand, 64),
      elf: rand() < 0.8,
      appImageMagic: rand() < 0.8,
      runtimeVersion: randomValidString(rand, 1),
    };
  }
  return report;
}

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
const SECRET_SHAPED = /ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{12,}|password=hunter2/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertNoRawControls(value: unknown, depth = 0): void {
  assert.ok(depth < 20, 'unexpectedly deep output');
  if (typeof value === 'string') {
    assert.equal(CONTROLS.test(value), false, `raw control/bidi/zero-width in string: ${JSON.stringify(value)}`);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoRawControls(item, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    assert.equal(CONTROLS.test(key), false, 'raw control in key');
    assert.equal(FORBIDDEN_KEYS.has(key), false, `forbidden key ${key}`);
    assertNoRawControls(item, depth + 1);
  }
}

function assertValidParsedReport(report: AppImageInspectReport, expectedSource = '/tmp/fuzz-report.json'): void {
  assert.equal(typeof report.ok, 'boolean');
  assert.ok(report.kind === 'appimage' || report.kind === 'appdir');
  assert.equal(report.source, expectedSource);
  assert.equal('extractedDir' in report, false);
  assert.ok(report.resources.length <= 500);
  assert.ok(report.warnings.length <= 200);
  for (const resource of report.resources) {
    assert.equal(typeof resource.path, 'string');
    assert.ok(resource.path.length > 0);
    assert.ok(resource.kind === 'file' || resource.kind === 'dir');
    if (resource.size !== undefined) assert.ok(Number.isSafeInteger(resource.size) && resource.size >= 0);
    if (resource.entries !== undefined) assert.ok(Number.isSafeInteger(resource.entries) && resource.entries >= 0);
  }
  for (const warning of report.warnings) {
    assert.ok(warning.level === 'warn' || warning.level === 'error');
    assert.equal(typeof warning.message, 'string');
  }
  for (const key of Object.keys(MARKERS) as Array<keyof typeof MARKERS>) {
    assert.equal(typeof report.markers[key], 'boolean');
  }
  if (report.hashes.appAsar !== undefined) assert.match(report.hashes.appAsar, /^[0-9a-f]{64}$/);
  if (report.hashes.orchestrator !== undefined) assert.match(report.hashes.orchestrator, /^[0-9a-f]{64}$/);
  for (const value of Object.values(report.sizes)) assert.ok(Number.isSafeInteger(value) && value >= 0);
  if (report.ok) assert.equal(report.warnings.some((warning) => warning.level === 'error'), false);
  if (report.buildInfo) {
    assert.equal(Object.getPrototypeOf(report.buildInfo), null);
    assertNoRawControls(report.buildInfo);
  }
  assertNoRawControls({
    kind: report.kind,
    source: report.source,
    identity: report.identity,
    desktop: report.desktop,
    hashes: report.hashes,
    sizes: report.sizes,
    markers: report.markers,
    resources: report.resources,
    warnings: report.warnings,
    ...(report.appimage ? { appimage: report.appimage } : {}),
  });
}

test('parseInspectReportJson fuzz: mutated reports only return bounded sanitized reports or invalid_input', () => {
  const rand = mulberry32(0x5eed1234);
  let accepted = 0;
  let rejected = 0;
  for (let i = 0; i < 140; i += 1) {
    const mutated = mutateReport(rand, BASE_REPORT);
    let text: string;
    try {
      text = JSON.stringify(mutated);
    } catch {
      continue;
    }
    try {
      const report = parseInspectReportJson(text, { source: '/tmp/fuzz-report.json' });
      accepted += 1;
      assertValidParsedReport(report);
      const selfDiff = diffAppImageReports(report, report);
      assert.equal(selfDiff.ok, report.ok);
      assert.equal(selfDiff.changed, false);
      assert.deepEqual(selfDiff.changes, []);
    } catch (error) {
      if (error instanceof BridgeError) {
        assert.equal(error.code, 'invalid_input', `BridgeError code for case ${i}: ${error.code} (${error.message})`);
        rejected += 1;
      } else {
        assert.fail(`unexpected non-BridgeError from fuzz case ${i}: ${String(error)}`);
      }
    }
  }
  assert.ok(accepted > 0, 'fuzzer should produce some accepted reports');
  assert.ok(rejected > 0, 'fuzzer should produce some rejected reports');
});

test('parseInspectReportJson fuzz: random malformed JSON text throws generic invalid_input only', () => {
  const rand = mulberry32(0xbadc0de);
  const alphabet = '{}[]",:0123456789abcxyz \\\n\t\u001b\u202e\u200b@#';
  for (let i = 0; i < 120; i += 1) {
    const length = Math.floor(rand() * 60);
    let text = '';
    for (let j = 0; j < length; j += 1) text += alphabet[Math.floor(rand() * alphabet.length)]!;
    try {
      const parsed = parseInspectReportJson(text);
      assertValidParsedReport(parsed);
    } catch (error) {
      assert.ok(error instanceof BridgeError, `raw exception for ${JSON.stringify(text)}: ${String(error)}`);
      assert.equal(error.code, 'invalid_input');
      assert.equal(CONTROLS.test(error.message), false, `control chars echoed in error: ${JSON.stringify(error.message)}`);
    }
  }
});

test('diffAppImageReports fuzz: varied valid report pairs keep schema invariants and sanitized text/JSON output', () => {
  const rand = mulberry32(0xd1ff5eed);
  const validReports: AppImageInspectReport[] = [];
  for (let i = 0; i < 10; i += 1) {
    const raw = makeValidRawReport(rand);
    const parsed = parseInspectReportJson(JSON.stringify(raw), { source: '/tmp/fuzz-diff.json' });
    assertValidParsedReport(parsed, '/tmp/fuzz-diff.json');
    validReports.push(parsed);
  }
  assert.ok(validReports.length >= 2, 'expected at least two accepted fuzz reports');

  let changedDiffs = 0;
  let sawResourceChange = false;
  let sawWarningChange = false;
  let sawBuildInfoChange = false;
  let sawIdentityChange = false;
  for (let i = 0; i < 24; i += 1) {
    const before = validReports[i % validReports.length]!;
    const offset = 1 + Math.floor(rand() * (validReports.length - 1));
    const after = validReports[(i + offset) % validReports.length]!;
    const diff = diffAppImageReports(before, after);
    assert.equal(diff.kind, 'appimage_diff');
    assert.equal(diff.ok, before.ok && after.ok);
    assert.equal(diff.changed, diff.changes.length > 0);
    if (diff.changed) changedDiffs += 1;
    const paths = diff.changes.map((change) => change.path);
    assert.deepEqual(paths, [...paths].sort());
    for (const change of diff.changes) {
      assert.equal(typeof change.path, 'string');
      assert.equal(typeof change.expected, 'boolean');
      assert.ok(change.before !== undefined && change.after !== undefined);
      assert.notDeepEqual(change.before, change.after);
      if (change.path.startsWith('resources[')) sawResourceChange = true;
      if (change.path === 'warnings') sawWarningChange = true;
      if (change.path.startsWith('buildInfo.')) sawBuildInfoChange = true;
      if (change.path.startsWith('identity.') || change.path === 'desktop.exec') sawIdentityChange = true;
    }
    const text = formatAppImageDiffReport(diff);
    assert.equal(CONTROLS.test(text), false, 'diff text must not contain raw control/bidi chars');
    assert.doesNotMatch(text, SECRET_SHAPED, 'diff text must not contain unredacted secret-shaped values');
    assertNoRawControls(diff);
    const serialized = JSON.stringify(diff);
    assert.equal(CONTROLS.test(serialized), false, 'diff JSON must not contain raw control/bidi chars');
    assert.doesNotMatch(serialized, SECRET_SHAPED, 'diff JSON must not contain unredacted secret-shaped values');
    const reparsed = JSON.parse(serialized) as typeof diff;
    assert.deepEqual(reparsed.changes, diff.changes);
  }
  assert.ok(changedDiffs > 0, 'expected at least one changed diff');
  assert.ok(sawResourceChange, 'diff pairs should exercise sanitized resource path changes');
  assert.ok(sawWarningChange, 'diff pairs should exercise sanitized warning changes');
  assert.ok(sawBuildInfoChange, 'diff pairs should exercise sanitized buildInfo changes');
  assert.ok(sawIdentityChange, 'diff pairs should exercise sanitized identity/desktop changes');
});
