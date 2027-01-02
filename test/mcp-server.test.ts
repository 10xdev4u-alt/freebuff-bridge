import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-freebuff.mjs', import.meta.url));
if (process.platform !== 'win32') fs.chmodSync(FAKE_BIN, 0o755);

function cleanEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (typeof value === 'string') env[key] = value;
  return { ...env, ...overrides };
}

interface McpHarness {
  client: Client;
  cwd: string;
  configDir: string;
  close: () => Promise<void>;
}

async function connectMcp(scenario = 'success', extraEnv: Record<string, string> = {}): Promise<McpHarness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-mcp-test-'));
  const cwd = path.join(root, 'workspace');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const env = cleanEnv({
    FREEBUFF_CONFIG_DIR: configDir,
    FREEBUFF_BRIDGE_WORKSPACE: cwd,
    FAKE_FREEBUFF_SCENARIO: scenario,
    FAKE_FREEBUFF_BOOT_MS: '15',
    ...(extraEnv.FREEBUFF_BIN ? {} : { FREEBUFF_BIN: FAKE_BIN }),
    ...extraEnv,
  });
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], env, cwd: root, stderr: 'pipe' });
  const client = new Client({ name: 'freebuff-bridge-mcp-test', version: '0.0.0' });
  await client.connect(transport);
  return { client, cwd, configDir, close: async () => { await client.close().catch(() => undefined); } };
}

function structured(result: unknown): Record<string, any> {
  return ((result as { structuredContent?: Record<string, any> }).structuredContent ?? {}) as Record<string, any>;
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n');
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('waitFor timed out');
}

test('MCP server lists tools with annotations and answers status over stdio', async () => {
  const h = await connectMcp();
  try {
    const listed = await h.client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['freebuff_cancel', 'freebuff_run', 'freebuff_sessions', 'freebuff_start', 'freebuff_status', 'freebuff_turn']);
    const runTool = listed.tools.find((tool) => tool.name === 'freebuff_run')!;
    assert.equal(runTool.annotations?.destructiveHint, true);
    assert.equal(runTool.annotations?.openWorldHint, true);
    const statusTool = listed.tools.find((tool) => tool.name === 'freebuff_status')!;
    assert.equal(statusTool.annotations?.readOnlyHint, true);

    const result = await h.client.callTool({ name: 'freebuff_status', arguments: {} });
    assert.notEqual(result.isError, true);
    const payload = structured(result);
    assert.equal(payload.ok, true);
    assert.equal(payload.binary.found, true);
    assert.equal(payload.binary.source, 'env');
    assert.equal(payload.workspace, h.cwd);
    assert.equal(payload.capabilities.modelSelection, false);
    assert.match(textOf(result), /freebuff-bridge 0\.14\.0/);
  } finally {
    await h.close();
  }
});

test('freebuff_run streams progress, completes, returns the reply, and closes ephemeral sessions', async () => {
  const h = await connectMcp('success');
  try {
    const progress: Array<{ progress: number; message?: string }> = [];
    const result = await h.client.callTool(
      { name: 'freebuff_run', arguments: { prompt: 'hello over mcp' } },
      { onprogress: (update) => progress.push(update as { progress: number; message?: string }) },
    );
    assert.notEqual(result.isError, true);
    const payload = structured(result);
    assert.equal(payload.ok, true);
    assert.equal(payload.status, 'completed');
    assert.equal(payload.reply, 'Echo: hello over mcp');
    assert.equal(payload.ephemeral, true);
    assert.equal(payload.cwd, h.cwd);
    assert.equal(textOf(result), 'Echo: hello over mcp');
    assert.ok(progress.length >= 1, 'expected at least one progress notification');
    assert.ok(progress.every((p, index) => index === 0 || p.progress > progress[index - 1]!.progress), 'progress must increase');
    assert.ok(progress.some((p) => /Freebuff/.test(p.message ?? '')));

    const sessions = structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} }));
    assert.deepEqual(sessions.sessions, []);
  } finally {
    await h.close();
  }
});

test('freebuff_start/turn/cancel drive a hung turn and reject concurrent turns on the same session', async () => {
  const h = await connectMcp('hang');
  try {
    const started = structured(await h.client.callTool({ name: 'freebuff_start', arguments: { prompt: 'work forever' } }));
    assert.equal(started.ok, true);
    assert.equal(started.status, 'running');
    const { turnId, sessionId } = started as { turnId: string; sessionId: string };

    await waitFor(async () => {
      const snap = structured(await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId } }));
      return snap.status === 'running' && snap.events.some((event: { type: string }) => event.type === 'assistant_delta');
    });
    const running = structured(await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId } }));
    assert.equal(running.status, 'running');
    assert.ok(running.nextSequence > 0);

    const busy = await h.client.callTool({ name: 'freebuff_start', arguments: { sessionId, prompt: 'second task' } });
    assert.equal(busy.isError, true);
    assert.equal(structured(busy).error.code, 'turn_in_progress');

    const cancelled = structured(await h.client.callTool({ name: 'freebuff_cancel', arguments: { turnId } }));
    assert.equal(cancelled.cancelled, true);
    await waitFor(async () => {
      const snap = structured(await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId, afterSequence: running.nextSequence } }));
      return snap.status === 'cancelled';
    });
    const final = structured(await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId } }));
    assert.equal(final.status, 'cancelled');
    assert.equal(final.code, 'cancelled');

    const closed = structured(await h.client.callTool({ name: 'freebuff_cancel', arguments: { sessionId, closeSession: true } }));
    assert.equal(closed.closed, true);
    assert.deepEqual(structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} })).sessions, []);
  } finally {
    await h.close();
  }
});

test('freebuff_run denies admission by default and confirms only when explicitly allowed', async () => {
  const h = await connectMcp('admission');
  try {
    const denied = await h.client.callTool({ name: 'freebuff_run', arguments: { prompt: 'start a live session' } });
    assert.equal(denied.isError, true);
    const deniedPayload = structured(denied);
    assert.equal(deniedPayload.status, 'failed');
    assert.equal(deniedPayload.code, 'needs_user_confirmation');
    assert.equal(deniedPayload.confirmation.kind, 'admission');
    assert.match(textOf(denied), /confirm and send/);
    assert.deepEqual(structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} })).sessions, []);

    const confirmed = await h.client.callTool({ name: 'freebuff_run', arguments: { prompt: 'start a live session', confirmAdmission: true } });
    assert.notEqual(confirmed.isError, true);
    const payload = structured(confirmed);
    assert.equal(payload.status, 'completed');
    assert.equal(payload.reply, 'Echo: start a live session');
  } finally {
    await h.close();
  }
});

test('session reuse via freebuff_start then freebuff_run keeps the PTY alive until closed', async () => {
  const h = await connectMcp('success');
  try {
    const started = structured(await h.client.callTool({ name: 'freebuff_start', arguments: { prompt: 'turn one' } }));
    const { turnId, sessionId } = started as { turnId: string; sessionId: string };
    await waitFor(async () => structured(await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId } })).status === 'completed');
    const first = structured(await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId } }));
    assert.equal(first.reply, 'Echo: turn one');

    const sessionsBefore = structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} })).sessions;
    assert.equal(sessionsBefore.length, 1);
    assert.equal(sessionsBefore[0].sessionId, sessionId);

    const second = structured(await h.client.callTool({ name: 'freebuff_run', arguments: { sessionId, prompt: 'turn two' } }));
    assert.equal(second.status, 'completed');
    assert.equal(second.reply, 'Echo: turn two');
    assert.equal(second.ephemeral, false);
    assert.equal(structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} })).sessions.length, 1);

    const closed = structured(await h.client.callTool({ name: 'freebuff_cancel', arguments: { sessionId, closeSession: true } }));
    assert.equal(closed.closed, true);
    assert.deepEqual(structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} })).sessions, []);
  } finally {
    await h.close();
  }
});

test('tool errors are structured and safe: slash prompt, unknown turn, empty cancel, missing binary', async () => {
  const h = await connectMcp('success');
  try {
    const slash = await h.client.callTool({ name: 'freebuff_run', arguments: { prompt: '/model' } });
    assert.equal(slash.isError, true);
    assert.equal(structured(slash).error.code, 'invalid_input');
    assert.deepEqual(structured(await h.client.callTool({ name: 'freebuff_sessions', arguments: {} })).sessions, []);

    const unknownTurn = await h.client.callTool({ name: 'freebuff_turn', arguments: { turnId: 'nope' } });
    assert.equal(unknownTurn.isError, true);
    assert.equal(structured(unknownTurn).error.code, 'turn_not_found');

    const emptyCancel = await h.client.callTool({ name: 'freebuff_cancel', arguments: {} });
    assert.equal(emptyCancel.isError, true);
    assert.equal(structured(emptyCancel).error.code, 'invalid_input');

    // Both the text block and structured payload redact secrets that can arrive via error messages.
    const secretDir = path.join(os.tmpdir(), 'freebuff-missing-dev@example.com');
    const secretError = await h.client.callTool({ name: 'freebuff_start', arguments: { prompt: 'hello', cwd: secretDir } });
    assert.equal(secretError.isError, true);
    assert.equal(structured(secretError).error.code, 'invalid_input');
    assert.doesNotMatch(textOf(secretError), /dev@example\.com/);
    assert.match(textOf(secretError), /\[redacted-email\]/);
    assert.doesNotMatch(JSON.stringify(structured(secretError)), /dev@example\.com/);
  } finally {
    await h.close();
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-mcp-missing-'));
  const missing = await connectMcp('success', { FREEBUFF_BIN: path.join(root, 'missing'), FREEBUFF_CONFIG_DIR: path.join(root, 'config') });
  try {
    const result = await missing.client.callTool({ name: 'freebuff_run', arguments: { prompt: 'hello' } });
    assert.equal(result.isError, true);
    assert.equal(structured(result).error.code, 'freebuff_not_installed');
  } finally {
    await missing.close();
  }
});

test('MCP tools advertise JSON Schema output schemas for structuredContent', async () => {
  const h = await connectMcp();
  try {
    const listed = await h.client.listTools();
    const expectedRequired: Record<string, string[]> = {
      freebuff_status: ['ok', 'bridge', 'platform', 'workspace', 'binary', 'sessions', 'capabilities'],
      freebuff_run: ['ok', 'turnId', 'sessionId', 'status', 'reply', 'cwd', 'ephemeral'],
      freebuff_start: ['ok', 'turnId', 'sessionId', 'cwd', 'status'],
      freebuff_turn: ['ok', 'turnId', 'sessionId', 'cwd', 'status', 'createdAt', 'events', 'nextSequence'],
      freebuff_cancel: ['ok', 'cancelled', 'closed'],
      freebuff_sessions: ['ok', 'sessions'],
    };
    for (const [name, required] of Object.entries(expectedRequired)) {
      const tool = listed.tools.find((item) => item.name === name);
      assert.ok(tool, `missing tool ${name}`);
      assert.ok(tool.outputSchema, `${name} should advertise an outputSchema`);
      const schema = tool.outputSchema as { type?: unknown; required?: unknown; properties?: Record<string, unknown> };
      assert.equal(schema.type, 'object', `${name} outputSchema top-level type`);
      assert.ok(Array.isArray(schema.required), `${name} outputSchema required array`);
      assert.deepEqual([...(schema.required as string[])].sort(), [...required].sort(), `${name} outputSchema required fields`);
      for (const key of required) assert.ok(schema.properties && key in schema.properties, `${name} outputSchema missing property ${key}`);
    }
    const runTool = listed.tools.find((item) => item.name === 'freebuff_run')!;
    const runSchema = runTool.outputSchema as { properties?: Record<string, { type?: unknown }> };
    assert.equal(runSchema.properties?.ok?.type, 'boolean');
    const startTool = listed.tools.find((item) => item.name === 'freebuff_start')!;
    const startSchema = startTool.outputSchema as { properties?: Record<string, { const?: unknown }> };
    assert.equal(startSchema.properties?.status?.const, 'running');
  } finally {
    await h.close();
  }
});
