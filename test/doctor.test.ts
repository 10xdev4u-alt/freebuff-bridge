import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { formatDoctorReport, runDoctor } from '../src/doctor.js';
import { redactedTail } from '../src/redact.js';
import { validateAgainstSchema, type JsonSchemaShape } from './schema-validator.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-freebuff.mjs', import.meta.url));
if (process.platform !== 'win32') fs.chmodSync(FAKE_BIN, 0o755);

function cleanEnv(values: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? '', ...values };
}

function fixture(): { root: string; workspace: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-doctor-'));
  const workspace = path.join(root, 'workspace');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return { root, workspace, configDir };
}

function script(file: string, body: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
  return file;
}

test('healthy environment passes every required check and never prints secrets or config contents', async () => {
  const { root, workspace, configDir } = fixture();
  fs.writeFileSync(path.join(configDir, 'credentials.json'), '{"authToken":"super-secret-token-value","email":"dev@example.com"}');
  const env = cleanEnv({
    FREEBUFF_BIN: FAKE_BIN,
    FREEBUFF_CONFIG_DIR: configDir,
    FREEBUFF_BRIDGE_WORKSPACE: workspace,
    SOME_OTHER_SECRET: 'do-not-print-this-value',
  });
  const report = await runDoctor({ env, home: root, platform: 'linux', cwd: workspace });
  assert.equal(report.ok, true);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.warn, 0);
  const checks = Object.fromEntries(report.checks.map((check) => [check.name, check]));
  assert.equal(checks.node?.status, 'pass');
  assert.equal(checks.native_pty?.status, 'pass');
  assert.equal(checks.freebuff_cli?.status, 'pass');
  assert.match(checks.freebuff_cli?.detail ?? '', /env:/);
  assert.equal(checks.freebuff_version?.status, 'skip');
  assert.equal(checks.config_dir?.status, 'pass');
  assert.doesNotMatch(checks.config_dir?.detail ?? '', /credentials|super-secret/);
  assert.equal(checks.workspace?.status, 'pass');
  assert.equal(checks.bridge?.status, 'pass');
  assert.equal(report.flags.trustAgents, false);
  assert.equal(report.flags.allowedRoots, undefined);

  const printed = `${formatDoctorReport(report)}${JSON.stringify(report)}`;
  assert.doesNotMatch(printed, /super-secret-token-value|dev@example\.com|do-not-print-this-value|credentials\.json/);
  assert.match(formatDoctorReport(report), /\[PASS\] freebuff_cli/);
  assert.match(formatDoctorReport(report), /result: OK/);
});

test('missing CLI fails the check with an install hint while optional config dir absence only warns', async () => {
  const { root, workspace, configDir } = fixture();
  const missingConfig = path.join(root, 'not-created-config');
  const env = cleanEnv({ FREEBUFF_CONFIG_DIR: missingConfig, FREEBUFF_BRIDGE_WORKSPACE: workspace, PATH: path.join(root, 'empty-path') });
  const report = await runDoctor({ env, home: root, platform: 'linux', cwd: workspace });
  assert.equal(report.ok, false);
  const checks = Object.fromEntries(report.checks.map((check) => [check.name, check]));
  assert.equal(checks.freebuff_cli?.status, 'fail');
  assert.match(checks.freebuff_cli?.hint ?? '', /npm install -g freebuff/);
  assert.equal(checks.config_dir?.status, 'warn');
  assert.equal(checks.workspace?.status, 'pass');
  assert.equal(report.summary.fail, 1);
  assert.match(formatDoctorReport(report), /result: FAILED/);
  void configDir;
});

test('--probe reports the version of a healthy CLI and warns on a failing probe', async () => {
  const { root, workspace, configDir } = fixture();
  const okBin = script(path.join(root, 'bin', 'freebuff-ok'), '#!/bin/sh\necho "9.9.9-probe"\n');
  const okReport = await runDoctor({
    env: cleanEnv({ FREEBUFF_BIN: okBin, FREEBUFF_CONFIG_DIR: configDir, FREEBUFF_BRIDGE_WORKSPACE: workspace }),
    home: root,
    platform: 'linux',
    cwd: workspace,
    probe: true,
    probeTimeoutMs: 3_000,
  });
  const okVersion = okReport.checks.find((check) => check.name === 'freebuff_version');
  assert.equal(okVersion?.status, 'pass');
  assert.match(okVersion?.detail ?? '', /9\.9\.9-probe/);
  assert.equal(okReport.ok, true);

  const badBin = script(path.join(root, 'bin', 'freebuff-bad'), '#!/bin/sh\necho "boom" >&2\nexit 3\n');
  const warnReport = await runDoctor({
    env: cleanEnv({ FREEBUFF_BIN: badBin, FREEBUFF_CONFIG_DIR: configDir, FREEBUFF_BRIDGE_WORKSPACE: workspace }),
    home: root,
    platform: 'linux',
    cwd: workspace,
    probe: true,
    probeTimeoutMs: 3_000,
  });
  const badVersion = warnReport.checks.find((check) => check.name === 'freebuff_version');
  assert.equal(badVersion?.status, 'warn');
  assert.match(badVersion?.detail ?? '', /probe failed/);
  assert.equal(warnReport.ok, true);
});

test('relative FREEBUFF_CONFIG_DIR and missing workspace fail with actionable messages', async () => {
  const { root, workspace } = fixture();
  const missingWorkspace = path.join(root, 'does-not-exist');
  const report = await runDoctor({
    env: cleanEnv({ FREEBUFF_BIN: FAKE_BIN, FREEBUFF_CONFIG_DIR: 'relative/config', FREEBUFF_BRIDGE_WORKSPACE: missingWorkspace }),
    home: root,
    platform: 'linux',
    cwd: workspace,
  });
  const checks = Object.fromEntries(report.checks.map((check) => [check.name, check]));
  assert.equal(checks.config_dir?.status, 'fail');
  assert.match(checks.config_dir?.detail ?? '', /absolute path/);
  assert.equal(checks.workspace?.status, 'fail');
  assert.match(checks.workspace?.hint ?? '', /FREEBUFF_BRIDGE_WORKSPACE/);
  assert.equal(report.ok, false);
  assert.equal(report.flags.trustAgents, false);
});

test('flags reflect trust-agents/debug/allowed-roots without printing values', async () => {
  const { root, workspace, configDir } = fixture();
  const secretRoot = path.join(root, 'allowed-roots-value-should-not-print');
  const env = cleanEnv({
    FREEBUFF_BIN: FAKE_BIN,
    FREEBUFF_CONFIG_DIR: configDir,
    FREEBUFF_BRIDGE_WORKSPACE: workspace,
    FREEBUFF_BRIDGE_TRUST_AGENTS: '1',
    FREEBUFF_BRIDGE_DEBUG: '1',
    FREEBUFF_BRIDGE_ALLOWED_ROOTS: `${root}${path.delimiter}${secretRoot}`,
  });
  const report = await runDoctor({ env, home: root, platform: 'linux', cwd: workspace });
  assert.equal(report.flags.trustAgents, true);
  assert.equal(report.flags.debug, true);
  assert.equal(report.flags.allowedRoots, 2);
  assert.deepEqual(Object.keys(report.flags).sort(), ['allowedRoots', 'debug', 'trustAgents']);
  assert.equal(JSON.stringify(report).includes(secretRoot), false, 'allowed-root values must not be echoed');
  assert.equal(redactedTail('Authorization: Bearer abcdefghijklmnop'), 'Authorization: Bearer [redacted]');
});

test('doctor --json report conforms to docs/doctor.schema.json contract', async () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../docs/doctor.schema.json', import.meta.url), 'utf8')) as JsonSchemaShape & {
    $schema: string;
    $id: string;
    title: string;
  };
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.match(schema.title, /doctor --json report/);
  assert.equal(schema.additionalProperties, false);

  const { root, workspace, configDir } = fixture();
  const healthy = await runDoctor({
    env: cleanEnv({
      FREEBUFF_BIN: FAKE_BIN,
      FREEBUFF_CONFIG_DIR: configDir,
      FREEBUFF_BRIDGE_WORKSPACE: workspace,
      FREEBUFF_BRIDGE_ALLOWED_ROOTS: `${root}${path.delimiter}${workspace}`,
    }),
    home: root,
    platform: 'linux',
    cwd: workspace,
  });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.schemaVersion, 1);
  assert.equal(healthy.flags.allowedRoots, 2);
  assert.deepEqual(validateAgainstSchema(healthy, schema), []);

  const missingWorkspace = path.join(root, 'does-not-exist');
  const failing = await runDoctor({
    env: cleanEnv({ FREEBUFF_BIN: path.join(root, 'missing-bin'), FREEBUFF_CONFIG_DIR: 'relative/config', FREEBUFF_BRIDGE_WORKSPACE: missingWorkspace }),
    home: root,
    platform: 'linux',
    cwd: workspace,
  });
  assert.equal(failing.ok, false);
  assert.deepEqual(validateAgainstSchema(failing, schema), []);

  const warnBin = script(path.join(root, 'bin', 'freebuff-bad-schema'), '#!/bin/sh\necho "boom" >&2\nexit 3\n');
  const probingWarn = await runDoctor({
    env: cleanEnv({ FREEBUFF_BIN: warnBin, FREEBUFF_CONFIG_DIR: configDir, FREEBUFF_BRIDGE_WORKSPACE: workspace }),
    home: root,
    platform: 'linux',
    cwd: workspace,
    probe: true,
    probeTimeoutMs: 3_000,
  });
  assert.equal(probingWarn.ok, true);
  assert.equal(probingWarn.checks.find((check) => check.name === 'freebuff_version')?.status, 'warn');
  assert.deepEqual(validateAgainstSchema(probingWarn, schema), []);

  const okBin = script(path.join(root, 'bin', 'freebuff-ok-schema'), '#!/bin/sh\necho "9.9.9"\n');
  const probingPass = await runDoctor({
    env: cleanEnv({ FREEBUFF_BIN: okBin, FREEBUFF_CONFIG_DIR: configDir, FREEBUFF_BRIDGE_WORKSPACE: workspace }),
    home: root,
    platform: 'linux',
    cwd: workspace,
    probe: true,
    probeTimeoutMs: 3_000,
  });
  assert.equal(probingPass.checks.find((check) => check.name === 'freebuff_version')?.status, 'pass');
  assert.deepEqual(validateAgainstSchema(probingPass, schema), []);

  // Negative samples: malformed or out-of-contract reports must fail validation.
  assert.ok(validateAgainstSchema({ ...healthy, extra: true }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, schemaVersion: 2 }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, schemaVersion: '1' }, schema).length > 0);
  assert.ok(
    validateAgainstSchema(
      (() => {
        const { schemaVersion: _dropped, ...withoutVersion } = healthy;
        return withoutVersion;
      })(),
      schema,
    ).length > 0,
  );
  assert.ok(validateAgainstSchema({ ...healthy, constructor: 'x' }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, toString: 'x' }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, ['__proto__']: true }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, flags: { ...healthy.flags, toString: 'x' } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, flags: { ...healthy.flags, ['__proto__']: true } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, checks: [{ name: 'node', status: 'pass', detail: 'x', constructor: 'x' }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, summary: { ...healthy.summary, pass: -1 } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, summary: { pass: 6, warn: 0, fail: 0 } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, checks: [{ name: 'unknown', status: 'pass', detail: 'x' }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, checks: [{ name: 'node', status: 'ok', detail: 'x' }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, checks: [{ name: 'node', status: 'pass', detail: '' }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, checks: [{ name: 'node', status: 'pass', detail: 'x', extra: 1 }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, flags: { trustAgents: false, debug: false, allowedRoots: -1 } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, flags: { trustAgents: false, debug: false, secret: true } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...healthy, bridge: { name: 'freebuff-bridge' } }, schema).length > 0);
});
