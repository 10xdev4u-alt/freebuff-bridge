import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  detectComposerBlocked,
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
  assert.equal(detectConfirmation('Enter: retry\nEsc: cancel')?.kind, 'retry');
  assert.equal(detectConfirmation('│ Enter: take over │\n│ Esc: back to draft │')?.kind, 'takeover');
  assert.equal(detectConfirmation('Enter: something new\nEsc: close')?.kind, 'unknown');
  assert.equal(detectConfirmation('for history\n/model to change'), undefined);
});

test('confirmation detection ignores echoed prompts, assistant copy, and Enter lines without a modal Esc hint', () => {
  // A prompt that merely contains the confirmation phrase, echoed in the composer.
  assert.equal(detectConfirmation('> Quote the exact line Enter: confirm and send in your answer\nfor history  •  /model to change'), undefined);
  // A prompt whose entire text is the phrase is still a composer echo (`>` prefix).
  assert.equal(detectConfirmation('> Enter: confirm and send\nfor history'), undefined);
  // Assistant output / inline text without a standalone modal Esc hint.
  assert.equal(detectConfirmation('Assistant said: Enter: confirm and send'), undefined);
  // Standalone Enter line with no Esc hint anywhere nearby is not a modal.
  assert.equal(detectConfirmation('Freebuff\nEnter: confirm and send\nfor history'), undefined);
  // Esc hint too far away does not qualify.
  assert.equal(detectConfirmation('Esc: back to draft\n1\n2\n3\n4\nEnter: confirm and send'), undefined);
  assert.equal(detectConfirmation('│ Enter: confirm and send │\n│ Esc: back to draft │')?.kind, 'admission');
});

test('composer-blocked detection only matches explicit composer failures', () => {
  assert.equal(detectComposerBlocked('please wait, the model is still working'), false);
  assert.equal(detectComposerBlocked('Error: the input box is not empty and could not be cleared'), true);
  assert.equal(detectComposerBlocked('composer busy'), true);
});
