import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BridgeError } from '../src/errors.js';
import { formatPastePayload, MAX_PROMPT_CHARS, normalizePrompt } from '../src/prompt.js';

test('normalizes line endings, trims, and keeps ordinary multiline prompts', () => {
  assert.equal(normalizePrompt('  fix the bug\r\nrun tests\rplease  '), 'fix the bug\nrun tests\nplease');
});

test('strips terminal control characters so a prompt cannot inject keystrokes', () => {
  const cleaned = normalizePrompt('hello\u0003\u001b[200~world\u001b[201~\u0000\u007f\u009b');
  assert.equal(cleaned, 'hello[200~world[201~');
  assert.doesNotMatch(cleaned, /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/);
});

test('rejects empty, whitespace-only, oversized, and slash-command prompts', () => {
  for (const bad of ['', '   \n\t ', '/model', '  /help']) {
    assert.throws(() => normalizePrompt(bad), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input', bad);
  }
  assert.throws(() => normalizePrompt('x'.repeat(MAX_PROMPT_CHARS + 1)), (error: unknown) => error instanceof BridgeError && error.code === 'invalid_input');
  assert.equal(normalizePrompt('x'.repeat(MAX_PROMPT_CHARS)).length, MAX_PROMPT_CHARS);
});

test('formatPastePayload collapses newlines only on Windows', () => {
  assert.equal(formatPastePayload('a\nb\n\nc', 'linux'), 'a\nb\n\nc');
  assert.equal(formatPastePayload('a\nb\n\nc', 'win32'), 'a b c');
});
