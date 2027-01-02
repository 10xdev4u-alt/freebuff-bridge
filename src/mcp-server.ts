import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

import { Bridge, type BridgeOptions } from './bridge.js';
import { asBridgeError, type BridgeError } from './errors.js';
import { debugLog, errorLog } from './log.js';
import { redactString, redactValue } from './redact.js';
import { VERSION } from './version.js';
import { BRIDGE_ERROR_CODES, type BridgeEvent, type TurnResult } from './types.js';

interface ToolPayload {
  [key: string]: unknown;
}

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: ToolPayload;
  isError?: boolean;
}

function errorResult(error: BridgeError): ToolResult {
  return {
    content: [
      {
        type: 'text',
        text: `Freebuff bridge error (${error.code}): ${redactString(error.message)}${error.hint ? `\nHint: ${redactString(error.hint)}` : ''}`,
      },
    ],
    structuredContent: { ok: false, error: redactValue(error.toJSON()) },
    isError: true,
  };
}

function failureText(result: TurnResult): string {
  let text = `Freebuff ${result.status}${result.code ? ` (${result.code})` : ''}: ${result.message ?? 'No details were reported.'}`;
  if (result.confirmation) {
    text += `\nConfirmation prompt: ${result.confirmation.text}`;
  }
  if (result.reply) {
    text += `\n\nPartial reply:\n${result.reply}`;
  }
  return text;
}

function resultPayload(result: TurnResult, extras: ToolPayload = {}): ToolPayload {
  return {
    ok: result.status === 'completed',
    turnId: result.turnId,
    sessionId: result.sessionId,
    status: result.status,
    reply: result.reply,
    ...(result.code ? { code: result.code } : {}),
    ...(result.message ? { message: result.message } : {}),
    ...(result.confirmation ? { confirmation: result.confirmation } : {}),
    ...(result.conversationId ? { conversationId: result.conversationId } : {}),
    ...extras,
  };
}

const TOOL_ANNOTATIONS = {
  status: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  run: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  poll: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  cancel: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
} as const;

const EVENT_TYPES = [
  'state',
  'turn_started',
  'assistant_delta',
  'assistant_message',
  'confirmation_required',
  'notice',
  'error',
  'turn_completed',
] as const;
const TURN_RESULT_STATUSES = ['completed', 'failed', 'cancelled', 'timeout'] as const;
const TURN_SNAPSHOT_STATUSES = ['running', 'completed', 'failed', 'cancelled', 'timeout'] as const;

const confirmationOutputSchema = z.object({
  kind: z.enum(['admission', 'retry', 'takeover', 'unknown']),
  text: z.string(),
});

const eventOutputSchema = z.object({
  sequence: z.number().int().min(0),
  type: z.enum(EVENT_TYPES),
  timestamp: z.string(),
  sessionId: z.string().optional(),
  turnId: z.string().optional(),
  message: z.string().optional(),
  code: z.enum(BRIDGE_ERROR_CODES).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

const statusOutputSchema = z.object({
  ok: z.literal(true),
  bridge: z.object({ name: z.string(), version: z.string() }),
  platform: z.string(),
  workspace: z.string(),
  binary: z.object({
    found: z.boolean(),
    path: z.string().optional(),
    source: z.enum(['env', 'native', 'path']).optional(),
    error: z.string().optional(),
  }),
  configDir: z.string().optional(),
  sessions: z.object({ total: z.number().int().min(0), activeTurns: z.number().int().min(0) }),
  capabilities: z.object({
    mcp: z.literal(true),
    acp: z.literal(true),
    modelSelection: z.literal(false),
    hostMcpServers: z.literal(false),
  }),
});

const runOutputSchema = z.object({
  ok: z.boolean(),
  turnId: z.string(),
  sessionId: z.string(),
  status: z.enum(TURN_RESULT_STATUSES),
  reply: z.string(),
  code: z.enum(BRIDGE_ERROR_CODES).optional(),
  message: z.string().optional(),
  confirmation: confirmationOutputSchema.optional(),
  conversationId: z.string().optional(),
  cwd: z.string(),
  ephemeral: z.boolean(),
});

const startOutputSchema = z.object({
  ok: z.literal(true),
  turnId: z.string(),
  sessionId: z.string(),
  cwd: z.string(),
  status: z.literal('running'),
});

const turnOutputSchema = z.object({
  ok: z.literal(true),
  turnId: z.string(),
  sessionId: z.string(),
  cwd: z.string(),
  status: z.enum(TURN_SNAPSHOT_STATUSES),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  reply: z.string().optional(),
  code: z.enum(BRIDGE_ERROR_CODES).optional(),
  message: z.string().optional(),
  confirmation: confirmationOutputSchema.optional(),
  events: z.array(eventOutputSchema),
  nextSequence: z.number().int().min(0),
});

const cancelOutputSchema = z.object({
  ok: z.literal(true),
  cancelled: z.boolean(),
  turnId: z.string().optional(),
  sessionId: z.string().optional(),
  status: z.enum(TURN_SNAPSHOT_STATUSES).optional(),
  closed: z.boolean(),
});

const sessionOutputSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  status: z.string(),
  pid: z.number().int().min(0).optional(),
  createdAt: z.string(),
  lastUsedAt: z.string(),
  activeTurnId: z.string().optional(),
});

const sessionsOutputSchema = z.object({
  ok: z.literal(true),
  sessions: z.array(sessionOutputSchema),
});

/**
 * Build the MCP server instance. Kept separate from stdio wiring so tests can
 * connect it over any transport.
 */
export function createMcpServer(bridge: Bridge): McpServer {
  const server = new McpServer(
    { name: 'freebuff-bridge', version: VERSION },
    {
      logger: {
        debug: (...args: unknown[]) => debugLog(args.map(String).join(' ')),
        warn: (...args: unknown[]) => debugLog(`sdk warn: ${args.map(String).join(' ')}`),
      },
    },
  );

  server.registerTool(
    'freebuff_status',
    {
      title: 'Freebuff bridge status',
      description:
        'Report the bridge version, resolved official Freebuff CLI (presence and path), config directory, default workspace, session counts, and honest capabilities. Never prints credentials or environment values.',
      inputSchema: z.object({}),
      outputSchema: statusOutputSchema,
      annotations: { title: 'Freebuff bridge status', ...TOOL_ANNOTATIONS.status },
    },
    async () => {
      const status = bridge.status();
      const lines = [
        `freebuff-bridge ${status.bridge.version}`,
        `workspace: ${status.workspace}`,
        `freebuff CLI: ${status.binary.found ? `${status.binary.path} (${status.binary.source})` : (status.binary.error ?? 'not found')}`,
        `config dir: ${status.configDir ?? 'unavailable'}`,
        `sessions: ${status.sessions.total} (${status.sessions.activeTurns} active turn(s))`,
        'model selection: not supported (uses Freebuff saved/default model)',
      ];
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: { ok: true, ...status },
      };
    },
  );

  server.registerTool(
    'freebuff_run',
    {
      title: 'Run a Freebuff task',
      description:
        'Run one prompt through the official Freebuff CLI in a workspace and wait for the reply. Without sessionId a fresh PTY session is created and closed afterwards; pass sessionId to reuse an existing session. This may edit files and run commands in the workspace. By default Freebuff admission/retry confirmations are denied; set confirmAdmission=true only when the user explicitly approved spending/starting a live session. The saved/default Freebuff model is used.',
      inputSchema: z.object({
        prompt: z.string().min(1).describe('Task for Freebuff. Must not begin with "/" (CLI commands are not accepted).'),
        cwd: z.string().min(1).optional().describe('Existing workspace directory; defaults to FREEBUFF_BRIDGE_WORKSPACE or the bridge cwd. Ignored when sessionId is given.'),
        sessionId: z.string().min(1).optional().describe('Reuse a bridge session returned by an earlier call.'),
        timeoutSeconds: z.number().int().min(1).max(3600).optional().describe('Turn timeout in seconds (default 300, maximum 3600).'),
        confirmAdmission: z.boolean().optional().describe('Explicitly allow pressing Enter once on Freebuff admission/retry confirmation boxes. Never confirms takeover or unknown prompts.'),
      }),
      outputSchema: runOutputSchema,
      annotations: { title: 'Run a Freebuff task', ...TOOL_ANNOTATIONS.run },
    },
    async (args, ctx) => {
      let sessionId = args.sessionId;
      let ephemeral = false;
      let createdHere = false;
      const timeoutMs = args.timeoutSeconds !== undefined ? args.timeoutSeconds * 1000 : undefined;
      const progressToken = ctx.mcpReq._meta?.progressToken;
      let progressCount = 0;
      const notifyProgress = async (event: BridgeEvent): Promise<void> => {
        if (progressToken === undefined) return;
        if (event.type !== 'assistant_delta' && event.type !== 'confirmation_required' && event.type !== 'turn_started') return;
        progressCount += 1;
        const message =
          event.type === 'assistant_delta'
            ? `Freebuff: ${(event.message ?? '').slice(-160)}`
            : event.type === 'confirmation_required'
              ? `Freebuff confirmation: ${event.message ?? ''}`
              : 'Freebuff started working.';
        try {
          await ctx.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken, progress: progressCount, message },
          });
        } catch {
          // Progress is best-effort; never fail the turn over it.
        }
      };

      try {
        if (!sessionId) {
          const info = await bridge.createSession({ ...(args.cwd ? { cwd: args.cwd } : {}) });
          sessionId = info.sessionId;
          ephemeral = true;
          createdHere = true;
        }
        const started = await bridge.startTurn({
          sessionId,
          prompt: args.prompt,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(args.confirmAdmission !== undefined ? { confirmAdmission: args.confirmAdmission } : {}),
          onEvent: (event) => {
            void notifyProgress(event);
          },
        });
        const onAbort = (): void => {
          try {
            bridge.cancelTurn(started.turnId);
          } catch {
            // turn already settled
          }
        };
        if (ctx.mcpReq.signal.aborted) onAbort();
        else ctx.mcpReq.signal.addEventListener('abort', onAbort, { once: true });
        let result: TurnResult;
        try {
          result = await bridge.waitForTurn(started.turnId);
        } finally {
          ctx.mcpReq.signal.removeEventListener('abort', onAbort);
        }
        if (ephemeral) await bridge.closeSession(started.sessionId).catch(() => undefined);
        const payload = resultPayload(result, { cwd: started.cwd, ephemeral });
        return {
          content: [{ type: 'text', text: result.status === 'completed' ? result.reply || '(Freebuff returned an empty reply)' : failureText(result) }],
          structuredContent: payload,
          isError: result.status !== 'completed',
        };
      } catch (error) {
        const bridgeError = asBridgeError(error);
        if (ephemeral && createdHere && sessionId) await bridge.closeSession(sessionId).catch(() => undefined);
        return errorResult(bridgeError);
      }
    },
  );

  server.registerTool(
    'freebuff_start',
    {
      title: 'Start a Freebuff task asynchronously',
      description:
        'Start a Freebuff turn and return immediately with turnId and sessionId. Poll with freebuff_turn, cancel with freebuff_cancel. May edit files and run commands. Uses the saved/default Freebuff model. Confirmations are denied unless confirmAdmission=true.',
      inputSchema: z.object({
        prompt: z.string().min(1).describe('Task for Freebuff. Must not begin with "/".'),
        cwd: z.string().min(1).optional().describe('Existing workspace directory; defaults to FREEBUFF_BRIDGE_WORKSPACE. Ignored when sessionId is given.'),
        sessionId: z.string().min(1).optional().describe('Reuse an existing bridge session.'),
        timeoutSeconds: z.number().int().min(1).max(3600).optional().describe('Turn timeout in seconds (default 300, maximum 3600).'),
        confirmAdmission: z.boolean().optional().describe('Explicitly allow pressing Enter once on admission/retry confirmation boxes.'),
      }),
      outputSchema: startOutputSchema,
      annotations: { title: 'Start a Freebuff task', ...TOOL_ANNOTATIONS.run },
    },
    async (args) => {
      let createdSessionId: string | undefined;
      try {
        let sessionId = args.sessionId;
        if (!sessionId) {
          const info = await bridge.createSession({ ...(args.cwd ? { cwd: args.cwd } : {}) });
          sessionId = info.sessionId;
          createdSessionId = sessionId;
        }
        const started = await bridge.startTurn({
          sessionId,
          prompt: args.prompt,
          ...(args.timeoutSeconds !== undefined ? { timeoutMs: args.timeoutSeconds * 1000 } : {}),
          ...(args.confirmAdmission !== undefined ? { confirmAdmission: args.confirmAdmission } : {}),
        });
        createdSessionId = undefined;
        return {
          content: [
            {
              type: 'text',
              text: `Freebuff turn started. turnId=${started.turnId} sessionId=${started.sessionId}. Poll freebuff_turn, cancel with freebuff_cancel.`,
            },
          ],
          structuredContent: {
            ok: true,
            turnId: started.turnId,
            sessionId: started.sessionId,
            cwd: started.cwd,
            status: started.status,
          },
        };
      } catch (error) {
        if (createdSessionId) await bridge.closeSession(createdSessionId).catch(() => undefined);
        return errorResult(asBridgeError(error));
      }
    },
  );

  server.registerTool(
    'freebuff_turn',
    {
      title: 'Read a Freebuff turn',
      description:
        'Read the status and events of a turn started with freebuff_start (or freebuff_run). Events are paginated with afterSequence → nextSequence. Completed turns include the final reply; failed turns include a classified code and message.',
      inputSchema: z.object({
        turnId: z.string().min(1).describe('Turn id returned by freebuff_start or freebuff_run.'),
        afterSequence: z.number().int().min(0).optional().describe('Return only events with sequence greater than this value.'),
      }),
      outputSchema: turnOutputSchema,
      annotations: { title: 'Read a Freebuff turn', ...TOOL_ANNOTATIONS.poll },
    },
    async (args) => {
      try {
        const turn = bridge.getTurn(args.turnId, args.afterSequence ?? 0);
        let text: string;
        if (turn.status === 'running') {
          text = `Freebuff turn is running (${turn.events.length} new event(s)). Poll again with afterSequence=${turn.nextSequence}.`;
        } else if (turn.status === 'completed') {
          text = turn.reply || '(Freebuff returned an empty reply)';
        } else {
          text = `Freebuff ${turn.status}${turn.code ? ` (${turn.code})` : ''}: ${turn.message ?? 'No details were reported.'}`;
          if (turn.reply) text += `\n\nPartial reply:\n${turn.reply}`;
        }
        return {
          content: [{ type: 'text', text }],
          structuredContent: { ok: true, ...turn },
        };
      } catch (error) {
        return errorResult(asBridgeError(error));
      }
    },
  );

  server.registerTool(
    'freebuff_cancel',
    {
      title: 'Cancel a Freebuff turn or session',
      description:
        'Request cancellation of an active turn by turnId, or cancel a session\'s active turn by sessionId. Set closeSession=true to also close the PTY session and release resources. Idempotent when there is no active turn.',
      inputSchema: z.object({
        turnId: z.string().min(1).optional().describe('Turn id to cancel.'),
        sessionId: z.string().min(1).optional().describe('Session id whose active turn should be cancelled.'),
        closeSession: z.boolean().optional().describe('With sessionId: also close the session after cancelling.'),
      }),
      outputSchema: cancelOutputSchema,
      annotations: { title: 'Cancel Freebuff work', ...TOOL_ANNOTATIONS.cancel },
    },
    async (args) => {
      if (!args.turnId && !args.sessionId) {
        return errorResult(asBridgeError(new Error('Pass turnId or sessionId.'), 'invalid_input'));
      }
      try {
        let cancelledTurnId: string | undefined;
        let cancelled = false;
        let turnStatus: string | undefined;
        let closed = false;
        if (args.sessionId) {
          const outcome = await bridge.cancelSession(args.sessionId, { ...(args.closeSession !== undefined ? { close: args.closeSession } : {}) });
          cancelledTurnId = outcome.cancelledTurnId;
          cancelled = outcome.cancelledTurnId !== undefined;
          closed = outcome.closed;
        }
        if (args.turnId && args.turnId !== cancelledTurnId) {
          const outcome = bridge.cancelTurn(args.turnId);
          cancelled = cancelled || outcome.cancelled;
          turnStatus = outcome.status;
          cancelledTurnId = args.turnId;
        }
        const text = cancelled
          ? `Cancellation requested${cancelledTurnId ? ` for turn ${cancelledTurnId}` : ''}${closed ? '; session closed' : ''}.`
          : closed
            ? `Session ${args.sessionId} closed; no active turn was running.`
            : 'No active turn was running; nothing to cancel.';
        return {
          content: [{ type: 'text', text }],
          structuredContent: {
            ok: true,
            cancelled,
            ...(cancelledTurnId ? { turnId: cancelledTurnId } : {}),
            ...(args.sessionId ? { sessionId: args.sessionId } : {}),
            ...(turnStatus ? { status: turnStatus } : {}),
            closed,
          },
        };
      } catch (error) {
        return errorResult(asBridgeError(error));
      }
    },
  );

  server.registerTool(
    'freebuff_sessions',
    {
      title: 'List Freebuff bridge sessions',
      description: 'List bridge-owned Freebuff PTY sessions with workspace, status, PID, timestamps, and active turn id if any.',
      inputSchema: z.object({}),
      outputSchema: sessionsOutputSchema,
      annotations: { title: 'List Freebuff sessions', ...TOOL_ANNOTATIONS.status },
    },
    async () => {
      const sessions = bridge.listSessions();
      const text =
        sessions.length === 0
          ? 'No active bridge sessions.'
          : sessions
              .map((session) => `${session.sessionId}  ${session.status}  ${session.cwd}${session.activeTurnId ? `  activeTurn=${session.activeTurnId}` : ''}`)
              .join('\n');
      return {
        content: [{ type: 'text', text }],
        structuredContent: { ok: true, sessions },
      };
    },
  );

  return server;
}

/**
 * Serve MCP over stdio. The bridge is shut down when the MCP connection closes
 * (stdin EOF) or when the process receives SIGINT/SIGTERM, so no Freebuff PTY
 * children are left behind.
 */
export function runMcpStdio(bridge: Bridge, options: { onClose?: () => void } = {}): StdioServerHandle {
  return serveStdio(
    () => {
      const server = createMcpServer(bridge);
      server.server.onclose = () => {
        void bridge.shutdown().finally(() => options.onClose?.());
      };
      return server;
    },
    {
      onerror: (error) => errorLog(`mcp: ${error.message}`),
    },
  );
}

/** CLI entry helper for `freebuff-bridge mcp`. */
export async function runMcpCommand(options: BridgeOptions = {}): Promise<void> {
  const bridge = new Bridge(options);
  const handle = runMcpStdio(bridge);
  const shutdown = (): void => {
    void handle
      .close()
      .catch(() => undefined)
      .then(() => bridge.shutdown())
      .catch(() => undefined);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
