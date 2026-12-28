/**
 * Redaction helpers for logs, terminal tails, error details, and diagnostic
 * metadata leaving the bridge. We never read credential files, but a TUI error
 * or an environment value can still contain an email, bearer token, or
 * Authorization header.
 *
 * Deliberate exemption: the model's task output (assistant deltas, final reply)
 * and Freebuff's confirmation-box copy are returned verbatim to the caller —
 * they are the requested work product, not logs. Never log them, and redact
 * anything derived from them before putting it in diagnostics. Redaction is
 * defense in depth, not a guarantee.
 */

const REDACTED = '[redacted]';

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const AUTHORIZATION_RE = /\b(authorization\s*[:=]\s*)(?:(bearer|basic|token)\s+)?([^\s"',;]+)/gi;
const SECRET_KV_RE = /\b(password|passwd|secret|token|api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|fingerprint(?:id|hash)?|cookie|set-cookie)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const BEARER_RE = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const KNOWN_TOKEN_RES = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bcb_[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];
const URL_CREDENTIALS_RE = /(\bhttps?:\/\/)([^\s/:@]+):([^\s/@]+)@/gi;

export function redactString(input: string): string {
  let output = input;
  output = output.replace(URL_CREDENTIALS_RE, `$1${REDACTED}@`);
  output = output.replace(EMAIL_RE, '[redacted-email]');
  output = output.replace(AUTHORIZATION_RE, (_match, prefix: string, scheme: string | undefined) => `${prefix}${scheme ? `${scheme} ` : ''}${REDACTED}`);
  output = output.replace(SECRET_KV_RE, (_match, key: string, separator: string) => `${key}${separator}${REDACTED}`);
  output = output.replace(BEARER_RE, `$1${REDACTED}`);
  for (const pattern of KNOWN_TOKEN_RES) output = output.replace(pattern, REDACTED);
  return output;
}

/**
 * Bounded deep redaction for structured values. Cycles are replaced, depth and
 * item counts are capped, and long strings are truncated so a pathological
 * terminal buffer cannot blow up a client response.
 */
export function redactValue<T>(value: T, options: { maxDepth?: number; maxString?: number; maxItems?: number } = {}): T {
  const maxDepth = options.maxDepth ?? 6;
  const maxString = options.maxString ?? 20_000;
  const maxItems = options.maxItems ?? 200;
  const seen = new WeakSet<object>();

  const walk = (current: unknown, depth: number): unknown => {
    if (typeof current === 'string') {
      const clipped = current.length > maxString ? `${current.slice(0, maxString)}…[truncated]` : current;
      return redactString(clipped);
    }
    if (current === null || typeof current !== 'object') return current;
    if (current instanceof Date) return current.toISOString();
    if (current instanceof Error) return { name: current.name, message: redactString(current.message) };
    if (seen.has(current)) return '[circular]';
    if (depth >= maxDepth) return '[depth-limit]';
    seen.add(current);
    if (Array.isArray(current)) {
      return current.slice(0, maxItems).map((item) => walk(item, depth + 1));
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(current as Record<string, unknown>).slice(0, maxItems)) {
      const lower = key.toLowerCase();
      if (/password|passwd|secret|token|api[_-]?key|authorization|cookie|fingerprint/.test(lower)) {
        result[key] = REDACTED;
      } else {
        result[key] = walk(item, depth + 1);
      }
    }
    return result;
  };

  return walk(value, 0) as T;
}

/** Keep the last `maxLines` non-empty lines of a terminal tail, redacted. */
export function redactedTail(text: string, maxLines = 40): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/g, ''))
    .filter((line) => line.trim().length > 0);
  return redactString(lines.slice(-maxLines).join('\n'));
}
