import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';

import { Bridge, type BridgeOptions } from './bridge.js';
import { asBridgeError, type BridgeError } from './errors.js';
import { debugLog, errorLog } from './log.js';
import { redactString, redactValue } from './redact.js';
import type { ConfirmationRequest, TurnResult } from './types.js';
import { VERSION } from './version.js';

interface ActivePrompt {
  turnId: string;
}

interface AcpSessionState {
  sessionId: string;
  cwd: string;
  active?: ActivePrompt;
}

export interface RunAcpOptions {
  bridgeOptions?: BridgeOptions;
  input?: Readable;
  output?: Writable;
}

export interface AcpServerHandle {
  bridge: Bridge;
  /** Resolves after the ACP connection closes and bridge resources are released. */
  closed: Promise<void>;
  close: () => Promise<void>;
}

function requestErrorFromBridge(error: BridgeError): acp.RequestError {
  const safeMessage = redactString(`${error.message}${error.hint ? ` Hint: ${error.hint}` : ''}`);
  if (error.code === 'invalid_input') return acp.RequestError.invalidParams({ code: error.code }, safeMessage);
  if (error.code === 'signed_out') {
    return acp.RequestError.authRequired(
      { code: error.code, ...(error.hint ? { hint: redactString(error.hint) } : {}) },
      safeMessage,
    );
  }
  return acp.RequestError.internalError(
    { code: error.code, recoverable: error.recoverable, ...(error.details ? { details: redactValue(error.details) } : {}) },
    safeMessage,
  );
}

/** Extract supported prompt blocks: text + resource_link baseline, reject the rest. */
function promptTextFromBlocks(blocks: acp.ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      parts.push(block.text);
    } else if (block.type === 'resource_link') {
      const label = block.name || 'resource';
      parts.push(`[resource: ${label} (${block.uri})]`);
    } else {
      throw acp.RequestError.invalidParams(
        { type: (block as { type?: string }).type ?? 'unknown' },
        `Unsupported prompt content block "${(block as { type?: string }).type ?? 'unknown'}". freebuff-bridge v0.1 accepts text and resource_link only.`,
      );
    }
  }
  return parts.join('\n\n');
}

const ALLOW_OPTION = 'allow-once';
const REJECT_OPTION = 'reject-once';

/**
 * Start an ACP v1 agent over newline-delimited JSON-RPC streams. Stable v1
 * only: no loadSession, no modes/configOptions, no images/audio/embedded
 * context, and no host MCP server forwarding. T3 Code's v2-preview probe gets
 * protocolVersion 1 and falls back to v1.
 */
export function startAcpServer(options: RunAcpOptions = {}): AcpServerHandle {
  const bridge = new Bridge({ ...(options.bridgeOptions ?? {}), autoPrune: false });
  const sessions = new Map<string, AcpSessionState>();

  const app = acp
    .agent({ name: 'freebuff-bridge' })
    .onRequest(acp.methods.agent.initialize, async (): Promise<acp.InitializeResponse> => {
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          mcpCapabilities: { http: false, sse: false },
        },
        agentInfo: { name: 'freebuff-bridge', title: 'Freebuff Bridge', version: VERSION },
        authMethods: [],
      };
    })
    .onRequest(acp.methods.agent.session.new, async (ctx): Promise<acp.NewSessionResponse> => {
      const { cwd, mcpServers } = ctx.params;
      if (!path.isAbsolute(cwd)) {
        throw acp.RequestError.invalidParams({ cwd }, `cwd must be an absolute path: ${cwd}`);
      }
      if (Array.isArray(mcpServers) && mcpServers.length > 0) {
        // Host-provided MCP servers are accepted for protocol compatibility but
        // not forwarded to Freebuff in v0.1 (Freebuff loads its own mcp.json).
        debugLog(`acp session/new: ignoring ${mcpServers.length} host MCP server(s)`);
      }
      try {
        const info = await bridge.createSession({ cwd });
        sessions.set(info.sessionId, { sessionId: info.sessionId, cwd: info.cwd });
        return { sessionId: info.sessionId };
      } catch (error) {
        throw requestErrorFromBridge(asBridgeError(error));
      }
    })
    .onRequest(acp.methods.agent.session.prompt, async (ctx): Promise<acp.PromptResponse> => {
      const { sessionId } = ctx.params;
      const state = sessions.get(sessionId);
      if (!state) throw acp.RequestError.sessionNotFound(sessionId);
      if (state.active) {
        throw acp.RequestError.internalError(
          { code: 'turn_in_progress' },
          'A prompt is already running for this session. Wait for it to finish or send session/cancel.',
        );
      }

      let text: string;
      try {
        text = promptTextFromBlocks(ctx.params.prompt);
      } catch (error) {
        if (error instanceof acp.RequestError) throw error;
        throw acp.RequestError.invalidParams(undefined, error instanceof Error ? error.message : 'Invalid prompt');
      }
      if (text.trim().length === 0) throw acp.RequestError.invalidParams({ prompt: ctx.params.prompt }, 'Prompt must include non-empty text.');

      let notifyChain: Promise<void> = Promise.resolve();
      let streamedChars = 0;
      const queueUpdate = (update: acp.SessionUpdate): void => {
        notifyChain = notifyChain
          .then(() => ctx.client.notify(acp.methods.client.session.update, { sessionId, update }))
          .catch(() => undefined);
      };

      const askPermission = async (request: ConfirmationRequest): Promise<boolean> => {
        try {
          const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
            sessionId,
            toolCall: {
              toolCallId: `freebuff-confirm-${randomUUID()}`,
              title: request.kind === 'admission' ? 'Confirm Freebuff session admission' : 'Retry Freebuff session admission',
              kind: 'execute',
              status: 'pending',
              rawInput: { kind: request.kind, text: request.text },
            },
            options: [
              { optionId: ALLOW_OPTION, name: `Confirm once — ${request.text}`, kind: 'allow_once' },
              { optionId: REJECT_OPTION, name: 'Decline and keep the prompt as a draft', kind: 'reject_once' },
            ],
          });
          return response.outcome.outcome === 'selected' && response.outcome.optionId === ALLOW_OPTION;
        } catch {
          // No permission UI / request failed / cancelled → fail closed (no Enter).
          return false;
        }
      };

      let started: Awaited<ReturnType<Bridge['startTurn']>>;
      try {
        started = await bridge.startTurn({
          sessionId,
          prompt: text,
          onConfirmation: askPermission,
          onEvent: (event) => {
            if (event.type === 'assistant_delta' && event.message) {
              streamedChars += event.message.length;
              queueUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.message } });
            }
          },
        });
      } catch (error) {
        throw requestErrorFromBridge(asBridgeError(error));
      }

      state.active = { turnId: started.turnId };
      const onAbort = (): void => {
        try {
          bridge.cancelTurn(started.turnId);
        } catch {
          // already settled
        }
      };
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });

      let result: TurnResult;
      try {
        result = await bridge.waitForTurn(started.turnId);
      } finally {
        ctx.signal.removeEventListener('abort', onAbort);
        if (state.active?.turnId === started.turnId) state.active = undefined;
        await notifyChain;
      }

      if (result.status === 'completed') return { stopReason: 'end_turn' };
      if (result.status === 'cancelled') return { stopReason: 'cancelled' };
      if (result.status === 'failed' && result.code === 'refusal') {
        if (streamedChars === 0) {
          queueUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: result.message ?? 'Freebuff refused this request.' },
          });
          await notifyChain;
        }
        return { stopReason: 'refusal' };
      }

      throw acp.RequestError.internalError(
        {
          code: result.code ?? 'turn_failed',
          status: result.status,
          ...(result.message ? { message: redactString(result.message) } : {}),
          ...(result.confirmation ? { confirmation: result.confirmation } : {}),
        },
        `Freebuff ${result.status}${result.code ? ` (${result.code})` : ''}: ${redactString(result.message ?? 'The turn did not complete.')}`,
      );
    })
    .onNotification(acp.methods.agent.session.cancel, async (ctx): Promise<void> => {
      const state = sessions.get(ctx.params.sessionId);
      if (!state?.active) return;
      try {
        bridge.cancelTurn(state.active.turnId);
      } catch {
        // turn already settled
      }
    })
    .onRequest(acp.methods.agent.session.close, async (ctx): Promise<acp.CloseSessionResponse> => {
      const { sessionId } = ctx.params;
      const state = sessions.get(sessionId);
      if (!state) return {};
      try {
        await bridge.closeSession(sessionId);
      } catch (error) {
        const bridgeError = asBridgeError(error);
        if (bridgeError.code !== 'session_not_found' && bridgeError.code !== 'session_closed') {
          throw requestErrorFromBridge(bridgeError);
        }
      } finally {
        sessions.delete(sessionId);
      }
      return {};
    });

  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stream = acp.ndJsonStream(
    Writable.toWeb(output) as WritableStream<Uint8Array>,
    Readable.toWeb(input) as ReadableStream<Uint8Array>,
  );
  const connection = app.connect(stream);

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (!closePromise) {
      closePromise = (async () => {
        try {
          connection.close();
        } catch {
          // already closed
        }
        sessions.clear();
        await bridge.shutdown().catch(() => undefined);
      })();
    }
    return closePromise;
  };

  // When the client closes stdin (EOF), the SDK closes the connection; release
  // every Freebuff PTY child so the process can exit cleanly.
  const closed = connection.closed
    .catch(() => undefined)
    .then(() => close());

  return { bridge, closed, close };
}

/** CLI entry for `freebuff-bridge acp`. */
export async function runAcpCommand(bridgeOptions: BridgeOptions = {}): Promise<void> {
  const handle = startAcpServer({ bridgeOptions });
  const onSignal = (): void => {
    void handle.close();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    await handle.closed;
  } catch (error) {
    errorLog(`acp: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await handle.close();
  }
}
