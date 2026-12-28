import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

import * as pty from 'node-pty';

import {
  captureChatBaseline,
  findActiveChatAfter,
  type ChatSnapshot,
} from './chat-store.js';
import { BridgeError, asBridgeError } from './errors.js';
import { formatPastePayload, normalizePrompt } from './prompt.js';
import { redactString, redactedTail } from './redact.js';
import {
  ALREADY_RUNNING_RE,
  READY_SCREEN_RE,
  detectComposerBlocked,
  detectConfirmation,
  detectLoginRequired,
  detectRateLimit,
  detectRefusal,
  detectSpendLimit,
} from './signals.js';
import { TerminalScreen } from './terminal-screen.js';
import type {
  BridgeErrorCode,
  BridgeEvent,
  BridgeEventType,
  ConfirmationRequest,
  SessionStatus,
  TurnResult,
  TurnStatus,
} from './types.js';

export interface FreebuffSessionOptions {
  id?: string;
  cwd: string;
  /** Path to the official Freebuff CLI executable. */
  binary: string;
  configDir: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  rows?: number;
  cols?: number;
  /** Pass `--trust-agents`. Off by default; only enable per-project. */
  trustAgents?: boolean;
  bootTimeoutMs?: number;
  turnTimeoutMs?: number;
  pollIntervalMs?: number;
  cancelGraceMs?: number;
  debug?: (message: string) => void;
}

export interface RunTurnOptions {
  turnId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: BridgeEvent) => void;
  /**
   * Called when Freebuff shows an admission/retry confirmation box. Return true
   * to press Enter once (explicit user consent), false to decline with Esc.
   * Takeover and unknown prompts are never confirmed.
   */
  onConfirmation?: (request: ConfirmationRequest) => boolean | Promise<boolean>;
}

interface ExitInfo {
  exitCode: number | null;
  signal: number | null;
}

const DEFAULT_BOOT_TIMEOUT_MS = 45_000;
const DEFAULT_TURN_TIMEOUT_MS = 300_000;
const DEFAULT_POLL_INTERVAL_MS = 150;
const DEFAULT_CANCEL_GRACE_MS = 1_800;
const MAX_EVENTS_PER_TURN = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Sleep that wakes early when the signal aborts. */
async function sleepInterruptible(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function isReadyScreen(screenText: string): boolean {
  return READY_SCREEN_RE.test(screenText);
}

// A multiline prompt echoed in the composer can contain lines that look like
// modal hints (`Enter: confirm and send` / `Esc: back to draft`). The bridge
// knows the exact prompt it submitted, so those lines are removed from screen
// snapshots before any modal/error pattern is evaluated. A real modal whose
// copy happens to duplicate the prompt would be missed rather than auto-confirmed
// (fail closed, then timeout).
function stripPromptEcho(screenText: string, prompt: string): string {
  const promptLines = new Set(
    prompt
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );
  if (promptLines.size === 0) return screenText;
  return screenText
    .split('\n')
    .map((line) => (promptLines.has(line.trim()) ? '' : line))
    .join('\n');
}

/**
 * One PTY child running the official Freebuff CLI, and one active turn at a
 * time. All knowledge of Freebuff's TUI lives here; MCP/ACP only see events and
 * classified results.
 */
export class FreebuffSession {
  readonly id: string;
  readonly cwd: string;
  readonly binary: string;
  readonly configDir: string;

  private readonly options: FreebuffSessionOptions;
  private readonly platform: NodeJS.Platform;
  private readonly screen: TerminalScreen;
  private readonly exitPromise: Promise<ExitInfo>;
  private resolveExit!: (info: ExitInfo) => void;
  private term?: pty.IPty;
  private state: SessionStatus = 'starting';
  private exitInfo?: ExitInfo;
  private rawOutput = '';
  private startPromise?: Promise<void>;
  private eventSequence = 0;
  private startedAt = Date.now();

  constructor(options: FreebuffSessionOptions) {
    this.options = options;
    this.id = options.id ?? randomUUID();
    this.cwd = options.cwd;
    this.binary = options.binary;
    this.configDir = options.configDir;
    this.platform = options.platform ?? process.platform;
    this.screen = new TerminalScreen(options.rows ?? 40, options.cols ?? 120);
    this.exitPromise = new Promise<ExitInfo>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get status(): SessionStatus {
    return this.state;
  }

  get pid(): number | undefined {
    return this.term?.pid;
  }

  get exited(): boolean {
    return this.exitInfo !== undefined;
  }

  screenText(): string {
    return this.screen.text();
  }

  /** Redacted tail of the visible pane, used in user-facing diagnostics. */
  screenTail(maxLines = 40): string {
    return redactedTail(this.screen.text(), maxLines);
  }

  private snapshotEnv(): Record<string, string> {
    const merged: Record<string, string> = {};
    for (const source of [process.env, this.options.env ?? {}]) {
      for (const [key, value] of Object.entries(source)) {
        if (typeof value === 'string') merged[key] = value;
      }
    }
    merged.TERM = 'xterm-256color';
    merged.COLUMNS = String(this.screen.cols);
    merged.LINES = String(this.screen.rows);
    return merged;
  }

  private debug(message: string): void {
    this.options.debug?.(redactString(message));
  }

  /**
   * Spawn the CLI and wait until the chat footer (or a known gate) appears.
   * Concurrent callers share one boot promise; no second caller can see
   * `starting` and return early.
   */
  async start(): Promise<void> {
    if (!this.startPromise) this.startPromise = this.startInternal();
    return this.startPromise;
  }

  private async startInternal(): Promise<void> {
    try {
      const stat = fs.statSync(this.cwd);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new BridgeError('invalid_input', `Workspace is not an existing directory: ${this.cwd}`);
    }

    const args: string[] = [];
    if (this.options.trustAgents) args.push('--trust-agents');
    try {
      this.term = pty.spawn(this.binary, args, {
        name: 'xterm-256color',
        cols: this.screen.cols,
        rows: this.screen.rows,
        cwd: this.cwd,
        env: this.snapshotEnv(),
        ...(this.platform === 'win32' ? { useConpty: true } : {}),
      });
    } catch (error) {
      this.state = 'exited';
      const detail = error instanceof Error ? error.message : String(error);
      throw new BridgeError('spawn_failed', `Unable to start the Freebuff CLI: ${redactString(detail)}`, {
        hint: `Check that ${this.binary} is executable and its interpreter is available.`,
        cause: error,
      });
    }

    this.startedAt = Date.now();
    this.term.onData((data) => {
      this.rawOutput = (this.rawOutput + data).slice(-200_000);
      this.screen.write(data);
    });
    this.term.onExit(({ exitCode, signal }) => {
      this.exitInfo = { exitCode: exitCode ?? null, signal: signal ?? null };
      this.state = 'exited';
      this.resolveExit(this.exitInfo);
      this.debug(`Freebuff PTY exited (code=${exitCode ?? 'null'}, signal=${signal ?? 'null'})`);
    });

    const bootTimeoutMs = this.options.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS;
    const deadline = Date.now() + Math.max(50, bootTimeoutMs);
    const pollMs = Math.max(10, Math.min(100, this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS));

    for (;;) {
      if (this.exited) {
        throw new BridgeError('crash', `Freebuff exited before reaching the chat prompt (exit code ${this.exitInfo?.exitCode ?? 'unknown'}).`, {
          details: { exitCode: this.exitInfo?.exitCode ?? null },
          hint: this.screenTail(20) || 'Run `freebuff` in a terminal to inspect the failure.',
        });
      }
      const text = this.screen.text();
      if (detectLoginRequired(text)) {
        await this.terminate(0);
        throw new BridgeError('signed_out', 'Freebuff is not signed in. Run `freebuff login` in a terminal, then retry.', {
          recoverable: true,
          hint: 'The bridge never presses Enter on the login gate and never reads credential files.',
        });
      }
      if (ALREADY_RUNNING_RE.test(text)) {
        await this.terminate(0);
        throw new BridgeError('session_takeover_required', 'Another Freebuff CLI is already running. Close it, then retry; the bridge does not take over sessions.', {
          recoverable: true,
        });
      }
      if (isReadyScreen(text)) {
        this.state = 'ready';
        this.debug(`Freebuff ready (pid ${this.term.pid})`);
        return;
      }
      if (Date.now() >= deadline) {
        const tail = this.screenTail(25);
        await this.terminate(0);
        throw new BridgeError('timeout', `Freebuff did not reach the chat prompt within ${bootTimeoutMs} ms.`, {
          recoverable: true,
          hint: tail ? `Last screen:\n${tail}` : 'The CLI may still be downloading its binary or waiting on a model picker.',
        });
      }
      await sleep(pollMs);
    }
  }

  private emit(
    events: BridgeEvent[],
    turnId: string,
    type: BridgeEventType,
    extra: { message?: string; code?: BridgeErrorCode; data?: Record<string, unknown> } = {},
    onEvent?: (event: BridgeEvent) => void,
  ): BridgeEvent {
    const event: BridgeEvent = {
      sequence: ++this.eventSequence,
      type,
      timestamp: new Date().toISOString(),
      sessionId: this.id,
      turnId,
      ...(extra.message !== undefined ? { message: extra.message } : {}),
      ...(extra.code !== undefined ? { code: extra.code } : {}),
      ...(extra.data !== undefined ? { data: extra.data } : {}),
    };
    // Retain the most recent events when a long turn exceeds the cap; sequence
    // numbers stay monotonic so cursor pagination remains valid.
    if (events.length >= MAX_EVENTS_PER_TURN) events.shift();
    events.push(event);
    try {
      onEvent?.(event);
    } catch {
      // A broken observer must not wedge the PTY loop.
    }
    return event;
  }

  /**
   * Submit one prompt and wait for a terminal outcome. Precondition and input
   * errors throw BridgeError; turn outcomes (completed, failed, cancelled,
   * timeout) resolve with a TurnResult.
   */
  async runTurn(promptInput: string, options: RunTurnOptions = {}): Promise<TurnResult> {
    if (this.exited) throw new BridgeError('session_closed', 'The Freebuff session has exited. Start a new session.');
    if (this.state === 'working') throw new BridgeError('turn_in_progress', 'This Freebuff session already has an active turn.', { recoverable: true });
    if (this.state !== 'ready') throw new BridgeError('not_ready', 'The Freebuff session is not ready for a prompt.');

    const clean = normalizePrompt(promptInput);
    const payload = formatPastePayload(clean, this.platform);
    const turnId = options.turnId ?? randomUUID();
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    const timeoutMs = Math.max(50, options.timeoutMs ?? this.options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS);
    const pollMs = Math.max(10, this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    const events: BridgeEvent[] = [];
    const emit = (type: BridgeEventType, extra?: { message?: string; code?: BridgeErrorCode; data?: Record<string, unknown> }): BridgeEvent =>
      this.emit(events, turnId, type, extra, options.onEvent);

    this.state = 'working';
    let reply = '';
    let conversationId: string | undefined;
    let confirmation: ConfirmationRequest | undefined;

    const finish = (status: TurnStatus, extra: { code?: BridgeErrorCode; message?: string; reply?: string } = {}): TurnResult => {
      if (this.state !== 'exited') this.state = 'ready';
      const finalReply = extra.reply ?? reply;
      emit('turn_completed', {
        ...(extra.code ? { code: extra.code } : status === 'completed' ? {} : { code: 'internal' as BridgeErrorCode }),
        ...(extra.message || status === 'completed' ? { message: extra.message ?? (status === 'completed' ? 'Turn completed.' : '') } : {}),
        data: { status },
      });
      return {
        turnId,
        sessionId: this.id,
        status,
        reply: finalReply,
        startedAt,
        finishedAt: new Date().toISOString(),
        ...(conversationId ? { conversationId } : {}),
        ...(extra.code ? { code: extra.code } : {}),
        ...(extra.message ? { message: extra.message } : {}),
        ...(confirmation ? { confirmation } : {}),
        events,
      };
    };

    // Wait for the user's answer to an admission/retry prompt without losing
    // the ability to cancel or letting the turn timer expire. A callback that
    // never settles resolves as 'timeout' once the remaining turn budget is gone.
    const awaitConfirmation = async (request: ConfirmationRequest, timeoutMs: number): Promise<boolean | 'aborted' | 'timeout'> => {
      if (!options.onConfirmation) return false;
      if (options.signal?.aborted) return 'aborted';
      if (timeoutMs <= 0) return 'timeout';
      return new Promise<boolean | 'aborted' | 'timeout'>((resolve) => {
        let settled = false;
        const finish = (value: boolean | 'aborted' | 'timeout'): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', onAbort);
          resolve(value);
        };
        const onAbort = (): void => finish('aborted');
        const timer = setTimeout(() => finish('timeout'), timeoutMs);
        options.signal?.addEventListener('abort', onAbort, { once: true });
        if (options.signal?.aborted) {
          finish('aborted');
          return;
        }
        Promise.resolve()
          .then(() => options.onConfirmation!(request))
          .then((value) => finish(Boolean(value)))
          .catch(() => finish(false));
      });
    };

    // Never touch the PTY after the caller has already cancelled.
    if (options.signal?.aborted) {
      return finish('cancelled', { code: 'cancelled', message: 'Turn cancelled before submission.' });
    }

    try {
      const baseline = await captureChatBaseline(this.cwd, this.configDir);
      if (options.signal?.aborted) {
        return finish('cancelled', { code: 'cancelled', message: 'Turn cancelled before submission.' });
      }

      // Clear any pre-existing draft, then paste and submit. Ctrl-U is safe on
      // a fresh/ready composer; we never send a stray Enter before the paste.
      this.term?.write('\x15');
      await sleep(25);
      if (options.signal?.aborted) {
        return finish('cancelled', { code: 'cancelled', message: 'Turn cancelled before submission.' });
      }
      this.term?.write(`\x1b[200~${payload}\x1b[201~`);
      await sleep(25);
      if (options.signal?.aborted) {
        // The paste landed but the submit key did not: clear the draft.
        this.term?.write('\x15');
        await sleep(30);
        return finish('cancelled', { code: 'cancelled', message: 'Turn cancelled before submission.' });
      }
      this.term?.write('\r');
      emit('turn_started', { data: { promptLength: clean.length } });

      let handledConfirmations = 0;
      let lastReply = '';

      for (;;) {
        if (options.signal?.aborted) {
          await this.cancelActiveTurn();
          return finish('cancelled', { code: 'cancelled', message: 'Turn cancelled by the caller.' });
        }

        const screenText = stripPromptEcho(this.screen.text(), clean);
        let deltaInfo: Awaited<ReturnType<typeof findActiveChatAfter>>;
        try {
          deltaInfo = await findActiveChatAfter(this.cwd, baseline, this.configDir);
        } catch (error) {
          const bridgeError = asBridgeError(error, 'internal');
          return finish('failed', { code: bridgeError.code, message: redactString(bridgeError.message) });
        }

        if (deltaInfo) {
          const { chat, delta } = deltaInfo;
          conversationId = chat.id;

          if (delta.failed) {
            const raw = delta.message?.text ?? 'Freebuff reported an error.';
            const safe = redactString(raw).slice(0, 2_000);
            const code: BridgeErrorCode =
              detectRateLimit(raw) ? 'rate_limited' : detectSpendLimit(raw) ? 'spend_limit' : detectRefusal(raw) ? 'refusal' : 'turn_failed';
            return finish('failed', { code, message: safe });
          }

          if (delta.text !== lastReply) {
            const chunk = delta.text.startsWith(lastReply) ? delta.text.slice(lastReply.length) : delta.text;
            lastReply = delta.text;
            reply = delta.text;
            if (chunk) emit('assistant_delta', { message: chunk });
          }

          if (delta.complete) {
            reply = delta.text;
            const refusal = detectRefusal(reply);
            if (refusal) return finish('failed', { code: 'refusal', message: refusal });
            emit('assistant_message', { message: reply });
            return finish('completed', { reply });
          }
        }

        if (this.exited) {
          return finish('failed', {
            code: 'crash',
            reply,
            message: `Freebuff exited before the turn completed (exit code ${this.exitInfo?.exitCode ?? 'unknown'}).`,
          });
        }

        // Turn deadline applies to every phase, including a pending confirmation.
        if (Date.now() - startedMs >= timeoutMs) {
          const recovered = await this.cancelActiveTurn();
          const note = recovered ? '' : ' The CLI did not return to the prompt and was terminated.';
          return finish('timeout', {
            code: 'timeout',
            message: `Turn timed out after ${timeoutMs} ms; cancellation was requested.${note}`,
          });
        }

        // Screen gates run only before assistant output starts. Once the chat
        // store is streaming an answer, the answer itself is authoritative:
        // words like "please wait" or a quoted `Enter:` line must not abort or
        // auto-confirm a working turn.
        const hasAssistantText = (deltaInfo?.delta.text.length ?? 0) > 0;
        if (!hasAssistantText) {
          const confirmationNow = detectConfirmation(screenText);
          if (confirmationNow) {
            confirmation = confirmationNow;
            emit('confirmation_required', {
              message: confirmationNow.text,
              data: { kind: confirmationNow.kind },
            });
            if (confirmationNow.kind === 'takeover') {
              this.term?.write('\x1b');
              await sleep(Math.min(80, pollMs));
              this.term?.write('\x15');
              return finish('failed', {
                code: 'session_takeover_required',
                message: `Freebuff is asking to take over another session ("${confirmationNow.text}"). The bridge never accepts takeover.`,
              });
            }
            if (confirmationNow.kind === 'unknown') {
              this.term?.write('\x1b');
              await sleep(Math.min(80, pollMs));
              this.term?.write('\x15');
              return finish('failed', {
                code: 'unknown_confirmation',
                message: `Freebuff is showing an unrecognized confirmation ("${confirmationNow.text}"). Failing closed without pressing Enter.`,
              });
            }
            if (handledConfirmations >= 2) {
              this.term?.write('\x1b');
              await sleep(Math.min(80, pollMs));
              this.term?.write('\x15');
              return finish('failed', {
                code: 'needs_user_confirmation',
                message: 'Freebuff kept asking for confirmation after two approvals; stopping instead of pressing Enter again.',
              });
            }

            const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedMs));
            const decision = await awaitConfirmation(confirmationNow, remainingMs);
            if (decision === 'aborted' || options.signal?.aborted) {
              await this.cancelActiveTurn();
              return finish('cancelled', { code: 'cancelled', message: 'Turn cancelled while waiting for confirmation.' });
            }
            if (decision === 'timeout') {
              // Never press Enter for a caller that stopped answering: dismiss
              // the modal, clear the draft, and let the session stay usable.
              this.term?.write('\x1b');
              await sleep(40);
              this.term?.write('\x15');
              await sleep(40);
              return finish('timeout', {
                code: 'timeout',
                message: `Timed out after ${timeoutMs} ms waiting for confirmation: "${confirmationNow.text}". The bridge did not press Enter.`,
              });
            }
            if (decision) {
              // Re-check immediately before pressing Enter: the caller may have
              // taken seconds to answer and the modal may have changed or gone.
              const fresh = detectConfirmation(stripPromptEcho(this.screen.text(), clean));
              if (!fresh || fresh.kind !== confirmationNow.kind || fresh.text !== confirmationNow.text) {
                emit('notice', { message: 'Confirmation prompt changed before approval; Enter was not pressed.' });
                continue;
              }
              handledConfirmations += 1;
              emit('notice', { message: `Explicit confirmation given for: ${confirmationNow.text}` });
              this.term?.write('\r');
              // Wait for the modal to clear so we don't approve it twice.
              const clearDeadline = Date.now() + Math.max(400, pollMs * 8);
              while (Date.now() < clearDeadline) {
                await sleepInterruptible(Math.min(30, pollMs), options.signal);
                if (options.signal?.aborted) break;
                const again = detectConfirmation(stripPromptEcho(this.screen.text(), clean));
                if (!again || again.text !== confirmationNow.text) break;
              }
              continue;
            }

            // Declined: dismiss to draft, clear the draft, and leave the session usable.
            this.term?.write('\x1b');
            await sleepInterruptible(Math.min(60, pollMs), options.signal);
            this.term?.write('\x15');
            await sleepInterruptible(Math.min(40, pollMs), options.signal);
            return finish('failed', {
              code: 'needs_user_confirmation',
              message: `Freebuff needs explicit confirmation before sending: "${confirmationNow.text}". The bridge did not press Enter.`,
            });
          }

          const rate = detectRateLimit(screenText);
          if (rate) {
            await this.dismissTransientScreen();
            return finish('failed', { code: 'rate_limited', message: rate });
          }
          const spend = detectSpendLimit(screenText);
          if (spend) {
            await this.dismissTransientScreen();
            return finish('failed', { code: 'spend_limit', message: spend });
          }
          if (detectComposerBlocked(screenText)) {
            await this.dismissTransientScreen();
            return finish('failed', {
              code: 'composer_not_empty',
              message: 'Freebuff reported that the composer is not empty or could not be cleared; refusing to type into unknown input.',
            });
          }
          const refusal = detectRefusal(screenText);
          if (refusal) {
            await this.dismissTransientScreen();
            return finish('failed', { code: 'refusal', message: refusal });
          }
          if (detectLoginRequired(screenText)) {
            return finish('failed', { code: 'signed_out', message: 'Freebuff is asking for login again. Run `freebuff login` in a terminal, then start a new session.' });
          }
          if (ALREADY_RUNNING_RE.test(screenText)) {
            return finish('failed', { code: 'session_takeover_required', message: 'Freebuff reports that another session is already running.' });
          }
        }

        await sleepInterruptible(pollMs, options.signal);
      }
    } catch (error) {
      const bridgeError = asBridgeError(error, 'internal');
      if (this.exited) {
        return finish('failed', { code: 'crash', message: redactString(bridgeError.message) });
      }
      return finish('failed', { code: bridgeError.code, message: redactString(bridgeError.message) });
    }
  }

  /** Press Esc to dismiss a transient error screen, clear any draft. */
  private async dismissTransientScreen(): Promise<void> {
    if (this.exited) return;
    this.term?.write('\x1b');
    await sleep(40);
    this.term?.write('\x15');
    await sleep(40);
  }

  /**
   * Cancel the active turn with Ctrl-C. Returns true when Freebuff leaves the
   * working screen on its own; otherwise the PTY child is terminated so no
   * orphan keeps running.
   */
  private async cancelActiveTurn(): Promise<boolean> {
    if (this.exited) return false;
    const grace = Math.max(60, this.options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS);
    this.term?.write('\x03');
    const waitUntilIdle = async (budgetMs: number): Promise<boolean> => {
      const deadline = Date.now() + budgetMs;
      while (Date.now() < deadline) {
        if (this.exited) return true;
        const text = this.screen.text();
        if (isReadyScreen(text) && !detectConfirmation(text)) return true;
        await sleep(25);
      }
      return false;
    };
    if (await waitUntilIdle(grace)) return true;
    this.term?.write('\x03');
    if (await waitUntilIdle(Math.max(50, Math.floor(grace / 2)))) return true;
    await this.terminate(250);
    return false;
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.exitInfo) return true;
    return Promise.race([this.exitPromise.then(() => true), sleep(timeoutMs).then(() => false)]);
  }

  /** Best-effort terminate the child; never throws. */
  async terminate(graceMs = 600): Promise<void> {
    if (!this.term || this.exitInfo) {
      this.state = 'exited';
      return;
    }
    try {
      this.term.kill(this.platform === 'win32' ? undefined : 'SIGTERM');
    } catch {
      // already gone
    }
    if (await this.waitForExit(graceMs)) {
      this.state = 'exited';
      return;
    }
    try {
      this.term.kill(this.platform === 'win32' ? undefined : 'SIGKILL');
    } catch {
      // already gone
    }
    await this.waitForExit(300);
    this.state = 'exited';
  }

  /**
   * Graceful shutdown: Ctrl-C if a turn is running, `/exit` to flush state,
   * then SIGTERM/SIGKILL fallback. Safe to call more than once.
   */
  async close(): Promise<void> {
    if (this.exitInfo) {
      this.state = 'exited';
      return;
    }
    if (this.state === 'working') {
      this.term?.write('\x03');
      await sleep(80);
    }
    this.term?.write('\x15');
    await sleep(25);
    this.term?.write('/exit');
    await sleep(20);
    this.term?.write('\r');
    if (await this.waitForExit(800)) {
      this.state = 'exited';
      return;
    }
    await this.terminate(600);
  }
}

// Re-exported for tests and callers that build a session from chat state.
export type { ChatSnapshot };
export { detectConfirmation };
