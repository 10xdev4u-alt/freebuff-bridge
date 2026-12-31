import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Bridge, type BridgeOptions } from '../src/bridge.js';
import { BridgeError } from '../src/errors.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-freebuff.mjs', import.meta.url));
if (process.platform !== 'win32') fs.chmodSync(FAKE_BIN, 0o755);

function makeBridge(scenario = 'success', extra: Partial<BridgeOptions> = {}): { bridge: Bridge; cwd: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-bridge-test-'));
  const cwd = path.join(root, 'workspace');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const bridge = new Bridge({
    env: {
      ...process.env,
      FREEBUFF_BIN: FAKE_BIN,
      FREEBUFF_CONFIG_DIR: configDir,
      FREEBUFF_BRIDGE_WORKSPACE: cwd,
      FAKE_FREEBUFF_SCENARIO: scenario,
      FAKE_FREEBUFF_BOOT_MS: '15',
    },
    sessionOverrides: { bootTimeoutMs: 10_000, turnTimeoutMs: 15_000, pollIntervalMs: 25, cancelGraceMs: 1_000 },
    ...extra,
  });
  return { bridge, cwd, configDir };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timed out');
}

test('status reports binary resolution, workspace, capabilities, and zero sessions', async () => {
  const { bridge, cwd, configDir } = makeBridge();
  try {
    const status = bridge.status();
    assert.equal(status.bridge.name, 'freebuff-bridge');
    assert.equal(status.workspace, cwd);
    assert.equal(status.binary.found, true);
    assert.equal(status.binary.source, 'env');
    assert.equal(status.binary.path, FAKE_BIN);
    assert.equal(status.configDir, configDir);
    assert.deepEqual(status.sessions, { total: 0, activeTurns: 0 });
    assert.deepEqual(status.capabilities, { mcp: true, acp: true, modelSelection: false, hostMcpServers: false });
  } finally {
    await bridge.shutdown();
  }
});

test('runTurnAndWait completes, paginates events, and reuses a session for a second turn', async () => {
  const { bridge, cwd } = makeBridge();
  try {
    const first = await bridge.runTurnAndWait({ cwd, prompt: 'first task' });
    assert.equal(first.status, 'completed');
    assert.equal(first.reply, 'Echo: first task');

    const full = bridge.getTurn(first.turnId, 0);
    assert.equal(full.status, 'completed');
    assert.equal(full.reply, 'Echo: first task');
    assert.ok(full.events.length >= 3);
    assert.equal(full.nextSequence, full.events.at(-1)!.sequence);
    assert.deepEqual(bridge.getTurn(first.turnId, full.nextSequence).events, []);
    const afterFirst = bridge.getTurn(first.turnId, full.events[0]!.sequence);
    assert.equal(afterFirst.events.some((event) => event.sequence === full.events[0]!.sequence), false);

    const sessions = bridge.listSessions();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]!.sessionId, first.sessionId);
    assert.equal(sessions[0]!.cwd, cwd);
    assert.equal(sessions[0]!.status, 'ready');

    const second = await bridge.runTurnAndWait({ sessionId: first.sessionId, prompt: 'second task' });
    assert.equal(second.status, 'completed');
    assert.equal(second.reply, 'Echo: second task');
    assert.equal(bridge.listSessions().length, 1);
  } finally {
    await bridge.shutdown();
  }
});

test('cancelTurn cancels a hung turn and cancelSession close releases the PTY', async () => {
  const { bridge, cwd } = makeBridge('hang');
  try {
    const started = await bridge.startTurn({ cwd, prompt: 'hang around' });
    await waitFor(() => bridge.getTurn(started.turnId).events.some((event) => event.type === 'assistant_delta'));
    assert.equal(bridge.listSessions()[0]?.activeTurnId, started.turnId);

    const cancelled = bridge.cancelTurn(started.turnId);
    assert.equal(cancelled.cancelled, true);
    const result = await bridge.waitForTurn(started.turnId);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.code, 'cancelled');
    assert.equal(bridge.cancelTurn(started.turnId).cancelled, false);
    assert.equal(bridge.getSessionInfo(started.sessionId).status, 'ready');

    const closed = await bridge.cancelSession(started.sessionId, { close: true });
    assert.equal(closed.closed, true);
    assert.equal(bridge.listSessions().length, 0);
    await assert.rejects(() => bridge.cancelSession(started.sessionId), (error: unknown) => error instanceof BridgeError && error.code === 'session_not_found');
  } finally {
    await bridge.shutdown();
  }
});

test('cancel grace expiry terminates a hung CLI and still closes the session cleanly', async () => {
  const { bridge, cwd } = makeBridge('ignore-cancel', {
    sessionOverrides: { bootTimeoutMs: 10_000, turnTimeoutMs: 15_000, pollIntervalMs: 25, cancelGraceMs: 120 },
  });
  try {
    const started = await bridge.startTurn({ cwd, prompt: 'hang around' });
    await waitFor(() => bridge.getTurn(started.turnId).events.some((event) => event.type === 'assistant_delta'));

    const cancelled = bridge.cancelTurn(started.turnId);
    assert.equal(cancelled.cancelled, true);
    const result = await bridge.waitForTurn(started.turnId);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.code, 'cancelled');
    // The fake ignored Ctrl-C, so the bridge fell back to terminating the PTY.
    assert.equal(bridge.getSessionInfo(started.sessionId).status, 'exited');

    const closed = await bridge.cancelSession(started.sessionId, { close: true });
    assert.equal(closed.closed, true);
    assert.equal(bridge.listSessions().length, 0);
    await assert.rejects(() => bridge.cancelSession(started.sessionId), (error: unknown) => error instanceof BridgeError && error.code === 'session_not_found');
  } finally {
    await bridge.shutdown();
  }
});

test('rejects unknown sessions, invalid prompts, busy sessions, and missing binaries', async () => {
  const { bridge, cwd } = makeBridge('hang');
  try {
    await assert.rejects(() => bridge.startTurn({ sessionId: 'missing', prompt: 'hello' }), (error: unknown) => error instanceof BridgeError && error.code === 'session_not_found');
    await assert.rejects(() => bridge.startTurn({ cwd, prompt: '/model' }), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');

    const started = await bridge.startTurn({ cwd, prompt: 'hold the session' });
    try {
      await assert.rejects(() => bridge.startTurn({ sessionId: started.sessionId, prompt: 'second' }), (error: unknown) => error instanceof BridgeError && error.code === 'turn_in_progress');
    } finally {
      await bridge.cancelTurn(started.turnId);
      await bridge.waitForTurn(started.turnId);
    }
  } finally {
    await bridge.shutdown();
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-bridge-missing-'));
  const missing = new Bridge({ env: { ...process.env, FREEBUFF_BIN: path.join(root, 'missing'), FREEBUFF_CONFIG_DIR: path.join(root, 'config') } });
  try {
    assert.equal(missing.status().binary.found, false);
    await assert.rejects(() => missing.createSession({ cwd: root }), (error: unknown) => error instanceof BridgeError && error.code === 'freebuff_not_installed');
  } finally {
    await missing.shutdown();
  }
});

test('confirmAdmission is opt-in and explicit for MCP-style callers', async () => {
  const { bridge, cwd } = makeBridge('admission');
  try {
    const created = await bridge.createSession({ cwd });
    const denied = await bridge.runTurnAndWait({ sessionId: created.sessionId, prompt: 'deploy' });
    assert.equal(denied.status, 'failed');
    assert.equal(denied.code, 'needs_user_confirmation');
    assert.equal(denied.confirmation?.kind, 'admission');

    const confirmed = await bridge.runTurnAndWait({ sessionId: created.sessionId, prompt: 'deploy', confirmAdmission: true });
    assert.equal(confirmed.status, 'completed');
    assert.equal(confirmed.reply, 'Echo: deploy');
  } finally {
    await bridge.shutdown();
  }
});

test('subscribe receives live events, including turns started without onEvent, and unsubscribes', async () => {
  const { bridge, cwd } = makeBridge();
  try {
    const seen: string[] = [];
    const unsubscribe = bridge.subscribe((event) => seen.push(event.type));
    const first = await bridge.runTurnAndWait({ cwd, prompt: 'events please' });
    assert.equal(first.status, 'completed');
    assert.ok(seen.includes('assistant_delta'));
    assert.ok(seen.includes('turn_completed'));
    unsubscribe();
    const before = seen.length;
    await bridge.runTurnAndWait({ sessionId: first.sessionId, prompt: 'again' });
    assert.equal(seen.length, before);
  } finally {
    await bridge.shutdown();
  }
});

test('shutdown aborts active turns, closes every PTY, and clears stored turns', async () => {
  const { bridge, cwd } = makeBridge('hang');
  const started = await bridge.startTurn({ cwd, prompt: 'never finishes' });
  const done = bridge.waitForTurn(started.turnId);
  await waitFor(() => bridge.getTurn(started.turnId).events.some((event) => event.type === 'assistant_delta'));
  await bridge.shutdown();
  const result = await done;
  assert.notEqual(result.status, 'completed');
  assert.equal(bridge.listSessions().length, 0);
  assert.equal(bridge.status().sessions.total, 0);
  assert.throws(() => bridge.getTurn(started.turnId), (error: unknown) => error instanceof BridgeError && error.code === 'turn_not_found');
});

test('allowedWorkspaceRoots blocks outside directories and symlink escapes', async () => {
  const { bridge, cwd } = makeBridge();
  try {
    const root = path.dirname(cwd); // temp root; sibling outside is under root
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-outside-'));
    const inside = path.join(cwd, 'sub');
    fs.mkdirSync(inside, { recursive: true });
    const escape = path.join(cwd, 'escape');
    fs.symlinkSync(outside, escape, 'dir');

    const scoped = new Bridge({
      env: { ...process.env, FREEBUFF_BIN: FAKE_BIN, FREEBUFF_CONFIG_DIR: path.join(root, 'config2'), FREEBUFF_BRIDGE_WORKSPACE: cwd },
      allowedWorkspaceRoots: [cwd],
    });
    try {
      assert.equal(scoped.resolveWorkspace('sub'), inside);
      assert.equal(scoped.resolveWorkspace(cwd), cwd);
      assert.throws(() => scoped.resolveWorkspace(outside), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input' && /outside the allowed roots/.test(error.message));
      assert.throws(() => scoped.resolveWorkspace(escape), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input' && /outside the allowed roots/.test(error.message));
    } finally {
      await scoped.shutdown();
    }
  } finally {
    await bridge.shutdown();
  }
});

test('maxSessions is a hard cap even while existing sessions are actively running', async () => {
  const { bridge, cwd } = makeBridge('hang', { maxSessions: 2 });
  try {
    const first = await bridge.startTurn({ cwd, prompt: 'active one' });
    const second = await bridge.startTurn({ cwd, prompt: 'active two' });
    assert.equal(bridge.listSessions().length, 2);
    await assert.rejects(
      () => bridge.startTurn({ cwd, prompt: 'active three' }),
      (error: unknown) => error instanceof BridgeError && error.code === 'session_limit' && /Maximum concurrent bridge sessions/.test(error.message),
    );
    assert.equal(bridge.listSessions().length, 2);

    await bridge.cancelSession(first.sessionId, { close: true });
    await bridge.waitForTurn(first.turnId);
    const third = await bridge.startTurn({ cwd, prompt: 'active three' });
    assert.equal(third.status, 'running');
    assert.equal(bridge.listSessions().length, 2);

    await bridge.cancelSession(second.sessionId, { close: true });
    await bridge.waitForTurn(second.turnId);
    await bridge.cancelSession(third.sessionId, { close: true });
    await bridge.waitForTurn(third.turnId);
  } finally {
    await bridge.shutdown();
  }
});

test('maxSessions cap is atomic under concurrent createSession bursts', async () => {
  const { bridge, cwd } = makeBridge('success', { maxSessions: 2 });
  try {
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => bridge.createSession({ cwd })));
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(fulfilled.length, 2, 'only maxSessions boots may win a concurrent burst');
    assert.equal(rejected.length, 3);
    for (const result of rejected) {
      assert.ok(result.reason instanceof BridgeError);
      assert.equal(result.reason.code, 'session_limit');
    }
    assert.equal(bridge.listSessions().length, 2);
  } finally {
    await bridge.shutdown();
  }
});

test('bounds stored turns and per-turn events while preserving monotonic cursors', async () => {
  const { bridge, cwd } = makeBridge('success', { maxStoredTurns: 1, maxEventsPerTurn: 2 });
  try {
    const first = await bridge.runTurnAndWait({ cwd, prompt: 'turn one' });
    assert.equal(first.status, 'completed');
    const firstSnap = bridge.getTurn(first.turnId, 0);
    assert.ok(firstSnap.events.length <= 2, `expected <=2 stored events, got ${firstSnap.events.length}`);
    assert.ok(firstSnap.events.length >= 1);
    for (let i = 1; i < firstSnap.events.length; i += 1) {
      assert.ok(firstSnap.events[i]!.sequence > firstSnap.events[i - 1]!.sequence);
    }
    assert.equal(firstSnap.nextSequence, firstSnap.events.at(-1)!.sequence);

    const second = await bridge.runTurnAndWait({ sessionId: first.sessionId, prompt: 'turn two' });
    assert.equal(second.status, 'completed');
    assert.equal(second.reply, 'Echo: turn two');
    assert.throws(() => bridge.getTurn(first.turnId), (error: unknown) => error instanceof BridgeError && error.code === 'turn_not_found');
    const secondSnap = bridge.getTurn(second.turnId, 0);
    assert.ok(secondSnap.events.length <= 2);
    assert.equal(secondSnap.reply, 'Echo: turn two');
  } finally {
    await bridge.shutdown();
  }
});
