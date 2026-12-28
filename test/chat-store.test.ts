import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  captureChatBaseline,
  chatDirFor,
  chatsRootFor,
  computeNewTurnDelta,
  findActiveChatAfter,
  isSafeChatId,
  listChatDirs,
  parseChatMessage,
  readChatSnapshot,
} from '../src/chat-store.js';

function fixture(): { root: string; cwd: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-chat-'));
  const cwd = path.join(root, 'my-project');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(cwd, { recursive: true });
  return { root, cwd, configDir };
}

function writeChat(configDir: string, cwd: string, chatId: string, messages: unknown, mtimeMs?: number): string {
  const dir = chatDirFor(cwd, chatId, configDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'chat-messages.json');
  fs.writeFileSync(file, JSON.stringify(messages));
  if (mtimeMs !== undefined) fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return dir;
}

test('chat directories rank by saved-file mtime, not directory mtime', async () => {
  const { cwd, configDir } = fixture();
  const older = writeChat(configDir, cwd, 'chat-2026-12-27T10-00-00-000Z', [{ variant: 'user', content: 'old' }], Date.now() - 60_000);
  const newerEmpty = chatDirFor(cwd, 'chat-2026-12-27T11-00-00-000Z', configDir);
  fs.mkdirSync(newerEmpty, { recursive: true });
  fs.writeFileSync(path.join(newerEmpty, 'log.jsonl'), 'launch log only\n');
  const listed = await listChatDirs(cwd, configDir);
  assert.equal(listed[0]?.id, 'chat-2026-12-27T10-00-00-000Z');
  assert.equal(listed[0]?.dir, fs.realpathSync(older));
  assert.equal(listed.length, 2);
});

test('parses chat messages: text blocks skip reasoning, content fallback, completeness flags', () => {
  const parsed = parseChatMessage({
    variant: 'ai',
    content: 'fallback',
    blocks: [
      { type: 'text', content: 'thinking...', textType: 'reasoning' },
      { type: 'text', content: 'Answer ' },
      { type: 'tool', toolName: 'write_file' },
      { type: 'text', content: 'here.' },
    ],
    isComplete: true,
    timestamp: 't1',
  });
  assert.equal(parsed?.text, 'Answer here.');
  assert.equal(parsed?.isComplete, true);
  assert.equal(parsed?.variant, 'ai');
  assert.equal(parseChatMessage({ variant: 'user', content: 'hi' })?.isComplete, false);
  assert.equal(parseChatMessage({ variant: 'error', content: 'boom' })?.isError, true);
  assert.equal(parseChatMessage({ variant: 'ai', content: 'x', isCompletion: true })?.isComplete, true);
  assert.equal(parseChatMessage(null), undefined);
});

test('missing chat-messages is an empty chat; null or torn JSON is corrupt, never complete', async () => {
  const { cwd, configDir } = fixture();
  const missingDir = chatDirFor(cwd, 'missing', configDir);
  fs.mkdirSync(missingDir, { recursive: true });
  assert.deepEqual(await readChatSnapshot(missingDir, 'missing'), { chatId: 'missing', dir: missingDir, messages: [], corrupt: false });

  const nullDir = chatDirFor(cwd, 'null-array', configDir);
  fs.mkdirSync(nullDir, { recursive: true });
  fs.writeFileSync(path.join(nullDir, 'chat-messages.json'), 'null');
  assert.equal((await readChatSnapshot(nullDir, 'null-array')).corrupt, true);

  const tornDir = chatDirFor(cwd, 'torn', configDir);
  fs.mkdirSync(tornDir, { recursive: true });
  fs.writeFileSync(path.join(tornDir, 'chat-messages.json'), '[{"variant":"ai"');
  assert.equal((await readChatSnapshot(tornDir, 'torn')).corrupt, true);
});

test('delta tracks streaming growth, completion, errors, and new user messages', () => {
  const partial = computeNewTurnDelta(
    { chatId: 'c', dir: '/x', corrupt: false, messages: [{ variant: 'user', text: 'do it', isComplete: false, isError: false }, { variant: 'ai', text: 'hel', isComplete: false, isError: false }] },
    0,
  );
  assert.equal(partial.complete, false);
  assert.equal(partial.text, 'hel');
  assert.equal(partial.sawNewUser, true);

  const done = computeNewTurnDelta(
    { chatId: 'c', dir: '/x', corrupt: false, messages: [{ variant: 'user', text: 'do it', isComplete: false, isError: false }, { variant: 'ai', text: 'hello', isComplete: true, isError: false }] },
    0,
  );
  assert.equal(done.complete, true);
  assert.equal(done.text, 'hello');

  const failed = computeNewTurnDelta(
    { chatId: 'c', dir: '/x', corrupt: false, messages: [{ variant: 'user', text: 'do it', isComplete: false, isError: false }, { variant: 'error', text: 'rate limited', isComplete: false, isError: true }] },
    0,
  );
  assert.equal(failed.failed, true);
  assert.equal(failed.complete, false);

  // Only the new suffix after the baseline counts.
  const secondTurn = computeNewTurnDelta(
    { chatId: 'c', dir: '/x', corrupt: false, messages: [{ variant: 'ai', text: 'old', isComplete: true, isError: false }, { variant: 'user', text: 'again', isComplete: false, isError: false }, { variant: 'ai', text: 'new', isComplete: true, isError: false }] },
    1,
  );
  assert.equal(secondTurn.text, 'new');
  assert.equal(secondTurn.complete, true);
});

test('findActiveChatAfter ignores the newer empty launch dir and finds the changed chat', async () => {
  const { cwd, configDir } = fixture();
  writeChat(configDir, cwd, 'existing', [{ variant: 'user', content: 'one' }, { variant: 'ai', content: 'old answer', isComplete: true }], Date.now() - 10_000);
  const emptyDir = chatDirFor(cwd, 'fresh-empty', configDir);
  fs.mkdirSync(emptyDir, { recursive: true });
  const baseline = await captureChatBaseline(cwd, configDir);
  assert.equal(await findActiveChatAfter(cwd, baseline, configDir), undefined);

  writeChat(
    configDir,
    cwd,
    'existing',
    [
      { variant: 'user', content: 'one' },
      { variant: 'ai', content: 'old answer', isComplete: true },
      { variant: 'user', content: 'two' },
      { variant: 'ai', content: 'new', isComplete: true },
    ],
    Date.now(),
  );
  const active = await findActiveChatAfter(cwd, baseline, configDir);
  assert.equal(active?.chat.id, 'existing');
  assert.equal(active?.baselineCount, 2);
  assert.equal(active?.delta.text, 'new');
  assert.equal(active?.delta.complete, true);
});

test('chat id validation rejects traversal', () => {
  assert.equal(isSafeChatId('2026-12-27T10-00-00-000Z'), true);
  assert.equal(isSafeChatId('../credentials'), false);
  assert.equal(isSafeChatId('a/b'), false);
  assert.equal(isSafeChatId('.hidden'), false);
  assert.equal(chatsRootFor('/work/demo', '/cfg'), path.join('/cfg', 'projects', 'demo', 'chats'));
});
