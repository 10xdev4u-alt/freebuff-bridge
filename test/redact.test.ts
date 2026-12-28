import assert from 'node:assert/strict';
import { test } from 'node:test';

import { redactString, redactValue, redactedTail } from '../src/redact.js';

test('redactString masks emails, bearer tokens, key-value secrets, and token shapes', () => {
  const input = [
    'Logged in as dev@example.com',
    'Authorization: Bearer abcdefghijklmnop',
    'authToken=cb_abcdefghijklmnopqrstuvwxyz',
    'api_key: super-secret-value',
    'github token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'cookie=session-cookie-value',
  ].join('\n');
  const output = redactString(input);
  assert.doesNotMatch(output, /dev@example\.com/);
  assert.doesNotMatch(output, /abcdefghijklmnop/);
  assert.doesNotMatch(output, /super-secret-value/);
  assert.doesNotMatch(output, /ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ/);
  assert.doesNotMatch(output, /session-cookie-value/);
  assert.match(output, /\[redacted-email\]/);
  assert.match(output, /Authorization: Bearer \[redacted\]/);
  assert.match(output, /authToken=\[redacted\]/);
});

test('redactString leaves ordinary technical prose intact', () => {
  const text = 'The token budget is 100k; run npm test and check the model picker.';
  assert.equal(redactString(text), text);
});

test('redactValue masks secret-named fields and handles cycles and long strings', () => {
  const cyclic: Record<string, unknown> = { ok: true, authToken: 'raw-secret', nested: { email: 'a@b.co' } };
  cyclic.self = cyclic;
  const result = redactValue(cyclic, { maxString: 20 }) as Record<string, unknown>;
  assert.equal(result.authToken, '[redacted]');
  assert.equal(result.self, '[circular]');
  assert.deepEqual(result.nested, { email: '[redacted-email]' });
  assert.equal(result.ok, true);
  assert.ok(String(redactValue('x'.repeat(100), { maxString: 10 })).endsWith('…[truncated]'));
});

test('redactedTail keeps only the last non-empty lines and redacts them', () => {
  const tail = redactedTail(['first', 'second', '', 'mail me at a@b.co', 'last'].join('\n'), 2);
  assert.equal(tail, 'mail me at [redacted-email]\nlast');
});
