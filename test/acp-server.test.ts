import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as acp from '@agentclientprotocol/sdk';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-freebuff.mjs', import.meta.url));
if (process.platform !== 'win32') fs.chmodSync(FAKE_BIN, 0o755);

function cleanEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (typeof value === 'string') env[key] = value;
  return { ...env, ...overrides };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitExit(child: ChildProcessWithoutNullStreams, timeoutMs = 10_000): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return Promise.race([
    once(child, 'exit').then(() => true),
    sleep(timeoutMs).then(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      return false;
    }),
  ]);
}

interface AcpHarness {
  cwd: string;
  configDir: string;
  updates: acp.SessionNotification[];
  permissionRequests: acp.RequestPermissionRequest[];
  permissionDecider: (request: acp.RequestPermissionRequest) => boolean;
  stderr: () => string;
  child: ChildProcessWithoutNullStreams;
}

async function spawnAcp(scenario: string): Promise<AcpHarness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-acp-test-'));
  const cwd = path.join(root, 'workspace');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const child = spawn(process.execPath, [CLI, 'acp'], {
    cwd: root,
    env: cleanEnv({
      FREEBUFF_BIN: FAKE_BIN,
      FREEBUFF_CONFIG_DIR: configDir,
      FREEBUFF_BRIDGE_WORKSPACE: cwd,
      FAKE_FREEBUFF_SCENARIO: scenario,
      FAKE_FREEBUFF_BOOT_MS: '15',
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  child.on('error', (error) => {
    stderr += `\nchild error: ${error.message}`;
  });
  const updates: acp.SessionNotification[] = [];
  const permissionRequests: acp.RequestPermissionRequest[] = [];
  const harness: AcpHarness = {
    cwd,
    configDir,
    updates,
    permissionRequests,
    permissionDecider: () => false,
    stderr: () => stderr,
    child,
  };
  return harness;
}

async function runWithAcp(scenario: string, fn: (h: AcpHarness, ctx: acp.ClientContext) => Promise<void>): Promise<void> {
  const h = await spawnAcp(scenario);
  const app = acp
    .client({ name: 'freebuff-bridge-acp-test' })
    .onNotification(acp.methods.client.session.update, (ctx) => {
      h.updates.push(ctx.params);
    })
    .onRequest(acp.methods.client.session.requestPermission, async (ctx) => {
      h.permissionRequests.push(ctx.params);
      return {
        outcome: {
          outcome: 'selected' as const,
          optionId: h.permissionDecider(ctx.params) ? 'allow-once' : 'reject-once',
        },
      };
    });
  const stream = acp.ndJsonStream(
    Writable.toWeb(h.child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(h.child.stdout) as ReadableStream<Uint8Array>,
  );
  try {
    await app.connectWith(stream, async (ctx) => {
      await fn(h, ctx);
    });
  } catch (error) {
    if (h.stderr()) console.error(`ACP child stderr:\n${h.stderr()}`);
    throw error;
  } finally {
    // ACP hosts close the agent's stdin (or terminate it) when the conversation ends.
    try {
      h.child.stdin.end();
    } catch {
      // already closed
    }
    if (!(await waitExit(h.child, 10_000))) {
      throw new Error(`ACP child did not exit after connection close. stderr:\n${h.stderr()}`);
    }
  }
}

async function initialize(ctx: acp.ClientContext): Promise<acp.InitializeResponse> {
  return ctx.request(acp.methods.agent.initialize, {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'freebuff-bridge-acp-test', version: '0.0.0' },
  });
}

function assistantText(updates: acp.SessionNotification[]): string {
  return updates
    .filter((notification) => notification.update.sessionUpdate === 'agent_message_chunk')
    .map((notification) => ((notification.update as { content?: { type?: string; text?: string } }).content?.text ?? ''))
    .join('');
}

test('v1 handshake advertises honest capabilities; v2-shaped initialize gets protocolVersion 1', async () => {
  await runWithAcp('success', async (h, ctx) => {
    const init = await initialize(ctx);
    assert.equal(init.protocolVersion, 1);
    assert.equal(init.agentCapabilities?.loadSession, false);
    assert.deepEqual(init.agentCapabilities?.promptCapabilities, { image: false, audio: false, embeddedContext: false });
    assert.deepEqual(init.agentCapabilities?.mcpCapabilities, { http: false, sse: false });
    assert.equal(init.agentInfo?.name, 'freebuff-bridge');
    assert.deepEqual(init.authMethods, []);
  });

  // Raw v2-preview probe (T3 Code style) plus stdout purity check.
  const probe = await spawnAcp('success');
  const lines: string[] = [];
  probe.child.stdout.on('data', (chunk: Buffer) => lines.push(chunk.toString('utf8')));
  try {
    probe.child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: 2, capabilities: {}, info: { name: 'v2-probe', version: '0' } },
      })}\n`,
    );
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !probe.child.stdout.readableLength && !lines.join('').includes('\n')) await sleep(20);
    while (Date.now() < deadline && !lines.join('').includes('\n')) await sleep(20);
    const joined = lines.join('');
    const newline = joined.indexOf('\n');
    assert.ok(newline > 0, `expected a JSON-RPC response line, got: ${joined} ${probe.stderr()}`);
    assert.equal(joined.slice(0, newline).trim().split('\n').length, 1, 'stdout must carry one JSON-RPC message per line');
    const response = JSON.parse(joined.slice(0, newline));
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, 1);
    assert.equal(response.result.protocolVersion, 1);
    assert.equal(response.result.agentCapabilities.loadSession, false);
  } finally {
    probe.child.stdin.end();
    assert.equal(await waitExit(probe.child, 10_000), true);
  }
});

test('session/new, streaming prompt, second turn, and idempotent session/close', async () => {
  await runWithAcp('success', async (h, ctx) => {
    await initialize(ctx);
    const created = await ctx.request(acp.methods.agent.session.new, { cwd: h.cwd, mcpServers: [] });
    assert.match(created.sessionId, /^[0-9a-f-]{36}$/);
    assert.equal(created.modes ?? undefined, undefined, 'no bogus modes advertised');
    assert.equal(created.configOptions ?? undefined, undefined);

    const first = await ctx.request(acp.methods.agent.session.prompt, {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'hello from acp' }],
    });
    assert.equal(first.stopReason, 'end_turn');
    assert.ok(h.updates.length >= 1);
    assert.ok(h.updates.every((notification) => notification.sessionId === created.sessionId));
    assert.equal(assistantText(h.updates), 'Echo: hello from acp');

    const before = h.updates.length;
    const second = await ctx.request(acp.methods.agent.session.prompt, {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'second acp turn' }],
    });
    assert.equal(second.stopReason, 'end_turn');
    assert.equal(assistantText(h.updates.slice(before)), 'Echo: second acp turn');

    assert.deepEqual(await ctx.request(acp.methods.agent.session.close, { sessionId: created.sessionId }), {});
    assert.deepEqual(await ctx.request(acp.methods.agent.session.close, { sessionId: created.sessionId }), {});
    await assert.rejects(
      () => ctx.request(acp.methods.agent.session.prompt, { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'after close' }] }),
      (error: unknown) => {
        const record = error as { code?: number; message?: string };
        return record.code === -32002 || /not found/i.test(record.message ?? '');
      },
    );
  });
});

test('session/cancel cancels an active prompt with stopReason cancelled', async () => {
  await runWithAcp('hang', async (h, ctx) => {
    await initialize(ctx);
    const { sessionId } = await ctx.request(acp.methods.agent.session.new, { cwd: h.cwd, mcpServers: [] });
    const promptPromise = ctx.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: 'text', text: 'hang until cancelled' }],
    });
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline && assistantText(h.updates).length === 0) await sleep(20);
    assert.ok(h.updates.some((notification) => notification.update.sessionUpdate === 'agent_message_chunk'));
    await ctx.notify(acp.methods.agent.session.cancel, { sessionId });
    const response = await promptPromise;
    assert.equal(response.stopReason, 'cancelled');
    assert.deepEqual(await ctx.request(acp.methods.agent.session.close, { sessionId }), {});
  });
});

test('admission uses session/request_permission and fails closed when the client declines', async () => {
  await runWithAcp('admission', async (h, ctx) => {
    await initialize(ctx);
    const { sessionId } = await ctx.request(acp.methods.agent.session.new, { cwd: h.cwd, mcpServers: [] });

    h.permissionDecider = () => false;
    await assert.rejects(
      () =>
        ctx.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: 'text', text: 'start a live session' }],
        }),
      (error: unknown) => {
        const record = error as { data?: { code?: string; confirmation?: { kind?: string; text?: string } } };
        return record.data?.code === 'needs_user_confirmation' && record.data?.confirmation?.kind === 'admission' && /confirm and send/.test(record.data?.confirmation?.text ?? '');
      },
    );
    assert.equal(h.permissionRequests.length, 1);
    const permission = h.permissionRequests[0]!;
    assert.equal(permission.sessionId, sessionId);
    assert.deepEqual(permission.options.map((option) => option.kind).sort(), ['allow_once', 'reject_once']);
    assert.match(permission.toolCall.title ?? '', /confirm/i);

    h.permissionDecider = (request) => request.options.some((option) => option.optionId === 'allow-once');
    const before = h.updates.length;
    const response = await ctx.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: 'text', text: 'start a live session' }],
    });
    assert.equal(response.stopReason, 'end_turn');
    assert.equal(h.permissionRequests.length, 2);
    assert.equal(assistantText(h.updates.slice(before)), 'Echo: start a live session');
  });
});

test('explicit Freebuff refusal maps to stopReason refusal with visible text', async () => {
  await runWithAcp('refusal', async (h, ctx) => {
    await initialize(ctx);
    const { sessionId } = await ctx.request(acp.methods.agent.session.new, { cwd: h.cwd, mcpServers: [] });
    const response = await ctx.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: 'text', text: 'refuse this' }],
    });
    assert.equal(response.stopReason, 'refusal');
    assert.match(assistantText(h.updates), /can't help/i);
  });
});

test('invalid params are rejected without breaking the session: relative cwd, image block, slash prompt', async () => {
  await runWithAcp('success', async (h, ctx) => {
    await initialize(ctx);
    await assert.rejects(
      () => ctx.request(acp.methods.agent.session.new, { cwd: 'relative/path', mcpServers: [] }),
      (error: unknown) => (error as { code?: number }).code === -32602,
    );
    // Error messages are redacted before crossing the ACP boundary.
    const secretCwd = path.join(os.tmpdir(), 'freebuff-acp-missing-dev@example.com');
    await assert.rejects(
      () => ctx.request(acp.methods.agent.session.new, { cwd: secretCwd, mcpServers: [] }),
      (error: unknown) => {
        const record = error as { code?: number; message?: string };
        return record.code === -32602 && !/dev@example\.com/.test(record.message ?? '') && /\[redacted-email\]/.test(record.message ?? '');
      },
    );
    const { sessionId } = await ctx.request(acp.methods.agent.session.new, { cwd: h.cwd, mcpServers: [] });

    await assert.rejects(
      () =>
        ctx.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }],
        }),
      (error: unknown) => (error as { code?: number }).code === -32602 && /Unsupported prompt content block/.test((error as { message?: string }).message ?? ''),
    );
    await assert.rejects(
      () => ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: '/model' }] }),
      (error: unknown) => (error as { code?: number }).code === -32602 && /Freebuff CLI commands/.test((error as { message?: string }).message ?? ''),
    );

    const ok = await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'still works' }] });
    assert.equal(ok.stopReason, 'end_turn');
    assert.equal(assistantText(h.updates), 'Echo: still works');
  });
});

test('signed-out CLI surfaces authRequired from session/new and the process exits on stdin close', async () => {
  await runWithAcp('signed-out', async (_h, ctx) => {
    await initialize(ctx);
    await assert.rejects(
      () => ctx.request(acp.methods.agent.session.new, { cwd: _h.cwd, mcpServers: [] }),
      (error: unknown) => {
        const record = error as { data?: { code?: string }; message?: string };
        return record.data?.code === 'signed_out' && /freebuff login/i.test(record.message ?? '');
      },
    );
  });
});
