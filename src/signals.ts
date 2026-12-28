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

// A real confirmation box renders the hint as its own line (optionally inside
// a box-drawing border) next to an Esc hint. Echoed prompts and assistant text
// are prefixed with `>` or other copy, so they must never match.
const MODAL_ENTER_LINE_RE = /^[\s│║┃|]*Enter:\s*(.+?)[\s│║┃|]*$/i;
const MODAL_ESC_LINE_RE = /^[\s│║┃|]*Esc:\s*(?:back to draft|cancel|dismiss|close)\b/i;

function modalKind(text: string): ConfirmationRequest['kind'] {
  for (const { kind, re } of CONFIRMATION_PATTERNS) if (re.test(text)) return kind;
  return 'unknown';
}

/**
 * Look for a real confirmation *modal* in the current screen. A bare line
 * containing `Enter: ...` is not enough: the user's prompt or the assistant's
 * answer could quote that phrase. We require a standalone `Enter: ...` line
 * (not a `>` composer echo or inline sentence) with an `Esc:` hint within a
 * few lines, which is the shape of Freebuff's confirmation box.
 */
export function detectConfirmation(screenText: string): ConfirmationRequest | undefined {
  const lines = screenText.split('\n');
  const start = Math.max(0, lines.length - 22);
  const isEscHint = (index: number): boolean => {
    for (let offset = -3; offset <= 3; offset += 1) {
      const candidate = lines[index + offset];
      if (candidate && MODAL_ESC_LINE_RE.test(candidate)) return true;
    }
    return false;
  };
  for (let index = lines.length - 1; index >= start; index -= 1) {
    const line = lines[index]!;
    const match = MODAL_ENTER_LINE_RE.exec(line);
    if (!match) continue;
    if (!isEscHint(index)) continue;
    const text = `Enter: ${match[1]!.trim()}`;
    return { kind: modalKind(text), text };
  }
  return undefined;
}

export function detectComposerBlocked(text: string): boolean {
  // Only explicit composer failures; conversational phrases like "please wait"
  // or "still working" are normal assistant output and must not abort a turn.
  return /(?:input box is not empty|could not be cleared|composer (?:is )?busy)/i.test(text.slice(-8_000));
}
