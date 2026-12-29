import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { formatDoctorReport, runDoctor } from '../src/doctor.js';
import { redactedTail } from '../src/redact.js';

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
