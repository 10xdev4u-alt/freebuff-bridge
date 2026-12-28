import type { BridgeErrorCode } from './types.js';

export interface BridgeErrorOptions {
  recoverable?: boolean;
  hint?: string;
  details?: Record<string, unknown>;
  cause?: unknown;
}

/**
 * A classified, user-presentable bridge failure. Messages reaching MCP/ACP
 * clients must already be safe to show (no stack traces, no raw secrets).
 */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly recoverable: boolean;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: BridgeErrorCode, message: string, options: BridgeErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'BridgeError';
    this.code = code;
    this.recoverable = options.recoverable ?? false;
    if (options.hint !== undefined) this.hint = options.hint;
    if (options.details !== undefined) this.details = options.details;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      recoverable: this.recoverable,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function asBridgeError(error: unknown, fallbackCode: BridgeErrorCode = 'internal'): BridgeError {
  if (error instanceof BridgeError) return error;
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown bridge failure';
  return new BridgeError(fallbackCode, detail || 'Unknown bridge failure', { cause: error });
}

/** Short single-line description that is safe for logs and client errors. */
export function describeBridgeError(error: BridgeError): string {
  const hint = error.hint ? ` Hint: ${error.hint}` : '';
  return `${error.code}: ${error.message}${hint}`;
}
