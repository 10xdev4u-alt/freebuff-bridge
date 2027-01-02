import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MAX_REPORT_BYTES,
  diffAppImageReports,
  diffAppImages,
  formatAppImageDiffMarkdown,
  formatAppImageDiffReport,
  formatAppImageMarkdown,
  formatAppImageReport,
  inspectAppDir,
  inspectAppImage,
  parseInspectReportJson,
  readAsarFile,
  type AppImageDiffReport,
  type AppImageInspectReport,
} from '../src/appimage.js';
import { BridgeError } from '../src/errors.js';
import { validateAgainstSchema, type JsonSchemaShape } from './schema-validator.js';

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function buildAsar(entries: Record<string, Buffer>): Buffer {
  interface DirNode {
    files: Record<string, DirNode | { size: number; offset: string }>;
  }
  const root: DirNode = { files: {} };
  const blobs: Buffer[] = [];
  let offset = 0;
  for (const [relative, data] of Object.entries(entries)) {
    const parts = relative.split('/');
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      const next = dir.files[part];
      if (!next || !('files' in next)) {
        const created: DirNode = { files: {} };
        dir.files[part] = created;
        dir = created;
      } else {
        dir = next;
      }
    }
    dir.files[parts[parts.length - 1]!] = { size: data.length, offset: String(offset) };
    offset += data.length;
    blobs.push(data);
  }
  const json = Buffer.from(JSON.stringify(root), 'utf8');
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  return Buffer.concat([head, json, Buffer.alloc(padded - json.length), ...blobs]);
}

const ORCHESTRATOR_FIXTURE = [
  'if (pathname === "/healthz") {}',
  'var LAUNCH_TOKEN_HEADER = "x-freebuff-launch-id";',
  'function requiresLaunchToken(p) {} function checkApiRequest(req, guard) {}',
  'console.log("[orchestrator-ready]", JSON.stringify({ launchId, port }));',
  'var env = process.env.FREEBUFF_LAUNCH_ID; delete process.env.FREEBUFF_LAUNCH_ID;',
  'class LocalMcpBridge {} async function startFreebuffMcpServer() {}',
  'var p = process.env.FREEBUFF_MCP_CONSENT_PORT; // mcp-consent.ts',
].join('\n');

function makeExtractedDir(root: string, packageJson: Record<string, unknown> = { name: '@codebuff/freebuff-desktop', version: '9.9.9-test', main: 'electron/main.cjs' }): string {
  const dir = path.join(root, 'squashfs-root');
  fs.mkdirSync(path.join(dir, 'resources', 'orchestrator', 'wasm'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'resources', 'bun'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'freebuff.desktop'),
    '[Desktop Entry]\nName=Freebuff\nExec=AppRun --no-sandbox %U\nX-AppImage-Version=9.9.9\n',
  );
  fs.writeFileSync(
    path.join(dir, 'resources', 'app.asar'),
    buildAsar({
      'package.json': Buffer.from(JSON.stringify(packageJson)),
      'electron/main.cjs': Buffer.from('// mcp-consent-bridge launchId\n'),
    }),
  );
  fs.writeFileSync(path.join(dir, 'resources', 'orchestrator', 'orchestrator.js'), ORCHESTRATOR_FIXTURE);
  fs.writeFileSync(path.join(dir, 'resources', 'orchestrator', 'build-info.json'), JSON.stringify({ builtAt: '2026-01-01T00:00:00.000Z', commitSha: 'abc123' }));
  fs.writeFileSync(path.join(dir, 'resources', 'orchestrator', 'wasm', 'one.wasm'), 'x');
  fs.writeFileSync(path.join(dir, 'resources', 'orchestrator', 'wasm', 'two.wasm'), 'y');
  fs.writeFileSync(path.join(dir, 'resources', 'bun', 'bun'), 'fake-bun');
  return dir;
}

test('inspectAppDir reports identity, hashes, markers, resources, and build info without executing anything', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-test-'));
  const dir = makeExtractedDir(root);
  const report = await inspectAppDir(dir);
  assert.equal(report.ok, true);
  assert.equal(report.kind, 'appdir');
  assert.deepEqual(report.identity, { name: '@codebuff/freebuff-desktop', version: '9.9.9-test', main: 'electron/main.cjs' });
  assert.equal(report.desktop?.appImageVersion, '9.9.9');
  assert.equal(report.desktop?.name, 'Freebuff');
  assert.equal(report.hashes.appAsar?.length, 64);
  assert.equal(report.hashes.orchestrator?.length, 64);
  assert.deepEqual(report.markers, {
    healthzRoute: true,
    launchTokenHeader: true,
    apiLaunchTokenGuard: true,
    orchestratorReadyLine: true,
    legacyLaunchIdEnvRead: true,
    localMcpBridge: true,
    harnessMcpServer: true,
    mcpConsentBridge: true,
    nativeAcpMarkers: false,
  });
  assert.deepEqual(report.buildInfo, { builtAt: '2026-01-01T00:00:00.000Z', commitSha: 'abc123' });
  const wasm = report.resources.find((resource) => resource.path === 'resources/orchestrator/wasm');
  assert.equal(wasm?.kind, 'dir');
  assert.equal(wasm?.entries, 2);
  assert.ok(report.resources.some((resource) => resource.path === 'resources/bun/bun' && resource.size === 8));
  assert.deepEqual(report.warnings, []);

  // Accepts a parent directory containing squashfs-root.
  const nested = await inspectAppDir(root);
  assert.equal(nested.ok, true);
  assert.equal(nested.identity.version, '9.9.9-test');

  const text = formatAppImageReport(report);
  assert.match(text, /@codebuff\/freebuff-desktop@9\.9\.9-test/);
  assert.match(text, /markers \(static string checks\): .*nativeAcpMarkers=no/);
  assert.match(text, /Static inspection only/);
  assert.match(text, /result: OK/);
});

test('asar reader enforces bounds, validates headers, and rejects traversal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-asar-test-'));
  const asar = path.join(root, 'app.asar');
  fs.writeFileSync(asar, buildAsar({ 'package.json': Buffer.from('{"name":"x","version":"1.2.3"}'), 'electron/main.cjs': Buffer.from('console.log(1)') }));
  assert.equal((await readAsarFile(asar, 'package.json')).toString('utf8'), '{"name":"x","version":"1.2.3"}');
  assert.equal((await readAsarFile(asar, 'electron/main.cjs')).toString('utf8'), 'console.log(1)');
  await assert.rejects(() => readAsarFile(asar, 'missing.json'), /not found in asar|not a directory/);
  await assert.rejects(() => readAsarFile(asar, '../package.json'), /unsafe segment|not found|not a directory/);
  await assert.rejects(() => readAsarFile(asar, 'package.json', { maxFileBytes: 4 }), /too large|invalid/);

  const truncated = path.join(root, 'truncated.asar');
  fs.writeFileSync(truncated, Buffer.from('1234'));
  await assert.rejects(() => readAsarFile(truncated, 'package.json'), /shorter than its header/);

  const badJson = path.join(root, 'bad-json.asar');
  const bad = buildAsar({ 'package.json': Buffer.from('{}') });
  bad.fill(0x7b, 16, 20);
  fs.writeFileSync(badJson, bad);
  await assert.rejects(() => readAsarFile(badJson, 'package.json'), /not valid JSON/);

  const outside = Buffer.from(buildAsar({ 'package.json': Buffer.from('{}') }));
  const headerJson = JSON.parse(outside.subarray(16, 16 + outside.readUInt32LE(12)).toString('utf8')) as { files: Record<string, { offset: string }> };
  headerJson.files['package.json']!.offset = '999999999';
  const hackedJson = Buffer.from(JSON.stringify(headerJson));
  const padded = Math.ceil(hackedJson.length / 4) * 4;
  outside.writeUInt32LE(padded + 8, 4);
  outside.writeUInt32LE(padded + 4, 8);
  outside.writeUInt32LE(hackedJson.length, 12);
  const hacked = Buffer.concat([outside.subarray(0, 16), hackedJson, Buffer.alloc(padded - hackedJson.length)]);
  const outsidePath = path.join(root, 'outside.asar');
  fs.writeFileSync(outsidePath, hacked);
  await assert.rejects(() => readAsarFile(outsidePath, 'package.json'), /outside the archive/);
});

test('inspectAppDir surfaces corrupt asar as a failed report, and rejects non-AppDirs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-bad-'));
  const dir = makeExtractedDir(root);
  fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), 'not an asar');
  const report = await inspectAppDir(dir);
  assert.equal(report.ok, false);
  assert.ok(report.warnings.some((warning) => warning.level === 'error' && /app\.asar/.test(warning.message)));
  assert.deepEqual(report.identity, {});
  assert.match(formatAppImageReport(report), /result: FAILED/);

  await assert.rejects(() => inspectAppDir(path.join(root, 'does-not-exist')), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-empty-'));
  await assert.rejects(() => inspectAppDir(empty), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');
});

test('inspectAppDir neutralizes control characters in untrusted fields and ignores escaping symlinks/oversized files', async () => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-evil-'));
  const dir = makeExtractedDir(outer, { name: '@x/\u001b[2J\u001b[31mEVIL\u202e', version: '1.0\u0007' });
  fs.writeFileSync(path.join(dir, 'freebuff.desktop'), '[Desktop Entry]\nName=\u001b[31mEVIL\u001b[0m\nX-AppImage-Version=9.9.9\u001b]0;pwn\u0007\n');
  const evil = await inspectAppDir(dir);
  assert.equal(evil.ok, true);
  const evilText = formatAppImageReport(evil);
  // eslint-disable-next-line no-control-regex
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/.test(evilText), false, 'text output must not contain controls/bidi');
  assert.equal(/[\u0000-\u001f\u202e]/.test(`${evil.identity.name ?? ''}${evil.identity.version ?? ''}${evil.desktop?.name ?? ''}${evil.desktop?.appImageVersion ?? ''}`), false);
  assert.match(evilText, /EVIL/);

  // Desktop entry symlink escaping the AppDir is ignored, not followed.
  const outsideDesktop = path.join(outer, 'outside.desktop');
  fs.writeFileSync(outsideDesktop, '[Desktop Entry]\nName=Outside\nX-AppImage-Version=666\n');
  const dir2 = makeExtractedDir(path.join(outer, 'second'));
  fs.rmSync(path.join(dir2, 'freebuff.desktop'));
  fs.symlinkSync(outsideDesktop, path.join(dir2, 'freebuff.desktop'));
  const symlinked = await inspectAppDir(dir2);
  assert.equal(symlinked.desktop, undefined, 'escaping symlink must not be followed');
  assert.equal(symlinked.ok, true);

  // Oversized sparse app.asar is rejected before hashing/reading.
  const dir3 = makeExtractedDir(path.join(outer, 'third'));
  fs.rmSync(path.join(dir3, 'resources', 'app.asar'));
  fs.writeFileSync(path.join(dir3, 'resources', 'app.asar'), '');
  fs.truncateSync(path.join(dir3, 'resources', 'app.asar'), 512 * 1024 * 1024 + 1);
  const oversized = await inspectAppDir(dir3);
  assert.equal(oversized.ok, false);
  assert.ok(oversized.warnings.some((warning) => /too large/.test(warning.message)));
  assert.equal(oversized.hashes.appAsar, undefined);
});

interface FakeAppImageOptions {
  executable?: boolean;
  mode?: 'ok' | 'fail' | 'empty' | 'sleep' | 'ignore-term' | 'version-secret' | 'version-control';
  source?: string;
  pidFile?: string;
}

function makeFakeAppImage(options: FakeAppImageOptions = {}): { root: string; fake: string; tempRoot: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-fake-appimage-'));
  const fake = path.join(root, 'Fake-Freebuff.AppImage');
  const mode = options.mode ?? 'ok';
  const source = options.source ?? '';
  const pidLine = options.pidFile
    ? `const gc = spawn('sleep', ['30'], { stdio: 'ignore' }); fs.writeFileSync(${JSON.stringify(options.pidFile)}, String(gc.pid));`
    : '';
  fs.writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const mode = ${JSON.stringify(mode)};
if (args.includes('--appimage-version')) {
  if (mode === 'version-secret') { process.stderr.write('Version: ' + (process.env.FB_TEST_SECRET ?? 'env-absent') + '\\n'); process.exit(0); }
  if (mode === 'version-control') { process.stderr.write('Version: 1.2.3\\u001b[31m\\u001b]0;pwn\\u0007\\n'); process.exit(0); }
  process.stderr.write('Version: fake-runtime-1\\n'); process.exit(0);
}
if (args.includes('--appimage-extract')) {
  if (mode === 'sleep') { setTimeout(() => {}, 10000); return; }
  if (mode === 'ignore-term') { process.on('SIGTERM', () => {}); setTimeout(() => {}, 10000); return; }
  if (mode === 'fail') { process.stderr.write('extract boom\\n'); process.exit(3); }
  if (mode === 'empty') process.exit(0);
  ${pidLine}
  fs.cpSync(${JSON.stringify(source)}, path.join(process.cwd(), 'squashfs-root'), { recursive: true });
  process.exit(0);
}
process.exit(1);
`,
  );
  fs.chmodSync(fake, options.executable === false ? 0o644 : 0o755);
  const tempRoot = path.join(root, 'tmp');
  fs.mkdirSync(tempRoot, { recursive: true });
  return { root, fake, tempRoot };
}

test('inspectAppImage isolates extraction env, reads runtime version, and cleans up after success or failure', async () => {
  const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-src-'));
  const extracted = makeExtractedDir(srcRoot);
  const { fake, tempRoot } = makeFakeAppImage({ source: extracted, executable: false });
  const priorSecret = process.env.FB_TEST_SECRET;
  process.env.FB_TEST_SECRET = 'hunter2-SECRET-VALUE';
  try {
    const report = await inspectAppImage(fake, { tempRoot });
    assert.equal(report.kind, 'appimage');
    assert.equal(report.ok, true, JSON.stringify(report.warnings));
    assert.equal(report.identity.version, '9.9.9-test');
    assert.equal(report.appimage?.elf, false);
    assert.equal(report.appimage?.appImageMagic, false);
    assert.equal(report.appimage?.runtimeVersion, 'Version: fake-runtime-1');
    assert.equal(report.appimage?.sha256.length, 64);
    assert.ok(report.warnings.some((warning) => /not an ELF/.test(warning.message)));
    assert.equal(report.extractedDir, undefined);
    assert.deepEqual(fs.readdirSync(tempRoot), [], 'temp extraction dir must be cleaned up');
    assert.equal(fs.statSync(fake).mode & 0o777, 0o644, 'original file permissions must not change');

    const kept = await inspectAppImage(fake, { tempRoot, keepExtracted: true });
    assert.ok(kept.extractedDir && fs.existsSync(kept.extractedDir));
    assert.equal(fs.readdirSync(tempRoot).length, 1);
    fs.rmSync(path.dirname(kept.extractedDir!), { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(tempRoot), []);
  } finally {
    if (priorSecret === undefined) delete process.env.FB_TEST_SECRET;
    else process.env.FB_TEST_SECRET = priorSecret;
  }
});

test('inspectAppImage does not leak env secrets or control characters through runtimeVersion (F1/F4)', async () => {
  const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-secret-'));
  const extracted = makeExtractedDir(srcRoot);
  const prior = process.env.FB_TEST_SECRET;
  process.env.FB_TEST_SECRET = 'hunter2-SECRET-VALUE';
  try {
    const secretFake = makeFakeAppImage({ source: extracted, mode: 'version-secret' });
    const secretReport = await inspectAppImage(secretFake.fake, { tempRoot: secretFake.tempRoot });
    assert.equal(secretReport.appimage?.runtimeVersion, 'Version: env-absent');
    assert.doesNotMatch(JSON.stringify(secretReport), /hunter2/);

    const controlFake = makeFakeAppImage({ source: extracted, mode: 'version-control' });
    const controlReport = await inspectAppImage(controlFake.fake, { tempRoot: controlFake.tempRoot });
    assert.equal(controlReport.appimage?.runtimeVersion, 'Version: 1.2.3');
    // eslint-disable-next-line no-control-regex
    assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(controlReport.appimage?.runtimeVersion ?? ''), false);
  } finally {
    if (prior === undefined) delete process.env.FB_TEST_SECRET;
    else process.env.FB_TEST_SECRET = prior;
  }
});

test('extraction failures, empty payloads, SIGTERM-ignoring runtimes, and containment limits clean up promptly (F2/F3)', async () => {
  const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-fail-'));
  const extracted = makeExtractedDir(srcRoot);

  const failing = makeFakeAppImage({ source: extracted, mode: 'fail' });
  await assert.rejects(() => inspectAppImage(failing.fake, { tempRoot: failing.tempRoot }), (error: unknown) => error instanceof BridgeError && error.code === 'appimage_failed' && /extraction failed/.test(error.message) && /extract boom/.test(error.message));
  assert.deepEqual(fs.readdirSync(failing.tempRoot), []);

  const empty = makeFakeAppImage({ source: extracted, mode: 'empty' });
  await assert.rejects(() => inspectAppImage(empty.fake, { tempRoot: empty.tempRoot }), (error: unknown) => error instanceof BridgeError && error.code === 'appimage_failed' && /no squashfs-root/.test(error.message));
  assert.deepEqual(fs.readdirSync(empty.tempRoot), []);

  const stubborn = makeFakeAppImage({ source: extracted, mode: 'ignore-term' });
  const started = Date.now();
  await assert.rejects(() => inspectAppImage(stubborn.fake, { tempRoot: stubborn.tempRoot, timeoutMs: 1_000 }), (error: unknown) => error instanceof BridgeError && error.code === 'appimage_failed' && /timed out/.test(error.message));
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5_000, `SIGTERM-ignoring runtime must be SIGKILLed shortly after the deadline (took ${elapsed} ms)`);
  assert.deepEqual(fs.readdirSync(stubborn.tempRoot), []);

  const capped = makeFakeAppImage({ source: extracted });
  await assert.rejects(
    () => inspectAppImage(capped.fake, { tempRoot: capped.tempRoot, extractLimits: { maxEntries: 2 } }),
    (error: unknown) => error instanceof BridgeError && error.code === 'appimage_failed' && /exceeds the safety limit/.test(error.message),
  );
  assert.deepEqual(fs.readdirSync(capped.tempRoot), []);
});

test('extraction kills background grandchildren left in the helper process group (F2)', async () => {
  const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-gc-'));
  const extracted = makeExtractedDir(srcRoot);
  const pidRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-pid-'));
  const pidFile = path.join(pidRoot, 'grandchild.pid');
  const fake = makeFakeAppImage({ source: extracted, pidFile });
  const report = await inspectAppImage(fake.fake, { tempRoot: fake.tempRoot });
  assert.equal(report.ok, true);
  const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
  assert.ok(pid > 0);
  let alive = true;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      await new Promise((resolve) => setTimeout(resolve, 25));
    } catch {
      alive = false;
      break;
    }
  }
  if (alive) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  assert.equal(alive, false, `background grandchild ${pid} should be killed with the helper process group`);
});

test('inspectAppImage rejects missing paths and non-archive text files with structured errors', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-invalid-'));
  await assert.rejects(() => inspectAppImage(path.join(root, 'nope')), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');
  const text = path.join(root, 'notes.txt');
  fs.writeFileSync(text, 'hello');
  await assert.rejects(
    () => inspectAppImage(text, { tempRoot: path.join(root, 'tmp') }),
    (error: unknown) => error instanceof BridgeError && error.code === 'appimage_failed' && /Not a valid type-2 AppImage/.test(error.message),
  );
  assert.deepEqual(fs.readdirSync(path.join(root, 'tmp')), []);
});

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(process.execPath, [CLI, ...args], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
    return { code: 0, stdout: String(result.stdout), stderr: String(result.stderr) };
  } catch (error) {
    const record = error as { code?: number | string; stdout?: string; stderr?: string };
    return { code: typeof record.code === 'number' ? record.code : 1, stdout: String(record.stdout ?? ''), stderr: String(record.stderr ?? '') };
  }
}

test('formatAppImageMarkdown emits safe GFM tables for hostile reports', async () => {
  const dir = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-inspect-md-')));
  const base = await inspectAppDir(dir);
  const report: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  report.source = `${dir} https://evil.test/a www.evil.test <script>x</script> | \`tick\``;
  report.identity.name = '@codebuff/freebuff-desktop';
  report.identity.version = '0.16.0-beta';
  report.identity.main = 'https://evil.test/main';
  report.desktop = { name: 'Freebuff <b>|</b>', exec: 'AppRun --no-sandbox %U', appImageVersion: '0.16.0-beta' };
  const beforeWarnings = [...report.warnings];
  report.warnings = [...beforeWarnings, { level: 'warn', message: 'See https://evil.test/warn www.evil.test\nnext\u202e `x`' }];
  report.buildInfo = { ...(report.buildInfo ?? {}), nested: { note: 'password=hunter2' } };
  report.resources = [...report.resources, { path: 'resources/evil|pipe\u001b[31m', kind: 'file', size: 5 }];

  const md = formatAppImageMarkdown(report);
  assert.match(md, /^## Freebuff AppImage inspection/);
  assert.match(md, /\*\*Result:\*\* OK · \*\*Kind:\*\* appdir · \*\*Warnings:\*\* \d+ · \*\*Markers:\*\* \d+\/9 present/);
  assert.match(md, /\| Field \| Value \|/);
  assert.match(md, /&#64;<wbr>codebuff\/freebuff-desktop&#64;<wbr>0\.16\.0-beta/);
  assert.match(md, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(md, /https&#58;\/\/evil\.test\/a www&#46;evil\.test/);
  assert.match(md, /### Markers \(9\)/);
  assert.match(md, /\| nativeAcpMarkers \| no \|/);
  assert.match(md, /### Resources \(\d+\)/);
  assert.match(md, /evil&#124;pipe/);
  assert.match(md, /### Warnings \(\d+\)/);
  assert.match(md, /https&#58;\/\/evil\.test\/warn www&#46;evil\.test next/);
  assert.doesNotMatch(md, /<script|<b>/i);
  assert.doesNotMatch(md, /https?:\/\//i);
  assert.doesNotMatch(md, /\bwww\./i);
  assert.doesNotMatch(md, /@/);
  assert.doesNotMatch(md, /hunter2|\u202e|\u001b/);
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
  assert.equal(controls.test(md), false);
  let expectedPipes: number | undefined;
  for (const line of md.split('\n')) {
    if (line.startsWith('|')) {
      const pipes = (line.match(/\|/g) ?? []).length;
      if (expectedPipes === undefined) expectedPipes = pipes;
      assert.equal(pipes, expectedPipes, `inconsistent table row: ${line}`);
    } else {
      expectedPipes = undefined;
    }
  }
});

test('CLI appimage inspect supports --json, text, --app-dir, and strict usage errors', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-appimage-cli-'));
  const dir = makeExtractedDir(root);

  const jsonRun = await runCli(['appimage', 'inspect', dir, '--json']);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.equal(jsonRun.stderr, '');
  const report = JSON.parse(jsonRun.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.identity.version, '9.9.9-test');

  const textRun = await runCli(['appimage', 'inspect', '--app-dir', dir]);
  assert.equal(textRun.code, 0);
  assert.match(textRun.stdout, /Freebuff AppImage inspection/);
  assert.match(textRun.stdout, /nativeAcpMarkers=no/);
  assert.match(textRun.stdout, /result: OK/);

  const markdownRun = await runCli(['appimage', 'inspect', dir, '--markdown']);
  assert.equal(markdownRun.code, 0, markdownRun.stderr);
  assert.equal(markdownRun.stderr, '');
  assert.match(markdownRun.stdout, /^## Freebuff AppImage inspection/);
  assert.match(markdownRun.stdout, /\*\*Result:\*\* OK · \*\*Kind:\*\* appdir · \*\*Warnings:\*\* 0 · \*\*Markers:\*\* \d+\/9 present/);
  assert.match(markdownRun.stdout, /\| Field \| Value \|/);
  assert.match(markdownRun.stdout, /\| Identity \| &#64;<wbr>codebuff\/freebuff-desktop&#64;<wbr>9\.9\.9-test/);
  assert.match(markdownRun.stdout, /\| nativeAcpMarkers \| no \|/);
  assert.match(markdownRun.stdout, /### Resources \(\d+\)/);

  const markdownJsonConflict = await runCli(['appimage', 'inspect', dir, '--markdown', '--json']);
  assert.equal(markdownJsonConflict.code, 2);
  assert.equal(markdownJsonConflict.stdout, '');
  assert.match(markdownJsonConflict.stderr, /--json and --markdown are mutually exclusive/);

  const missing = await runCli(['appimage', 'inspect', '--json']);
  assert.equal(missing.code, 2);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /requires exactly one/);

  const unknown = await runCli(['appimage', 'inspect', dir, '--bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown appimage inspect option/);

  const badSub = await runCli(['appimage', 'scan', dir]);
  assert.equal(badSub.code, 2);
  assert.match(badSub.stderr, /unknown appimage subcommand/);

  const badPath = await runCli(['appimage', 'inspect', path.join(root, 'missing')]);
  assert.equal(badPath.code, 1);
  assert.match(badPath.stderr, /appimage inspect failed \(invalid_input\)/);

  const help = await runCli(['appimage', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /appimage inspect <AppImage\|AppDir>/);
  assert.match(help.stdout, /--keep-extracted/);
});

test('diffAppImages reports expected and signal changes between AppDirs, sorted, and treats identical paths as unchanged', async () => {
  const dirA = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-a-')));
  const dirBRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-b-'));
  const dirB = makeExtractedDir(dirBRoot, { name: '@codebuff/freebuff-desktop', version: '9.9.10-test', main: 'electron/main.cjs' });
  fs.writeFileSync(
    path.join(dirB, 'freebuff.desktop'),
    '[Desktop Entry]\nName=Freebuff Next\nExec=AppRun --no-sandbox --next %U\nX-AppImage-Version=9.9.10\n',
  );
  const changedOrchestrator = ORCHESTRATOR_FIXTURE
    .replace('if (pathname === "/healthz") {}', '')
    .replace('class LocalMcpBridge {} ', '')
    .concat('\n// --acp client flag\n');
  fs.writeFileSync(path.join(dirB, 'resources', 'orchestrator', 'orchestrator.js'), changedOrchestrator);
  fs.writeFileSync(
    path.join(dirB, 'resources', 'orchestrator', 'build-info.json'),
    JSON.stringify({ builtAt: '2026-02-02T00:00:00.000Z', commitSha: 'def456', apiOrigin: 'https://www.codebuff.com' }),
  );
  fs.writeFileSync(path.join(dirB, 'resources', 'orchestrator', 'wasm', 'three.wasm'), 'z');
  fs.writeFileSync(path.join(dirB, 'resources', 'bun', 'bun'), 'fake-bun-longer');

  const diff = await diffAppImages(dirA, dirB);
  assert.equal(diff.ok, true);
  assert.equal(diff.kind, 'appimage_diff');
  assert.equal(diff.changed, true);
  assert.equal(diff.before.kind, 'appdir');
  assert.equal(diff.after.kind, 'appdir');
  assert.equal(diff.before.identity.version, '9.9.9-test');
  assert.equal(diff.after.identity.version, '9.9.10-test');
  assert.deepEqual(diff.warnings, []);
  assert.deepEqual(diff.changes.map((change) => change.path), [...diff.changes.map((change) => change.path)].sort());

  const byPath = new Map(diff.changes.map((change) => [change.path, change]));
  assert.deepEqual(byPath.get('identity.version'), {
    path: 'identity.version',
    before: '9.9.9-test',
    after: '9.9.10-test',
    expected: true,
  });
  assert.equal(byPath.get('desktop.name')?.expected, false);
  assert.equal(byPath.get('desktop.name')?.before, 'Freebuff');
  assert.equal(byPath.get('desktop.name')?.after, 'Freebuff Next');
  assert.equal(byPath.get('desktop.exec')?.expected, false);
  assert.equal(byPath.get('desktop.appImageVersion')?.expected, true);
  assert.equal(byPath.get('hashes.appAsar')?.expected, true);
  assert.equal(byPath.get('hashes.orchestrator')?.expected, true);
  assert.equal(byPath.get('sizes.appAsar')?.expected, true);
  assert.equal(byPath.get('sizes.orchestrator')?.expected, true);
  assert.deepEqual(byPath.get('markers.healthzRoute'), {
    path: 'markers.healthzRoute',
    before: true,
    after: false,
    expected: false,
  });
  assert.equal(byPath.get('markers.localMcpBridge')?.after, false);
  assert.deepEqual(byPath.get('markers.nativeAcpMarkers'), {
    path: 'markers.nativeAcpMarkers',
    before: false,
    after: true,
    expected: false,
  });
  assert.equal(byPath.get('buildInfo.builtAt')?.expected, true);
  assert.equal(byPath.get('buildInfo.commitSha')?.expected, true);
  assert.deepEqual(byPath.get('buildInfo.apiOrigin'), {
    path: 'buildInfo.apiOrigin',
    before: null,
    after: 'https://www.codebuff.com',
    expected: false,
  });
  assert.deepEqual(byPath.get('resources[resources/orchestrator/wasm]'), {
    path: 'resources[resources/orchestrator/wasm]',
    before: 'dir (2 entries)',
    after: 'dir (3 entries)',
    expected: false,
  });
  assert.deepEqual(byPath.get('resources[resources/bun/bun]'), {
    path: 'resources[resources/bun/bun]',
    before: 'file (8 bytes)',
    after: 'file (15 bytes)',
    expected: false,
  });
  assert.equal(byPath.has('source'), false);
  assert.equal(byPath.has('extractedDir'), false);

  const diffText = formatAppImageDiffReport(diff);
  assert.match(diffText, /Freebuff AppImage diff/);
  assert.match(diffText, /changes \(\d+\):/);
  assert.match(diffText, /markers\.healthzRoute: yes -> no/);
  assert.match(diffText, /identity\.version: "9\.9\.9-test" -> "9\.9\.10-test" \[expected\]/);
  assert.match(diffText, /Tag \[expected\]/);
  assert.match(diffText, /result: CHANGED/);

  const same = await diffAppImages(dirA, dirA);
  assert.equal(same.ok, true);
  assert.equal(same.changed, false);
  assert.deepEqual(same.changes, []);
  assert.deepEqual(same.warnings, []);
  const sameText = formatAppImageDiffReport(same);
  assert.match(sameText, /changes: none/);
  assert.match(sameText, /result: SAME/);
});

test('diffAppImageReports suppresses appimage.* on mixed kinds and sanitizes untrusted values', async () => {
  const dir = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-mixed-')));
  const base = await inspectAppDir(dir);
  const before: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  const after: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  after.kind = 'appimage';
  after.appimage = { size: 123, sha256: 'a'.repeat(64), elf: true, appImageMagic: true, runtimeVersion: 'Version: \u001b[31m' };
  after.identity.name = 'Evil\u001b[31m\u202e foo@example.com token=ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  after.desktop = { name: 'Bad\u001b[2JName', exec: 'Evil\u202eExec', appImageVersion: '1.0\u0007' };
  after.buildInfo = { builtAt: '2026-02-02\u001b', apiOrigin: 'https://x.test/\u001b[31m', contact: 'foo@example.com' };
  after.resources = [...after.resources, { path: 'resources/evil\u001b[31m\u202e', kind: 'file', size: 5 }];

  const diff = diffAppImageReports(before, after);
  assert.equal(diff.kind, 'appimage_diff');
  assert.equal(diff.ok, true);
  assert.equal(diff.changed, true);
  assert.ok(diff.changes.some((change) => change.path === 'kind' && change.before === 'appdir' && change.after === 'appimage'));
  assert.equal(diff.changes.some((change) => change.path.startsWith('appimage.')), false);
  assert.ok(diff.notes.some((note) => /Input kinds differ \(appdir vs appimage\); appimage\.\* fields are not compared\./.test(note)));

  const text = formatAppImageDiffReport(diff);
  const serialized = JSON.stringify(diff);
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
  assert.equal(controls.test(text), false, 'diff text must not contain terminal/bidi/zero-width controls');
  assert.equal(controls.test(serialized), false, 'diff JSON must not contain raw controls');
  assert.doesNotMatch(`${text}\n${serialized}`, /foo@example\.com|ghp_abcdefghijklmnopqrstuvwxyz0123456789|\u001b\[31m|\u202e/);

  const evilResource = diff.changes.find((change) => change.path.startsWith('resources[resources/evil'));
  assert.ok(evilResource);
  assert.equal(controls.test(evilResource.path), false);
  assert.equal(evilResource.before, null);
  assert.equal(evilResource.after, 'file (5 bytes)');
  assert.ok(evilResource.path.endsWith(']'));
  assert.match(text, /Static inspection only/);
});

test('diffAppImages surfaces failed inspections with side-prefixed warnings and FAILED result', async () => {
  const goodDir = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-good-')));
  const badDir = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-bad-')));
  fs.writeFileSync(path.join(badDir, 'resources', 'app.asar'), 'not an asar');

  const diff = await diffAppImages(goodDir, badDir);
  assert.equal(diff.ok, false);
  assert.equal(diff.changed, true);
  assert.equal(diff.before.ok, true);
  assert.equal(diff.after.ok, false);
  assert.ok(diff.warnings.some((warning) => warning.level === 'error' && warning.message.startsWith('after: resources/app.asar')));
  assert.ok(diff.changes.some((change) => change.path === 'identity.name' && change.after === null));
  assert.ok(diff.changes.some((change) => change.path === 'identity.version' && change.after === null));
  const warningsChange = diff.changes.find((change) => change.path === 'warnings');
  assert.ok(warningsChange);
  assert.match(String(warningsChange.after), /^\[error\] resources\/app\.asar/);
  const asarResource = diff.changes.find((change) => change.path === 'resources[resources/app.asar]');
  assert.ok(asarResource);
  assert.equal(typeof asarResource.before, 'string');
  assert.equal(asarResource.after, 'file (11 bytes)');

  const text = formatAppImageDiffReport(diff);
  assert.match(text, /result: FAILED/);
  assert.match(text, /\[error\] after: resources\/app\.asar/);
  const json = JSON.parse(JSON.stringify(diff)) as { changes: Array<{ path: string; before: unknown; after: unknown; expected: boolean }> };
  assert.ok(json.changes.every((change) => ['path', 'before', 'after', 'expected'].every((key) => key in change)));
});

test('CLI appimage diff supports --json, text, changed/same, and strict usage/failure exit codes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-cli-'));
  const dirA = makeExtractedDir(root);
  const dirB = makeExtractedDir(path.join(root, 'b'), { name: '@codebuff/freebuff-desktop', version: '9.9.10-cli', main: 'electron/main.cjs' });
  const badDir = makeExtractedDir(path.join(root, 'bad'));
  fs.writeFileSync(path.join(badDir, 'resources', 'app.asar'), 'broken');

  const sameRun = await runCli(['appimage', 'diff', dirA, dirA]);
  assert.equal(sameRun.code, 0, sameRun.stderr);
  assert.equal(sameRun.stderr, '');
  assert.match(sameRun.stdout, /Freebuff AppImage diff/);
  assert.match(sameRun.stdout, /changes: none/);
  assert.match(sameRun.stdout, /result: SAME/);

  const jsonRun = await runCli(['appimage', 'diff', dirA, dirB, '--json']);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.equal(jsonRun.stderr, '');
  const report = JSON.parse(jsonRun.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.kind, 'appimage_diff');
  assert.equal(report.changed, true);
  const versionChange = report.changes.find((change: { path: string }) => change.path === 'identity.version');
  assert.deepEqual(versionChange, {
    path: 'identity.version',
    before: '9.9.9-test',
    after: '9.9.10-cli',
    expected: true,
  });

  const textRun = await runCli(['appimage', 'diff', dirA, dirB]);
  assert.equal(textRun.code, 0, textRun.stderr);
  assert.match(textRun.stdout, /identity\.version: "9\.9\.9-test" -> "9\.9\.10-cli" \[expected\]/);
  assert.match(textRun.stdout, /result: CHANGED/);

  const markdownRun = await runCli(['appimage', 'diff', dirA, dirB, '--markdown']);
  assert.equal(markdownRun.code, 0, markdownRun.stderr);
  assert.equal(markdownRun.stderr, '');
  assert.match(markdownRun.stdout, /^## Freebuff AppImage diff/);
  assert.match(markdownRun.stdout, /\*\*Result:\*\* CHANGED · \*\*Changes:\*\* \d+ total \(\d+ expected, \d+ unexpected signal\)/);
  assert.match(markdownRun.stdout, /\| Field \| Before \| After \| Expected \|/);
  assert.match(markdownRun.stdout, /\| identity\.version \| "9\.9\.9-test" \| "9\.9\.10-cli" \| yes \|/);
  assert.match(markdownRun.stdout, /\| Side \| Source \| Kind \| Identity \| Result \|/);

  const markdownSame = await runCli(['appimage', 'diff', dirA, dirA, '--markdown']);
  assert.equal(markdownSame.code, 0, markdownSame.stderr);
  assert.match(markdownSame.stdout, /\*\*Result:\*\* SAME/);
  assert.match(markdownSame.stdout, /No changes: the inputs are equivalent/);
  assert.doesNotMatch(markdownSame.stdout, /\| Field \|/);

  const markdownPolicy = await runCli(['appimage', 'diff', dirA, dirB, '--markdown', '--fail-on-change']);
  assert.equal(markdownPolicy.code, 3);
  assert.match(markdownPolicy.stdout, /^## Freebuff AppImage diff/);
  assert.match(markdownPolicy.stderr, /policy triggered \(--fail-on-change\)/);

  const markdownJsonConflict = await runCli(['appimage', 'diff', dirA, dirB, '--markdown', '--json']);
  assert.equal(markdownJsonConflict.code, 2);
  assert.equal(markdownJsonConflict.stdout, '');
  assert.match(markdownJsonConflict.stderr, /--json and --markdown are mutually exclusive/);

  const failedRun = await runCli(['appimage', 'diff', dirA, badDir, '--json']);
  assert.equal(failedRun.code, 1);
  const failedReport = JSON.parse(failedRun.stdout);
  assert.equal(failedReport.ok, false);
  assert.ok(failedReport.warnings.some((warning: { message: string }) => warning.message.startsWith('after: resources/app.asar')));

  const markdownFailed = await runCli(['appimage', 'diff', dirA, badDir, '--markdown']);
  assert.equal(markdownFailed.code, 1);
  assert.match(markdownFailed.stdout, /\*\*Result:\*\* FAILED/);
  assert.match(markdownFailed.stdout, /\| After \| .* \| FAILED \|/);
  assert.match(markdownFailed.stdout, /### Warnings \(\d+\)/);

  const missingPath = await runCli(['appimage', 'diff', dirA, path.join(root, 'missing')]);
  assert.equal(missingPath.code, 1);
  assert.equal(missingPath.stdout, '');
  assert.match(missingPath.stderr, /appimage diff failed \(invalid_input\)/);

  const missingArg = await runCli(['appimage', 'diff', dirA]);
  assert.equal(missingArg.code, 2);
  assert.equal(missingArg.stdout, '');
  assert.match(missingArg.stderr, /requires exactly two/);

  const unknownOption = await runCli(['appimage', 'diff', dirA, dirB, '--bogus']);
  assert.equal(unknownOption.code, 2);
  assert.match(unknownOption.stderr, /unknown appimage diff option/);

  const help = await runCli(['appimage', 'diff', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /appimage diff <before> <after>/);
  assert.match(help.stdout, /AppImage diff options:/);
  assert.match(help.stdout, /--markdown/);
  assert.match(help.stdout, /--fail-on-change/);
  assert.match(help.stdout, /--fail-on-signal/);
});

test('formatAppImageDiffMarkdown emits valid GFM tables and escapes hostile values', async () => {
  const dir = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-md-')));
  const base = await inspectAppDir(dir);
  const before: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  const after: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  after.kind = 'appimage';
  after.appimage = { size: 123, sha256: 'a'.repeat(64), elf: true, appImageMagic: true, runtimeVersion: 'Version: \u001b[31m' };
  after.identity.name = 'Evil <script>alert(1)</script> | `tick` *bold* _x_ [l](u) back\\slash\nline2\u202e foo@example.com';
  after.desktop = { name: 'Bad\u001b[2JName', exec: 'Evil\u202eExec', appImageVersion: '1.0\u0007' };
  after.resources = [...after.resources, { path: 'resources/evil|pipe\u001b[31m\u202e', kind: 'file', size: 5 }];

  const diff = diffAppImageReports(before, after);
  diff.notes.push('Note <img src=x> | `code`\nnext');
  diff.warnings.push({ level: 'error', message: 'Warn <b>|</b> `x`\nsecond line' });
  const md = formatAppImageDiffMarkdown(diff);

  assert.match(md, /^## Freebuff AppImage diff\n/);
  assert.match(md, /\*\*Result:\*\* CHANGED · \*\*Changes:\*\* \d+ total \(\d+ expected, \d+ unexpected signal\)/);
  assert.match(md, /\| Side \| Source \| Kind \| Identity \| Result \|/);
  assert.match(md, /\| Field \| Before \| After \| Expected \|/);
  assert.match(md, /\| Level \| Message \|/);
  assert.match(md, /### Warnings \(1\)/);
  assert.match(md, /Static inspection only/);
  assert.match(md, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(md, /&#96;tick&#96;/);
  assert.match(md, /&#124;pipe/);
  assert.match(md, /Note &lt;img src=x&gt; &#124; &#96;code&#96; next/);
  assert.match(md, /Warn &lt;b&gt;&#124;&lt;\/b&gt; &#96;x&#96; second line/);
  assert.doesNotMatch(md, /<script|<img|<b>/i);
  assert.doesNotMatch(md, /foo@example\.com|ghp_abcdefghijklmnopqrstuvwxyz0123456789/);
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
  assert.equal(controls.test(md), false, 'markdown must not contain raw controls/bidi');
  // Untrusted text uses entities, so every table row has exactly its header's column count.
  let expectedPipes: number | undefined;
  for (const line of md.split('\n')) {
    if (line.startsWith('|')) {
      const pipes = (line.match(/\|/g) ?? []).length;
      if (expectedPipes === undefined) expectedPipes = pipes;
      assert.equal(pipes, expectedPipes, `inconsistent table row: ${line}`);
    } else {
      expectedPipes = undefined;
    }
  }

  const same = diffAppImageReports(before, before);
  const sameMd = formatAppImageDiffMarkdown(same);
  assert.match(sameMd, /\*\*Result:\*\* SAME · \*\*Changes:\*\* 0 total \(0 expected, 0 unexpected signal\)/);
  assert.match(sameMd, /### Changes \(0\)\n\nNo changes:/);
  assert.doesNotMatch(sameMd, /\| Field \|/);
});

test('formatAppImageDiffMarkdown keeps value types distinct, preserves long differences and neutralizes URLs', async () => {
  const dir = makeExtractedDir(fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-md-types-')));
  const base = await inspectAppDir(dir);
  const before: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  const after: AppImageInspectReport = JSON.parse(JSON.stringify(base));
  before.identity.main = `${'a'.repeat(180)}X https://evil.test/x www.evil.test`;
  after.identity.main = `${'a'.repeat(180)}Y https://good.test/y`;
  after.identity.version = '0.16.0-beta';
  before.buildInfo = {
    flag: true,
    absent: null,
    empty: null,
    count: 1,
    spaces: 'a  b',
    site: 'WWW.example.test',
    contact: 'foo@1.2.3-beta',
    spaceVsMarker: 'a b',
    slashes: 'x\\y',
  };
  after.buildInfo = {
    flag: 'yes',
    absent: '(absent)',
    empty: '',
    count: '1',
    spaces: 'a b',
    site: 'www.example.test',
    contact: 'bar@2.3.4-rc',
    spaceVsMarker: 'a\u2423b',
    slashes: 'x\\\\y',
  };
  const diff = diffAppImageReports(before, after);
  const md = formatAppImageDiffMarkdown(diff);

  assert.match(md, /&#64;<wbr>codebuff\/freebuff-desktop&#64;<wbr>0\.16\.0-beta/);
  assert.match(md, /&#64;<wbr>codebuff\/freebuff-desktop&#64;<wbr>9\.9\.9-test/);
  assert.match(md, /\| buildInfo\.contact \| "foo&#64;<wbr>1\.2\.3-beta" \| "bar&#64;<wbr>2\.3\.4-rc" \| no \|/);
  assert.doesNotMatch(md, /@/, 'all @ characters are entity-encoded with a word-break separator to prevent mailto autolinks');
  assert.match(
    md,
    /\| identity\.main \| "a{180}X&#9251;https&#58;\/\/evil\.test\/x&#9251;www&#46;evil\.test" \| "a{180}Y&#9251;https&#58;\/\/good\.test\/y" \| no \|/,
  );
  assert.match(md, /\| buildInfo\.flag \| yes \| "yes" \| no \|/);
  assert.match(md, /\| buildInfo\.absent \| \(absent\) \| "\(absent\)" \| no \|/);
  assert.match(md, /\| buildInfo\.empty \| \(absent\) \| "" \| no \|/);
  assert.match(md, /\| buildInfo\.count \| 1 \| "1" \| no \|/);
  assert.match(md, /\| buildInfo\.spaces \| "a&#9251;&#9251;b" \| "a&#9251;b" \| no \|/);
  assert.match(md, /\| buildInfo\.site \| "WWW&#46;example\.test" \| "www&#46;example\.test" \| no \|/);
  assert.match(md, /\| buildInfo\.spaceVsMarker \| "a&#9251;b" \| "a&#92;␣b" \| no \|/);
  assert.match(md, /\| buildInfo\.slashes \| "x&#92;&#92;y" \| "x&#92;&#92;&#92;&#92;y" \| no \|/);
  assert.doesNotMatch(md, /https?:\/\//i, 'bare http(s) URLs must not survive as autolinks');
  assert.doesNotMatch(md, /\bwww\./i, 'bare www. prefixes must not survive as autolinks');
  assert.match(md, /https&#58;\/\//);
  assert.match(md, /www&#46;/);

  // Enum-looking cells (kind/level) are escaped too, so injected pipes/newlines cannot break tables.
  const hostile = JSON.parse(JSON.stringify(diff)) as AppImageDiffReport;
  hostile.before.kind = 'appimage|X\nY' as AppImageDiffReport['before']['kind'];
  hostile.warnings.push({ level: 'error|Z\nW' as AppImageDiffReport['warnings'][number]['level'], message: 'warn' });
  const hostileMd = formatAppImageDiffMarkdown(hostile);
  assert.match(hostileMd, /appimage&#124;X Y/);
  assert.match(hostileMd, /error&#124;Z W/);
  assert.doesNotMatch(hostileMd, /\| appimage\|X/);
  assert.doesNotMatch(hostileMd, /\| error\|Z/);
  let expectedPipes: number | undefined;
  for (const line of hostileMd.split('\n')) {
    if (line.startsWith('|')) {
      const pipes = (line.match(/\|/g) ?? []).length;
      if (expectedPipes === undefined) expectedPipes = pipes;
      assert.equal(pipes, expectedPipes, `inconsistent table row: ${line}`);
    } else {
      expectedPipes = undefined;
    }
  }
});

test('CLI appimage diff policy flags exit 3 on changes or unexpected signals with failure/usage precedence', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-diff-policy-'));
  const baseA = makeExtractedDir(path.join(root, 'a'), { name: '@codebuff/freebuff-desktop', version: '1.1.1', main: 'electron/main.cjs' });
  // Same package.json length: only identity.version and hashes.appAsar change, both expected build noise.
  const expectedB = makeExtractedDir(path.join(root, 'b'), { name: '@codebuff/freebuff-desktop', version: '2.2.2', main: 'electron/main.cjs' });
  const signalA = makeExtractedDir(path.join(root, 'c'));
  const signalB = makeExtractedDir(path.join(root, 'd'));
  fs.writeFileSync(
    path.join(signalB, 'resources', 'orchestrator', 'orchestrator.js'),
    ORCHESTRATOR_FIXTURE.replace('if (pathname === "/healthz") {}', ''),
  );
  const broken = makeExtractedDir(path.join(root, 'e'));
  fs.writeFileSync(path.join(broken, 'resources', 'app.asar'), 'not an asar');

  // No changes: either policy passes with exit 0 and empty stderr.
  const sameChange = await runCli(['appimage', 'diff', baseA, baseA, '--fail-on-change']);
  assert.equal(sameChange.code, 0, sameChange.stderr);
  assert.equal(sameChange.stderr, '');
  assert.match(sameChange.stdout, /changes: none/);
  const sameSignal = await runCli(['appimage', 'diff', baseA, baseA, '--fail-on-signal', '--json']);
  assert.equal(sameSignal.code, 0, sameSignal.stderr);
  assert.equal(sameSignal.stderr, '');
  assert.equal(JSON.parse(sameSignal.stdout).changed, false);

  // Expected-only changes: report shows CHANGED with exit 0 by default and under --fail-on-signal;
  // --fail-on-change triggers exit 3 (text and JSON output still printed).
  const expectedReport = await runCli(['appimage', 'diff', baseA, expectedB, '--json']);
  assert.equal(expectedReport.code, 0, expectedReport.stderr);
  const expectedJson = JSON.parse(expectedReport.stdout);
  assert.equal(expectedJson.changed, true);
  assert.deepEqual(expectedJson.changes.map((change: { path: string }) => change.path), ['hashes.appAsar', 'identity.version']);
  assert.ok(expectedJson.changes.every((change: { expected: boolean }) => change.expected === true));

  const expectedSignal = await runCli(['appimage', 'diff', baseA, expectedB, '--fail-on-signal']);
  assert.equal(expectedSignal.code, 0, expectedSignal.stderr);
  assert.equal(expectedSignal.stderr, '');
  assert.match(expectedSignal.stdout, /result: CHANGED/);
  assert.match(expectedSignal.stdout, /identity\.version: "1\.1\.1" -> "2\.2\.2" \[expected\]/);

  const expectedChangeFail = await runCli(['appimage', 'diff', baseA, expectedB, '--fail-on-change']);
  assert.equal(expectedChangeFail.code, 3);
  assert.match(expectedChangeFail.stdout, /result: CHANGED/);
  assert.match(expectedChangeFail.stderr, /policy triggered \(--fail-on-change\): 2 change\(s\) found\./);

  const expectedChangeFailJson = await runCli(['appimage', 'diff', baseA, expectedB, '--json', '--fail-on-change']);
  assert.equal(expectedChangeFailJson.code, 3);
  assert.equal(JSON.parse(expectedChangeFailJson.stdout).changed, true);
  assert.match(expectedChangeFailJson.stderr, /policy triggered \(--fail-on-change\)/);

  // Marker flip is an unexpected/signal change: --fail-on-signal exits 3, default stays 0.
  const signalDefault = await runCli(['appimage', 'diff', signalA, signalB]);
  assert.equal(signalDefault.code, 0, signalDefault.stderr);
  assert.equal(signalDefault.stderr, '');
  assert.match(signalDefault.stdout, /result: CHANGED/);

  const signalFail = await runCli(['appimage', 'diff', signalA, signalB, '--fail-on-signal']);
  assert.equal(signalFail.code, 3);
  assert.match(signalFail.stdout, /markers\.healthzRoute: yes -> no/);
  assert.match(signalFail.stderr, /policy triggered \(--fail-on-signal\): \d+ unexpected change\(s\) found\./);

  const signalChangeFail = await runCli(['appimage', 'diff', signalA, signalB, '--fail-on-change']);
  assert.equal(signalChangeFail.code, 3);
  assert.match(signalChangeFail.stderr, /policy triggered \(--fail-on-change\)/);

  // Both flags are a usage error (exit 2), even when inputs exist.
  const both = await runCli(['appimage', 'diff', baseA, expectedB, '--fail-on-change', '--fail-on-signal']);
  assert.equal(both.code, 2);
  assert.equal(both.stdout, '');
  assert.match(both.stderr, /--fail-on-change and --fail-on-signal are mutually exclusive/);

  // Failed inspection (ok:false) keeps exit 1 precedence over policy flags; report is still printed.
  const failedChange = await runCli(['appimage', 'diff', baseA, broken, '--fail-on-change']);
  assert.equal(failedChange.code, 1);
  assert.match(failedChange.stdout, /result: FAILED/);
  assert.equal(failedChange.stderr, '');
  const failedSignal = await runCli(['appimage', 'diff', baseA, broken, '--json', '--fail-on-signal']);
  assert.equal(failedSignal.code, 1);
  assert.equal(JSON.parse(failedSignal.stdout).ok, false);
  assert.equal(failedSignal.stderr, '');
});

test('diffAppImages accepts a saved inspect report JSON as baseline and round-trips against its AppDir', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-report-baseline-'));
  const dir = makeExtractedDir(root, { name: '@codebuff/freebuff-desktop', version: '1.1.1', main: 'electron/main.cjs' });
  const report = await inspectAppDir(dir);
  const reportPath = path.join(root, 'baseline.json');
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ ...report, source: '/home/someone/secret\u001b[31m', extractedDir: '/tmp/should-be-ignored' }),
  );

  // Baseline report vs the same AppDir: SAME; source/extractedDir are ignored, report side executes nothing.
  const same = await diffAppImages(reportPath, dir);
  assert.equal(same.ok, true);
  assert.equal(same.changed, false);
  assert.deepEqual(same.changes, []);
  assert.equal(same.before.kind, 'appdir');
  assert.match(same.before.source, /baseline\.json$/);
  assert.equal(same.before.identity.version, '1.1.1');

  // Report vs report (same and different fixtures).
  const sameReport = await diffAppImages(reportPath, reportPath);
  assert.equal(sameReport.changed, false);
  const changedDir = makeExtractedDir(path.join(root, 'changed'), { name: '@codebuff/freebuff-desktop', version: '2.2.2', main: 'electron/main.cjs' });
  const changed = await diffAppImages(reportPath, changedDir);
  assert.equal(changed.ok, true);
  assert.equal(changed.changed, true);
  assert.deepEqual(changed.changes.map((change) => change.path), ['hashes.appAsar', 'identity.version']);
  assert.ok(changed.changes.every((change) => change.expected === true));

  // Report JSON carrying AppImage metadata can be compared with another report.
  const fakeImageReport: AppImageInspectReport = {
    ...report,
    kind: 'appimage',
    source: '/tmp/old.AppImage',
    appimage: { size: 1234, sha256: 'a'.repeat(64), elf: true, appImageMagic: true, runtimeVersion: 'Version: old' },
  };
  const newerImageReport: AppImageInspectReport = {
    ...fakeImageReport,
    source: '/tmp/new.AppImage',
    appimage: { size: 2345, sha256: 'b'.repeat(64), elf: true, appImageMagic: true, runtimeVersion: 'Version: new' },
    identity: { ...report.identity, version: '2.2.2' },
    desktop: { ...report.desktop, appImageVersion: '2.2.2' },
  };
  const oldPath = path.join(root, 'old.json');
  const newPath = path.join(root, 'new.json');
  fs.writeFileSync(oldPath, JSON.stringify(fakeImageReport));
  fs.writeFileSync(newPath, JSON.stringify(newerImageReport));
  const reportDiff = await diffAppImages(oldPath, newPath);
  const byPath = new Map(reportDiff.changes.map((change) => [change.path, change]));
  assert.equal(byPath.get('appimage.size')?.expected, true);
  assert.equal(byPath.get('appimage.sha256')?.expected, true);
  assert.equal(byPath.get('appimage.runtimeVersion')?.expected, false);
  assert.equal(byPath.get('appimage.runtimeVersion')?.before, 'Version: old');
  assert.equal(byPath.get('appimage.runtimeVersion')?.after, 'Version: new');
  assert.equal(byPath.get('identity.version')?.expected, true);
  assert.equal(byPath.get('desktop.appImageVersion')?.expected, true);
});

test('parseInspectReportJson rejects malformed, wrong-shape, oversized or out-of-range reports', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-report-invalid-'));
  const dir = makeExtractedDir(root);
  const base = await inspectAppDir(dir);
  const json = (value: unknown): string => JSON.stringify(value);
  const reject = (text: string, pattern: RegExp): void => {
    assert.throws(
      () => parseInspectReportJson(text),
      (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input' && pattern.test(error.message),
    );
  };

  const parsed = parseInspectReportJson(json({ ...base, ok: true, warnings: [{ level: 'error', message: 'boom' }] }));
  assert.equal(parsed.ok, false, 'error-level warning must force ok:false');
  assert.equal(parsed.warnings[0]?.level, 'error');
  assert.equal(parseInspectReportJson(json({ ...base, ok: false, warnings: [] })).ok, false);
  assert.equal(parseInspectReportJson(json(base)).ok, true);

  reject('{not json', /Invalid inspection report JSON/);
  assert.throws(
    () => parseInspectReportJson('{"note":"ghp_abcdefghijklmnopqrstuvwxyz0123456789","path":"/home/private",}'),
    (error: unknown) =>
      error instanceof BridgeError &&
      error.code === 'invalid_input' &&
      error.message === 'Invalid inspection report JSON' &&
      !/ghp_|private|note/.test(error.message),
  );
  reject('[1,2,3]', /root must be an object/);
  reject(json({ ...base, identity: { name: 'x'.repeat(4097) } }), /identity\.name exceeds raw size limit of 4096 characters/);
  reject(json({ ...base, buildInfo: { ['k'.repeat(513)]: 'v' } }), /buildInfo key exceeds raw size limit of 512 characters/);
  reject(json({ ...base, buildInfo: { description: 'x'.repeat(4097) } }), /buildInfo string exceeds raw size limit of 4096 characters/);
  reject(json({ ...base, kind: 'zip' }), /kind must be "appimage" or "appdir"/);
  reject(json({ ...base, ok: 'yes' }), /ok must be a boolean/);
  reject(json({ ...base, schemaVersion: 2 }), /schemaVersion must be 1/);
  reject(json({ ...base, schemaVersion: '1' }), /schemaVersion must be 1/);
  reject(json({ ...base, identity: 'nope' }), /identity must be an object/);
  reject(json({ ...base, markers: { ...base.markers, healthzRoute: 'true' } }), /markers\.healthzRoute must be a boolean/);
  const { mcpConsentBridge: _dropped, ...partialMarkers } = base.markers;
  reject(json({ ...base, markers: partialMarkers }), /markers\.mcpConsentBridge must be a boolean/);
  reject(json({ ...base, hashes: { appAsar: 'abc' } }), /hashes\.appAsar must be a 64-character hex SHA-256/);
  reject(json({ ...base, sizes: { appAsar: -1 } }), /sizes\.appAsar must be a non-negative integer/);
  reject(json({ ...base, resources: Array.from({ length: 501 }, () => ({ path: 'x', kind: 'file' })) }), /resources exceeds limit of 500/);
  reject(json({ ...base, resources: [{ path: 'x', kind: 'socket' }] }), /resources\[0\]\.kind must be "file" or "dir"/);
  reject(json({ ...base, resources: [{ path: '', kind: 'file' }] }), /resources\[0\]\.path must be a non-empty string/);
  reject(json({ ...base, warnings: [{ level: 'info', message: 'x' }] }), /warnings\[0\]\.level must be "warn" or "error"/);
  reject(
    json({ ...base, kind: 'appimage', appimage: { size: 1, sha256: 'bad', elf: true, appImageMagic: true } }),
    /appimage\.sha256 must be a 64-character hex SHA-256/,
  );
  reject(
    json({ ...base, kind: 'appimage', appimage: { size: 1, sha256: 'a'.repeat(64), elf: 'yes', appImageMagic: true } }),
    /appimage\.elf must be a boolean/,
  );

  const oversized = path.join(root, 'oversized.json');
  fs.writeFileSync(oversized, ' '.repeat(MAX_REPORT_BYTES + 1));
  await assert.rejects(
    () => diffAppImages(oversized, dir),
    (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input' && /Inspection report is too large/.test(error.message),
  );
  await assert.rejects(
    () => diffAppImages(path.join(root, 'missing.json'), dir),
    (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input' && /Path does not exist/.test(error.message),
  );
});

test('parseInspectReportJson sanitizes untrusted fields, bounds buildInfo and drops unknown fields', () => {
  const markers = {
    healthzRoute: true,
    launchTokenHeader: false,
    apiLaunchTokenGuard: true,
    orchestratorReadyLine: true,
    legacyLaunchIdEnvRead: false,
    localMcpBridge: true,
    harnessMcpServer: true,
    mcpConsentBridge: false,
    nativeAcpMarkers: false,
  };
  const raw = {
    ok: true,
    kind: 'appdir',
    source: '/home/evil\u001b[31m',
    extractedDir: '/tmp/secret',
    desktop: { name: 'Evil\u001b[31m\u202eName', exec: 'Exec\u0007', appImageVersion: '1.0\u202e' },
    identity: { name: 'bad\u001b[2J foo@example.com', version: '1.0\u001b[31m', main: 'main\u202e.cjs' },
    hashes: { appAsar: 'A'.repeat(64), orchestrator: 'B'.repeat(64) },
    sizes: { appAsar: 10, orchestrator: 20 },
    markers,
    buildInfo: {
      builtAt: '2026-01-01\u001b[31m',
      deep: { a: { b: { c: { d: 'too deep' } } } },
      list: Array.from({ length: 40 }, (_, index) => `item${index}\u001b`),
      contact: 'foo@example.com',
      big: 'x'.repeat(500),
      password: 'hunter2',
      apiKey: 'abc123',
      nestedBox: { authorization: 'Bearer xyz', cookie: 'c=1', fingerprint: 'fp', token: 't', public: 'kept' },
      ab: 'first',
      ['a\u200bb']: 'second',
      ['__proto__']: { polluted: true },
      ['__pro\u200bto__']: { polluted: 'zero-width' },
      ['construc\u200btor']: 'x',
      ['pro\u200bto\u200btype']: 'y',
      ['safe\u200bkey']: 'ok',
    },
    resources: [{ path: 'resources/evil\u001b[31m\u202e', kind: 'file', size: 5 }],
    warnings: [{ level: 'warn', message: 'warn\u001b[31m foo@example.com' }],
  };
  const parsed = parseInspectReportJson(JSON.stringify(raw), { source: '/reports/baseline.json' });
  assert.equal(parsed.schemaVersion, 1, 'legacy reports without schemaVersion normalize to schemaVersion 1');
  assert.equal(parsed.source, '/reports/baseline.json');
  assert.equal('extractedDir' in parsed, false);
  assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  assert.equal(parsed.hashes.appAsar, 'a'.repeat(64));
  assert.equal(parsed.hashes.orchestrator, 'b'.repeat(64));
  assert.equal(parsed.sizes.appAsar, 10);
  assert.equal(parsed.resources[0]?.path, 'resources/evil');
  assert.equal(parsed.warnings[0]?.message.startsWith('warn'), true);
  const buildInfo = parsed.buildInfo ?? {};
  assert.equal(Object.getPrototypeOf(buildInfo), null);
  assert.equal(Object.prototype.hasOwnProperty.call(buildInfo, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(buildInfo, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(buildInfo, 'prototype'), false);
  assert.equal(buildInfo.safekey, 'ok');
  assert.equal(Object.prototype.hasOwnProperty.call(buildInfo, 'safe\u200bkey'), false);
  const deepValue = buildInfo.deep as { a?: { b?: unknown } };
  assert.equal(typeof deepValue, 'object');
  assert.equal(deepValue.a?.b, '[depth-limit]');
  assert.equal((buildInfo.list as unknown[]).length, 30);
  assert.equal(String(buildInfo.big).length, 212);
  assert.equal(String(buildInfo.big).endsWith('…[truncated]'), true);
  assert.equal(buildInfo.password, '[redacted]');
  assert.equal(buildInfo.apiKey, '[redacted]');
  const nestedBox = buildInfo.nestedBox as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(nestedBox), null);
  assert.equal(nestedBox.authorization, '[redacted]');
  assert.equal(nestedBox.cookie, '[redacted]');
  assert.equal(nestedBox.fingerprint, '[redacted]');
  assert.equal(nestedBox.token, '[redacted]');
  assert.equal(nestedBox.public, 'kept');
  assert.equal(buildInfo.ab, 'first');
  const serialized = JSON.stringify(parsed);
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
  assert.equal(controls.test(serialized), false);
  assert.doesNotMatch(serialized, /foo@example\.com|hunter2|abc123|Bearer xyz|"second"/);
  assert.equal(controls.test(parsed.source), false);
  assert.equal(controls.test(parsed.identity.name ?? ''), false);
  assert.equal(controls.test(parsed.desktop?.name ?? ''), false);
  assert.equal(controls.test(parsed.warnings[0]?.message ?? ''), false);
});

test('CLI appimage diff uses saved report JSON with policy flags and rejects malformed reports', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-report-cli-'));
  const dirA = makeExtractedDir(path.join(root, 'a'), { name: '@codebuff/freebuff-desktop', version: '1.1.1', main: 'electron/main.cjs' });
  const dirB = makeExtractedDir(path.join(root, 'b'), { name: '@codebuff/freebuff-desktop', version: '2.2.2', main: 'electron/main.cjs' });
  const reportPath = path.join(root, 'baseline.json');
  fs.writeFileSync(reportPath, JSON.stringify(await inspectAppDir(dirA)));
  const malformedPath = path.join(root, 'malformed.json');
  fs.writeFileSync(malformedPath, '{"note":"ghp_abcdefghijklmnopqrstuvwxyz0123456789",');

  const sameRun = await runCli(['appimage', 'diff', reportPath, dirA, '--json']);
  assert.equal(sameRun.code, 0, sameRun.stderr);
  assert.equal(sameRun.stderr, '');
  assert.equal(JSON.parse(sameRun.stdout).changed, false);

  const expectedSignal = await runCli(['appimage', 'diff', reportPath, dirB, '--fail-on-signal', '--json']);
  assert.equal(expectedSignal.code, 0, expectedSignal.stderr);
  assert.equal(expectedSignal.stderr, '');
  const expectedReport = JSON.parse(expectedSignal.stdout);
  assert.equal(expectedReport.changed, true);
  assert.deepEqual(expectedReport.changes.map((change: { path: string }) => change.path), ['hashes.appAsar', 'identity.version']);
  assert.equal(expectedReport.before.kind, 'appdir');

  const changedGate = await runCli(['appimage', 'diff', reportPath, dirB, '--fail-on-change']);
  assert.equal(changedGate.code, 3);
  assert.match(changedGate.stdout, /identity\.version: "1\.1\.1" -> "2\.2\.2" \[expected\]/);
  assert.match(changedGate.stderr, /policy triggered \(--fail-on-change\): 2 change\(s\) found\./);

  const markdownSaved = await runCli(['appimage', 'diff', reportPath, dirB, '--markdown', '--fail-on-change']);
  assert.equal(markdownSaved.code, 3);
  assert.match(markdownSaved.stdout, /^## Freebuff AppImage diff/);
  assert.match(markdownSaved.stdout, /\| identity\.version \| "1\.1\.1" \| "2\.2\.2" \| yes \|/);
  assert.match(markdownSaved.stderr, /policy triggered \(--fail-on-change\): 2 change\(s\) found\./);

  const malformed = await runCli(['appimage', 'diff', malformedPath, dirA]);
  assert.equal(malformed.code, 1);
  assert.equal(malformed.stdout, '');
  assert.match(malformed.stderr, /appimage diff failed \(invalid_input\): Invalid inspection report JSON\n$/);
  assert.doesNotMatch(malformed.stderr, /ghp_|note/);

  const missing = await runCli(['appimage', 'diff', path.join(root, 'missing.json'), dirA]);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /appimage diff failed \(invalid_input\): Path does not exist/);

  const help = await runCli(['appimage', 'diff', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Compare Desktop AppImages\/AppDirs or saved inspect reports offline/);
});

test('saved report round-trips long desktop.exec, long buildInfo strings, depth limits and sensitive keys exactly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-report-roundtrip-'));
  const dir = makeExtractedDir(root);
  const longExec = `AppRun --no-sandbox --${'x'.repeat(330)}`;
  fs.writeFileSync(path.join(dir, 'freebuff.desktop'), `[Desktop Entry]\nName=Freebuff\nExec=${longExec}\nX-AppImage-Version=9.9.9\n`);
  fs.writeFileSync(
    path.join(dir, 'resources', 'orchestrator', 'build-info.json'),
    JSON.stringify({
      builtAt: '2026-01-01T00:00:00.000Z',
      description: 'y'.repeat(250),
      nested: { a: { b: { c: { d: 'deep' } } } },
      password: 'hunter2',
      apiKey: 'abc123',
    }),
  );
  const inspected = await inspectAppDir(dir);
  assert.equal(inspected.desktop?.exec?.length, 301, 'inspector caps desktop.exec at 300 + ellipsis');
  assert.equal(String(inspected.buildInfo?.description).length, 212, 'inspector uses 200 + …[truncated]');
  assert.equal(inspected.buildInfo?.password, '[redacted]');
  const reportPath = path.join(root, 'baseline.json');
  fs.writeFileSync(reportPath, JSON.stringify(inspected));

  const diff = await diffAppImages(reportPath, dir);
  assert.equal(diff.ok, true);
  assert.equal(diff.changed, false, `unchanged AppDir vs parsed report should be SAME, got: ${JSON.stringify(diff.changes)}`);
  assert.deepEqual(diff.changes, []);
  const serialized = JSON.stringify(diff);
  assert.doesNotMatch(serialized, /hunter2|abc123/);
});

test('appimage inspect and diff reports conform to published JSON Schema contracts', async () => {
  const load = (name: string): JsonSchemaShape & { $schema: string; $id: string; title: string } =>
    JSON.parse(fs.readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8')) as JsonSchemaShape & { $schema: string; $id: string; title: string };
  const inspectSchema = load('appimage-inspect.schema.json');
  const diffSchema = load('appimage-diff.schema.json');
  for (const [schema, title] of [[inspectSchema, /appimage inspect --json report/], [diffSchema, /appimage diff --json report/]] as const) {
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.match(schema.title, title);
    assert.equal(schema.additionalProperties, false);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-schema-appimage-'));
  const dirA = makeExtractedDir(root, { name: '@codebuff/freebuff-desktop', version: '1.1.1', main: 'electron/main.cjs' });
  const reportA = await inspectAppDir(dirA);
  assert.equal(reportA.schemaVersion, 1);
  assert.deepEqual(validateAgainstSchema(reportA, inspectSchema), []);

  const badDir = makeExtractedDir(path.join(root, 'bad'));
  fs.writeFileSync(path.join(badDir, 'resources', 'app.asar'), 'broken');
  const badReport = await inspectAppDir(badDir);
  assert.equal(badReport.ok, false);
  assert.ok(badReport.warnings.length > 0);
  assert.deepEqual(validateAgainstSchema(badReport, inspectSchema), []);

  const fakeAppImage: AppImageInspectReport = {
    ...reportA,
    kind: 'appimage',
    source: '/tmp/freebuff.AppImage',
    appimage: { size: 1234, sha256: 'a'.repeat(64), elf: true, appImageMagic: true, runtimeVersion: 'Version: fake' },
    extractedDir: '/tmp/extracted',
  };
  assert.deepEqual(validateAgainstSchema(fakeAppImage, inspectSchema), []);

  // Saved-report parser output (drops extractedDir) also validates.
  const reportPath = path.join(root, 'baseline.json');
  fs.writeFileSync(reportPath, JSON.stringify(reportA));
  const parsed = parseInspectReportJson(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(parsed.schemaVersion, 1);
  assert.deepEqual(validateAgainstSchema(parsed, inspectSchema), []);

  const sameDiff = await diffAppImages(reportPath, dirA);
  assert.equal(sameDiff.changed, false);
  assert.equal(sameDiff.schemaVersion, 1);
  assert.deepEqual(validateAgainstSchema(sameDiff, diffSchema), []);

  const dirB = makeExtractedDir(path.join(root, 'changed'), { name: '@codebuff/freebuff-desktop', version: '2.2.2', main: 'electron/main.cjs' });
  const changedDiff = await diffAppImages(reportPath, dirB);
  assert.equal(changedDiff.changed, true);
  assert.deepEqual(validateAgainstSchema(changedDiff, diffSchema), []);

  // Mixed-kind diff exercises notes; failed side exercises warnings.
  const mixedDiff = diffAppImageReports(fakeAppImage, badReport);
  assert.ok(mixedDiff.notes.length > 0);
  assert.ok(mixedDiff.warnings.length > 0);
  assert.deepEqual(validateAgainstSchema(mixedDiff, diffSchema), []);

  // Negative samples: inspect schema rejects malformed or out-of-contract reports.
  assert.ok(validateAgainstSchema({ ...reportA, extra: true }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, schemaVersion: 2 }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, schemaVersion: '1' }, inspectSchema).length > 0);
  assert.ok(
    validateAgainstSchema(
      (() => {
        const { schemaVersion: _dropped, ...withoutVersion } = reportA;
        return withoutVersion;
      })(),
      inspectSchema,
    ).length > 0,
  );
  assert.ok(validateAgainstSchema({ ...reportA, constructor: 'x' }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, toString: 'x' }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, ['__proto__']: true }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, markers: { ...reportA.markers, ['__proto__']: true } }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, kind: 'zip' }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, hashes: { ...reportA.hashes, appAsar: 'A'.repeat(64) } }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, markers: { ...reportA.markers, nativeAcpMarkers: 'yes' } }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, resources: [{ path: '', kind: 'file' }] }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, resources: [{ path: 'x', kind: 'symlink' }] }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, warnings: [{ level: 'info', message: 'x' }] }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, appimage: { size: -1, sha256: 'a'.repeat(64), elf: true, appImageMagic: true } }, inspectSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...reportA, appimage: { size: 1, sha256: 'not-a-hash', elf: true, appImageMagic: true } }, inspectSchema).length > 0);

  // Negative samples: diff schema rejects malformed or out-of-contract reports.
  assert.ok(validateAgainstSchema({ ...changedDiff, extra: true }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, schemaVersion: 2 }, diffSchema).length > 0);
  assert.ok(
    validateAgainstSchema(
      (() => {
        const { schemaVersion: _dropped, ...withoutVersion } = changedDiff;
        return withoutVersion;
      })(),
      diffSchema,
    ).length > 0,
  );
  assert.ok(validateAgainstSchema({ ...changedDiff, constructor: 'x' }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, ['__proto__']: true }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, before: { ...changedDiff.before, toString: 'x' } }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, kind: 'diff' }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, before: { ...changedDiff.before, extra: true } }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, changes: [{ path: 'x', before: {}, after: null, expected: false }] }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, changes: [{ path: '', before: null, after: null, expected: false }] }, diffSchema).length > 0);
  assert.ok(validateAgainstSchema({ ...changedDiff, notes: [1] }, diffSchema).length > 0);
});
