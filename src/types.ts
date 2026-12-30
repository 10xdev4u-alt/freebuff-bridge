/**
 * Shared vocabulary for the bridge. Frontends (MCP, ACP, CLI) depend on these
 * types; none of them know how Freebuff itself is driven.
 */

export const BRIDGE_ERROR_CODES = [
  'freebuff_not_installed',
  'spawn_failed',
  'signed_out',
  'rate_limited',
  'spend_limit',
  'refusal',
  'needs_user_confirmation',
  'session_takeover_required',
  'composer_not_empty',
  'unknown_confirmation',
  'composer_busy',
  'timeout',
  'cancelled',
  'crash',
  'turn_in_progress',
  'turn_not_found',
  'session_not_found',
  'session_closed',
  'not_ready',
  'invalid_input',
  'unconfirmed_completion',
  'turn_failed',
  'session_limit',
  'appimage_failed',
  'internal',
] as const;

export type BridgeErrorCode = (typeof BRIDGE_ERROR_CODES)[number];

export type ConfirmationKind = 'admission' | 'retry' | 'takeover' | 'unknown';

export interface ConfirmationRequest {
  kind: ConfirmationKind;
  /** The exact `Enter: ...` line Freebuff displayed, already ANSI-stripped. */
  text: string;
}

export type TurnStatus = 'completed' | 'failed' | 'cancelled' | 'timeout';

export type BridgeEventType =
  | 'state'
  | 'turn_started'
  | 'assistant_delta'
  | 'assistant_message'
  | 'confirmation_required'
  | 'notice'
  | 'error'
  | 'turn_completed';

export interface BridgeEvent {
  sequence: number;
  type: BridgeEventType;
  timestamp: string;
  sessionId?: string;
  turnId?: string;
  message?: string;
  code?: BridgeErrorCode;
  data?: Record<string, unknown>;
}

export interface TurnResult {
  turnId: string;
  sessionId: string;
  status: TurnStatus;
  reply: string;
  startedAt: string;
  finishedAt: string;
  conversationId?: string;
  code?: BridgeErrorCode;
  message?: string;
  confirmation?: ConfirmationRequest;
  events: BridgeEvent[];
}

export type SessionStatus = 'starting' | 'ready' | 'working' | 'exited';
