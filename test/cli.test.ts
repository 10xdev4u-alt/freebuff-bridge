import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { validateAgainstSchema, type JsonSchemaShape } from './schema-validator.js';

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-freebuff.mjs', import.meta.url));
const DOCTOR_SCHEMA = JSON.parse(fs.readFileSync(new URL('../docs/doctor.schema.json', import.meta.url), 'utf8')) as JsonSchemaShape;
if (process.platform !== 'win32') fs.chmodSync(FAKE_BIN, 0o755);

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

function baseEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (typeof value === 'string') env[key] = value;
  return { ...env, ...overrides };
}

async function cli(args: string[], env: Record<string, string> = baseEnv(), cwd?: string): Promise<CliRun> {
  try {
    const result = await execFileAsync(process.execPath, [CLI, ...args], { env, cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
    return { code: 0, stdout: String(result.stdout), stderr: String(result.stderr) };
  } catch (error) {
    const record = error as { code?: number | string; stdout?: string; stderr?: string };
    return { code: typeof record.code === 'number' ? record.code : 1, stdout: String(record.stdout ?? ''), stderr: String(record.stderr ?? '') };
  }
}

function fixture(): { root: string; workspace: string; configDir: string; env: Record<string, string> } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-cli-'));
  const workspace = path.join(root, 'workspace');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return {
    root,
    workspace,
    configDir,
    env: baseEnv({ FREEBUFF_BIN: FAKE_BIN, FREEBUFF_CONFIG_DIR: configDir, FREEBUFF_BRIDGE_WORKSPACE: workspace }),
  };
}

test('--version, --help, and no-args print clean text and exit 0', async () => {
  const version = await cli(['--version']);
  assert.equal(version.code, 0);
  assert.equal(version.stdout, '0.15.0\n');
  assert.equal(version.stderr, '');

  for (const args of [['--help'], ['-h'], ['help'], []]) {
    const help = await cli(args);
    assert.equal(help.code, 0, args.join(' '));
    assert.match(help.stdout, /Usage:/);
    assert.match(help.stdout, /freebuff-bridge mcp/);
    assert.match(help.stdout, /freebuff-bridge acp/);
    assert.match(help.stdout, /freebuff-bridge doctor/);
    assert.match(help.stdout, /never reads\s+credentials/i);
    assert.equal(help.stderr, '');
  }
});

test('unknown commands, bad doctor flags, and extra protocol args exit 2 with stderr only', async () => {
  const unknown = await cli(['frobnicate']);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /unknown command "frobnicate"/);

  const badDoctor = await cli(['doctor', '--bogus']);
  assert.equal(badDoctor.code, 2);
  assert.equal(badDoctor.stdout, '');
  assert.match(badDoctor.stderr, /unknown doctor option "--bogus"/);

  const badMcp = await cli(['mcp', 'extra']);
  assert.equal(badMcp.code, 2);
  assert.match(badMcp.stderr, /unexpected argument\(s\) for mcp: extra/);

  const badAcp = await cli(['acp', '--stdio', 'extra']);
  assert.equal(badAcp.code, 2);
  assert.match(badAcp.stderr, /unexpected argument\(s\) for acp: extra/);

  const doctorHelp = await cli(['doctor', '--help']);
  assert.equal(doctorHelp.code, 0);
  assert.match(doctorHelp.stdout, /Doctor options:/);
});

test('doctor --json returns a parseable healthy report, exit 0, with no secrets', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.configDir, 'credentials.json'), '{"authToken":"cli-secret-token"}');
  const run = await cli(['doctor', '--json'], { ...f.env, CLI_SECRET_VALUE: 'do-not-echo-me' });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stderr, '');
  const report = JSON.parse(run.stdout);
  assert.deepEqual(validateAgainstSchema(report, DOCTOR_SCHEMA), []);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.ok, true);
  assert.equal(report.workspace, f.workspace);
  assert.equal(report.bridge.name, 'freebuff-bridge');
  assert.equal(report.bridge.version, '0.15.0');
  assert.ok(Array.isArray(report.checks));
  assert.equal(report.checks.find((check: { name: string }) => check.name === 'freebuff_cli').status, 'pass');
  assert.equal(report.summary.fail, 0);
  assert.doesNotMatch(run.stdout, /cli-secret-token|do-not-echo-me|credentials\.json/);
});

test('doctor without --json prints a human report; a failing environment exits 1', async () => {
  const f = fixture();
  const healthy = await cli(['doctor'], f.env);
  assert.equal(healthy.code, 0);
  assert.match(healthy.stdout, /\[PASS\] freebuff_cli/);
  assert.match(healthy.stdout, /result: OK/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-cli-bad-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const broken = await cli(
    ['doctor', '--json'],
    baseEnv({ FREEBUFF_BIN: path.join(root, 'missing-bin'), FREEBUFF_BRIDGE_WORKSPACE: workspace, FREEBUFF_CONFIG_DIR: path.join(root, 'config') }),
  );
  assert.equal(broken.code, 1);
  const report = JSON.parse(broken.stdout);
  assert.deepEqual(validateAgainstSchema(report, DOCTOR_SCHEMA), []);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((check: { name: string }) => check.name === 'freebuff_cli').status, 'fail');
  assert.equal(report.summary.fail, 1);

  const textBroken = await cli(
    ['doctor'],
    baseEnv({ FREEBUFF_BIN: path.join(root, 'missing-bin'), FREEBUFF_BRIDGE_WORKSPACE: workspace, FREEBUFF_CONFIG_DIR: path.join(root, 'config') }),
  );
  assert.equal(textBroken.code, 1);
  assert.match(textBroken.stdout, /result: FAILED/);
});
