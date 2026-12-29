import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { formatAppImageReport, inspectAppDir, inspectAppImage, readAsarFile } from '../src/appimage.js';
import { BridgeError } from '../src/errors.js';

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
  assert.ok(elapsed < 3_000, `SIGTERM-ignoring runtime must be SIGKILLed shortly after the deadline (took ${elapsed} ms)`);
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
  const deadline = Date.now() + 1_500;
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
    const result = await execFileAsync(process.execPath, [CLI, ...args], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 });
    return { code: 0, stdout: String(result.stdout), stderr: String(result.stderr) };
  } catch (error) {
    const record = error as { code?: number | string; stdout?: string; stderr?: string };
    return { code: typeof record.code === 'number' ? record.code : 1, stdout: String(record.stdout ?? ''), stderr: String(record.stderr ?? '') };
  }
}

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
