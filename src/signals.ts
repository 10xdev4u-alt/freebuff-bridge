import type { ConfirmationRequest } from './types.js';

/**
 * Screen and chat-text signals for the official Freebuff TUI. Keep these
 * conservative: a false "ready" types into whatever is on screen, and a false
 * "rate limited" hides a working turn. Every pattern here is documented from
 * upstream source or the e2e harness; see docs/research/upstream-protocol.md.
 */

export const READY_SCREEN_RE = /(?:for history|\/model to change|Enter a coding task)/i;
export const LOGIN_REQUIRED_RE = /(?:Press ENTER to login|Not authenticated|Waiting for login)/i;
export const CONNECTING_RE = /\bConnecting\b/i;
export const ALREADY_RUNNING_RE = /Freebuff is already running/i;

const RATE_LIMIT_RES = [
  /(?:^|\n)\s*(?:error:\s*)?session limit reached\b/i,
  /(?:^|\n)\s*rate[- ]limited(?:[.!:]|$)/i,
  /free mode is briefly at capacity/i,
  /too many freebuff sessions on this network/i,
  /\b(?:freebuff|free mode|free tier)\b.{0,100}\b(?:rate[- ]limited|quota exhausted|limit reached)\b/i,
  /free_mode_rate_limited/i,
];

const SPEND_LIMIT_RES = [
  /FREEBUFF_TURN_SPEND_LIMIT_ERROR_CODE/,
  /\bturn spend limit\b/i,
  /\bspending limit reached\b/i,
];

const REFUSAL_RES = [
  /third_party_client_warning/,
  /prompt_policy/,
  /request was refused/i,
  /\brefused:\s/i,
  /I can(?:not|'t) help with that/i,
];

/** True only for explicit login-gate copy, never for a transient "Waiting..." line. */
export function detectLoginRequired(text: string): boolean {
  return LOGIN_REQUIRED_RE.test(text);
}

export function detectRateLimit(text: string): string | undefined {
  const tail = text.slice(-8_000);
  if (!RATE_LIMIT_RES.some((pattern) => pattern.test(tail))) return undefined;
  return 'Freebuff reports that the free session is rate-limited, at capacity, or out of session time. Wait for the quota window to reset, then retry.';
}

export function detectSpendLimit(text: string): string | undefined {
  const tail = text.slice(-8_000);
  if (!SPEND_LIMIT_RES.some((pattern) => pattern.test(tail))) return undefined;
  return 'Freebuff reports that the turn spend limit was reached. Review the account limits in Freebuff, then retry.';
}

export function detectRefusal(text: string): string | undefined {
  const tail = text.slice(-8_000);
  if (!REFUSAL_RES.some((pattern) => pattern.test(tail))) return undefined;
  return 'Freebuff explicitly refused this request. Review the prompt or account notice, then try again.';
}

const CONFIRMATION_PATTERNS: Array<{ kind: ConfirmationRequest['kind']; re: RegExp }> = [
  { kind: 'admission', re: /\bEnter:\s*confirm and send\b/i },
  { kind: 'retry', re: /\bEnter:\s*retry\b/i },
  { kind: 'takeover', re: /\bEnter:\s*take[\s-]?over\b/i },
];

/**
 * Look for an interactive confirmation box in the current screen. A generic
 * `Enter: ...` hint we do not recognize is returned as `unknown` so callers
 * fail closed instead of pressing Enter blindly.
 */
export function detectConfirmation(screenText: string): ConfirmationRequest | undefined {
  const lines = screenText.split('\n');
  // Only inspect the lower part of the pane where modal hints are rendered.
  const tail = lines.slice(Math.max(0, lines.length - 18));
  for (const { kind, re } of CONFIRMATION_PATTERNS) {
    const line = tail.find((candidate) => re.test(candidate));
    if (line) return { kind, text: line.trim() };
  }
  const generic = tail.find((line) => /\bEnter:\s+\S/i.test(line));
  if (generic) return { kind: 'unknown', text: generic.trim() };
  return undefined;
}

export function detectComposerBlocked(text: string): boolean {
  return /(?:input box is not empty|could not be cleared|composer (?:is )?busy|please wait|still working)/i.test(text.slice(-8_000));
}
