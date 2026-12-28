import { redactString } from './redact.js';

/**
 * Diagnostics always go to stderr. stdout belongs to JSON-RPC in both MCP and
 * ACP modes; a single stray stdout write corrupts the protocol stream.
 */
export function stderrLine(prefix: string, message: string): void {
  process.stderr.write(`[${prefix}] ${redactString(message)}\n`);
}

export function debugLog(message: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.FREEBUFF_BRIDGE_DEBUG === '1') stderrLine('freebuff-bridge:debug', message);
}

export function errorLog(message: string): void {
  stderrLine('freebuff-bridge:error', message);
}
