import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  detectConfirmation,
  detectLoginRequired,
  detectRateLimit,
  detectRefusal,
  detectSpendLimit,
  READY_SCREEN_RE,
} from '../src/signals.js';

test('readiness markers include the upstream e2e footer and landing copy', () => {
  assert.match('╭───╮\n│ for history │', READY_SCREEN_RE);
  assert.match('Enter a coding task', READY_SCREEN_RE);
  assert.match('/model to change', READY_SCREEN_RE);
  assert.doesNotMatch('Connecting...', READY_SCREEN_RE);
});

test('login detection requires explicit login-gate copy', () => {
  assert.equal(detectLoginRequired('Press ENTER to login...'), true);
  assert.equal(detectLoginRequired('Not authenticated'), true);
  assert.equal(detectLoginRequired('Waiting for login...'), true);
  assert.equal(detectLoginRequired('Waiting for the model to answer'), false);
});

test('rate-limit detection is explicit and ignores generic slowness', () => {
  assert.ok(detectRateLimit('Error: session limit reached'));
  assert.ok(detectRateLimit('Free mode is briefly at capacity. Try again soon.'));
  assert.ok(detectRateLimit('free_mode_rate_limited'));
  assert.equal(detectRateLimit('This is taking a while, still thinking'), undefined);
  assert.equal(detectRateLimit('Freebuff is slow today'), undefined);
});

test('spend-limit and refusal detection are narrow', () => {
  assert.ok(detectSpendLimit('FREEBUFF_TURN_SPEND_LIMIT_ERROR_CODE'));
  assert.equal(detectSpendLimit('normal output'), undefined);
  assert.ok(detectRefusal('third_party_client_warning'));
  assert.ok(detectRefusal('prompt_policy'));
  assert.equal(detectRefusal('This function returns a refusal object'), undefined);
});

test('confirmation boxes are classified, including unknown Enter hints', () => {
  assert.deepEqual(detectConfirmation('work\nEnter: confirm and send\nEsc: back to draft'), {
    kind: 'admission',
    text: 'Enter: confirm and send',
  });
  assert.equal(detectConfirmation('Enter: retry')?.kind, 'retry');
  assert.equal(detectConfirmation('Enter: take over')?.kind, 'takeover');
  assert.equal(detectConfirmation('Enter: something new')?.kind, 'unknown');
  assert.equal(detectConfirmation('for history\n/model to change'), undefined);
});
