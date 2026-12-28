import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BridgeError } from '../src/errors.js';
import { FreebuffSession, type FreebuffSessionOptions } from '../src/session.js';
import type { BridgeEvent } from '../src/types.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-freebuff.mjs', import.meta.url));
if (process.platform !== 'win32') fs.chmodSync(FAKE_BIN, 0o755);

interface Harness {
  session: FreebuffSession;
  cwd: string;
  configDir: string;
  close: () => Promise<void>;
}

function makeSession(scenario: string, overrides: Partial<FreebuffSessionOptions> = {}): Harness {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-session-'));
  const cwd = path.join(root, 'workspace');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const session = new FreebuffSession({
    binary: FAKE_BIN,
    cwd,
    configDir,
    env: {
      ...process.env,
      FREEBUFF_CONFIG_DIR: configDir,
      FAKE_FREEBUFF_SCENARIO: scenario,
      FAKE_FREEBUFF_BOOT_MS: '15',
    },
    bootTimeoutMs: 1_500,
    turnTimeoutMs: 2_000,
    pollIntervalMs: 25,
    cancelGraceMs: 250,
    ...overrides,
  });
  return { session, cwd, configDir, close: async () => { await session.close(); } };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timed out');
}

test('completes a streamed turn from on-disk chat state and supports a second turn', async () => {
  const h = makeSession('success');
  try {
    assert.equal(h.session.status, 'starting');
    await h.session.start();
    assert.equal(h.session.status, 'ready');

    const events: BridgeEvent[] = [];
    const first = await h.session.runTurn('say hello', { onEvent: (event) => events.push(event) });
    assert.equal(first.status, 'completed');
    assert.equal(first.reply, 'Echo: say hello');
    assert.ok(first.conversationId);
    assert.ok(events.some((event) => event.type === 'turn_started'));
    assert.ok(events.some((event) => event.type === 'assistant_delta'));
    assert.ok(events.some((event) => event.type === 'assistant_message'));
    const deltas = events.filter((event) => event.type === 'assistant_delta').map((event) => event.message ?? '').join('');
    assert.equal(deltas, first.reply);
    assert.equal(events.at(-1)?.type, 'turn_completed');
    assert.equal(h.session.status, 'ready');

    const second = await h.session.runTurn('second task');
    assert.equal(second.status, 'completed');
    assert.equal(second.reply, 'Echo: second task');
    assert.ok(second.events[0]!.sequence > events.at(-1)!.sequence);
  } finally {
    await h.close();
  }
  assert.equal(h.session.exited, true);
});

test('preserves multiline prompts and rejects slash commands before touching the PTY', async () => {
  const h = makeSession('success');
  try {
    await h.session.start();
    await assert.rejects(() => h.session.runTurn('/model'), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');
    assert.equal(h.session.status, 'ready');
    const result = await h.session.runTurn('line one\nline two');
    assert.equal(result.status, 'completed');
    assert.equal(result.reply, 'Echo: line one\nline two');
  } finally {
    await h.close();
  }
});

test('rejects concurrent prompts while a turn is active', async () => {
  const h = makeSession('hang');
  try {
    await h.session.start();
    const controller = new AbortController();
    let sawDelta = false;
    const running = h.session.runTurn('first task', { signal: controller.signal, onEvent: (event) => { if (event.type === 'assistant_delta') sawDelta = true; } });
    await waitFor(() => sawDelta);
    await assert.rejects(() => h.session.runTurn('second task'), (error: unknown) => error instanceof BridgeError && error.code === 'turn_in_progress');
    controller.abort();
    const result = await running;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.code, 'cancelled');
    assert.equal(h.session.status, 'ready');
  } finally {
    await h.close();
  }
});

test('login gate fails closed with signed_out and never presses Enter', async () => {
  const h = makeSession('signed-out');
  await assert.rejects(
    () => h.session.start(),
    (error: unknown) => error instanceof BridgeError && error.code === 'signed_out' && /freebuff login/.test(error.message),
  );
  assert.equal(h.session.exited, true);
});

test('already-running screen maps to session_takeover_required at boot', async () => {
  const h = makeSession('already-running');
  await assert.rejects(() => h.session.start(), (error: unknown) => error instanceof BridgeError && error.code === 'session_takeover_required');
  assert.equal(h.session.exited, true);
});

test('slow boot times out and terminates the child', async () => {
  const h = makeSession('slow-boot', { bootTimeoutMs: 180 });
  await assert.rejects(() => h.session.start(), (error: unknown) => error instanceof BridgeError && error.code === 'timeout');
  assert.equal(h.session.exited, true);
});

test('rate-limit, spend-limit, and dirty-composer screens fail with specific codes and stay usable', async () => {
  for (const [scenario, expected] of [['rate-limit', 'rate_limited'], ['spend-limit', 'spend_limit'], ['dirty-composer', 'composer_not_empty']] as const) {
    const h = makeSession(scenario);
    try {
      await h.session.start();
      const result = await h.session.runTurn('do work');
      assert.equal(result.status, 'failed', scenario);
      assert.equal(result.code, expected, scenario);
      assert.equal(h.session.status, 'ready', scenario);
    } finally {
      await h.close();
    }
  }
});

test('crash mid-turn reports exit code and preserves partial reply', async () => {
  const h = makeSession('crash');
  try {
    await h.session.start();
    const result = await h.session.runTurn('crash please');
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'crash');
    assert.match(result.message ?? '', /exit code 1/);
    assert.equal(h.session.status, 'exited');
  } finally {
    await h.session.terminate(100);
  }
});

test('timeout cancels a hung turn and returns it to ready', async () => {
  const h = makeSession('hang');
  try {
    await h.session.start();
    const result = await h.session.runTurn('hang forever', { timeoutMs: 300 });
    assert.equal(result.status, 'timeout');
    assert.equal(result.code, 'timeout');
    assert.match(result.message ?? '', /timed out/i);
    assert.equal(h.session.status, 'ready');
  } finally {
    await h.close();
  }
});

test('unconfirmed admission is denied without Enter; explicit confirmation proceeds', async () => {
  const h = makeSession('admission');
  try {
    await h.session.start();
    const denied = await h.session.runTurn('deploy to prod');
    assert.equal(denied.status, 'failed');
    assert.equal(denied.code, 'needs_user_confirmation');
    assert.equal(denied.confirmation?.kind, 'admission');
    assert.match(denied.message ?? '', /confirm and send/);
    assert.equal(h.session.status, 'ready');

    const seen: string[] = [];
    const confirmed = await h.session.runTurn('deploy to prod', {
      onConfirmation: async (request) => { seen.push(request.kind); return true; },
    });
    assert.deepEqual(seen, ['admission']);
    assert.equal(confirmed.status, 'completed');
    assert.equal(confirmed.reply, 'Echo: deploy to prod');
    assert.ok(confirmed.events.some((event) => event.type === 'confirmation_required'));
    assert.ok(confirmed.events.some((event) => event.type === 'notice'));
  } finally {
    await h.close();
  }
});

test('takeover and unknown Enter prompts fail closed even if the caller would confirm', async () => {
  for (const [scenario, expected] of [['takeover', 'session_takeover_required'], ['unknown-confirm', 'unknown_confirmation']] as const) {
    const h = makeSession(scenario);
    try {
      await h.session.start();
      let called = 0;
      const result = await h.session.runTurn('danger', { onConfirmation: () => { called += 1; return true; } });
      assert.equal(result.status, 'failed', scenario);
      assert.equal(result.code, expected, scenario);
      assert.equal(called, 0, scenario);
      assert.equal(h.session.status, 'ready', scenario);
    } finally {
      await h.close();
    }
  }
});

test('retry confirmation can be approved once and then completes', async () => {
  const h = makeSession('retry');
  try {
    await h.session.start();
    const result = await h.session.runTurn('retry me', { onConfirmation: (request) => request.kind === 'retry' });
    assert.equal(result.status, 'completed');
    assert.equal(result.reply, 'Echo: retry me');
  } finally {
    await h.close();
  }
});

test('explicit refusal and error-message variants map to classified failures', async () => {
  const refusal = makeSession('refusal');
  try {
    await refusal.session.start();
    const result = await refusal.session.runTurn('refuse this');
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'refusal');
  } finally {
    await refusal.close();
  }

  const errored = makeSession('error-message');
  try {
    await errored.session.start();
    const result = await errored.session.runTurn('trigger error');
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'turn_failed');
    assert.match(result.message ?? '', /Something went wrong/);
    assert.equal(errored.session.status, 'ready');
  } finally {
    await errored.close();
  }
});

test('closing a session with a working turn reaps the child cleanly', async () => {
  const h = makeSession('hang');
  await h.session.start();
  let sawDelta = false;
  const running = h.session.runTurn('hang until closed', { timeoutMs: 5_000, onEvent: (event) => { if (event.type === 'assistant_delta') sawDelta = true; } });
  await waitFor(() => sawDelta);
  await h.session.close();
  const result = await running;
  assert.equal(h.session.exited, true);
  assert.equal(h.session.status, 'exited');
  assert.notEqual(result.status, 'completed');
});
