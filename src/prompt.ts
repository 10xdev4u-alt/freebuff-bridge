import { BridgeError } from './errors.js';

export const MAX_PROMPT_CHARS = 100_000;

/**
 * Validate and clean a prompt before it is pasted into the Freebuff composer.
 *
 * - Normalizes CRLF/CR to LF.
 * - Removes NUL, other C0 controls, ESC, DEL, and C1 controls (so user text
 *   cannot smuggle terminal keystrokes such as Ctrl-C or bracketed-paste ends).
 * - Rejects empty prompts, oversized prompts, and slash commands.
 */
export function normalizePrompt(input: string): string {
  if (typeof input !== 'string') {
    throw new BridgeError('invalid_input', 'Prompt must be a string.');
  }
  const normalized = input
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .trim();
  if (normalized.length === 0) {
    throw new BridgeError('invalid_input', 'Prompt must not be empty.');
  }
  if (normalized.length > MAX_PROMPT_CHARS) {
    throw new BridgeError('invalid_input', `Prompt is too long (${normalized.length} characters; maximum is ${MAX_PROMPT_CHARS}).`);
  }
  if (normalized.startsWith('/')) {
    throw new BridgeError('invalid_input', 'Prompts beginning with "/" are Freebuff CLI commands and are not accepted as tasks in v0.1.', {
      hint: 'Describe the task in plain language. Slash-command automation is intentionally out of scope.',
    });
  }
  return normalized;
}

/**
 * Format text for a PTY paste. ConPTY on Windows can turn embedded LFs into
 * Enter key presses, so Windows prompts collapse to a single line. POSIX PTYs
 * keep the newlines when pasted inside bracketed-paste markers.
 */
export function formatPastePayload(normalized: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? normalized.replace(/\n+/g, ' ') : normalized;
}
