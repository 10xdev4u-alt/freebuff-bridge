import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { asBridgeError, BridgeError } from './errors.js';
import { locateFreebuff, resolveConfigDir, type FreebuffLocation } from './locator.js';
import { normalizePrompt } from './prompt.js';
import { FreebuffSession, type FreebuffSessionOptions } from './session.js';
import type {
  BridgeErrorCode,
  BridgeEvent,
  ConfirmationRequest,
  TurnResult,
  TurnStatus,
} from './types.js';
import { BRIDGE_NAME, VERSION } from './version.js';

export interface BridgeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  workspace?: string;
  trustAgents?: boolean;
  sessionIdleTimeoutMs?: number;
  maxSessions?: number;
  /** Prune idle sessions automatically on createSession. ACP disables this and owns session lifetime. */
  autoPrune?: boolean;
  /**
   * Optional allowlist of workspace roots. When set (or when
   * FREEBUFF_BRIDGE_ALLOWED_ROOTS is set), cwd/cwd inputs must resolve inside
   * one of these directories after symlinks are resolved.
   */
  allowedWorkspaceRoots?: string[];
  /** Maximum finished + active turns kept in memory (default 200). */
  maxStoredTurns?: number;
  /** Finished turns older than this are pruned (default 30 minutes). */
  turnTtlMs?: number;
  /** Most recent events retained per turn in Bridge memory (default 2,000). */
  maxEventsPerTurn?: number;
  sessionOverrides?: Partial<Pick<FreebuffSessionOptions, 'rows' | 'cols' | 'bootTimeoutMs' | 'turnTimeoutMs' | 'pollIntervalMs' | 'cancelGraceMs' | 'debug'>>;
}

export interface BridgeSessionInfo {
  sessionId: string;
  cwd: string;
  status: string;
  pid?: number;
  createdAt: string;
  lastUsedAt: string;
  activeTurnId?: string;
}

export interface StartTurnInput {
  sessionId?: string;
  cwd?: string;
  prompt: string;
  timeoutMs?: number;
  confirmAdmission?: boolean;
  onConfirmation?: (request: ConfirmationRequest) => boolean | Promise<boolean>;
  onEvent?: (event: BridgeEvent) => void;
}

export interface StartedTurn {
  turnId: string;
  sessionId: string;
  cwd: string;
  status: 'running';
  createdAt: string;
}

export interface BridgeTurnSnapshot {
  turnId: string;
  sessionId: string;
  cwd: string;
  status: 'running' | TurnStatus;
  createdAt: string;
  finishedAt?: string;
  reply?: string;
  code?: BridgeErrorCode;
  message?: string;
  confirmation?: ConfirmationRequest;
  events: BridgeEvent[];
  nextSequence: number;
}

export interface BridgeStatus {
  bridge: { name: string; version: string };
  platform: NodeJS.Platform;
  workspace: string;
  binary: { found: boolean; path?: string; source?: FreebuffLocation['source']; error?: string };
  configDir?: string;
  sessions: { total: number; activeTurns: number };
  capabilities: { mcp: true; acp: true; modelSelection: false; hostMcpServers: false };
}

interface SessionRecord {
  id: string;
  cwd: string;
  session: FreebuffSession;
  createdAt: string;
  lastUsedAtMs: number;
}

interface TurnRecord {
  id: string;
  sessionId: string;
  cwd: string;
  createdAt: string;
  finishedAtMs?: number;
  status: 'running' | TurnStatus;
  events: BridgeEvent[];
  controller: AbortController;
  waiters: Array<(result: TurnResult) => void>;
  done: Promise<void>;
  result?: TurnResult;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Shared orchestration layer for MCP and ACP. It owns sessions and turns,
 * stores a bounded event trail per turn, and exposes no transport details.
 */
export class Bridge {
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly workspace: string;
  private readonly trustAgents: boolean;
  private readonly idleTimeoutMs: number;
  private readonly maxSessions: number;
  private readonly autoPrune: boolean;
  private readonly allowedWorkspaceRoots?: string[];
  private readonly maxStoredTurns: number;
  private readonly turnTtlMs: number;
  private readonly maxEventsPerTurn: number;
  private readonly sessionOverrides: BridgeOptions['sessionOverrides'];
  private readonly sessions = new Map<string, SessionRecord>();
  /** Reserved session slots whose PTY boot is still in flight (makes maxSessions atomic). */
  private pendingSessionStarts = 0;
  private readonly turns = new Map<string, TurnRecord>();
  private readonly activeTurnBySession = new Map<string, string>();
  private readonly listeners = new Set<(event: BridgeEvent) => void>();
  private closed = false;

  constructor(options: BridgeOptions = {}) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.workspace = path.resolve(options.workspace ?? this.env.FREEBUFF_BRIDGE_WORKSPACE ?? process.cwd());
    this.trustAgents = options.trustAgents ?? this.env.FREEBUFF_BRIDGE_TRUST_AGENTS === '1';
    this.idleTimeoutMs = options.sessionIdleTimeoutMs ?? 15 * 60_000;
    this.maxSessions = options.maxSessions ?? 16;
    this.autoPrune = options.autoPrune ?? true;
    this.maxStoredTurns = Math.max(1, options.maxStoredTurns ?? 200);
    this.turnTtlMs = Math.max(1_000, options.turnTtlMs ?? 30 * 60_000);
    this.maxEventsPerTurn = Math.max(1, options.maxEventsPerTurn ?? 2_000);
    const envRoots = this.env.FREEBUFF_BRIDGE_ALLOWED_ROOTS?.split(path.delimiter)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const roots = options.allowedWorkspaceRoots ?? (envRoots && envRoots.length > 0 ? envRoots : undefined);
    if (roots) this.allowedWorkspaceRoots = roots.map((root) => path.resolve(root));
    this.sessionOverrides = options.sessionOverrides;
  }

  get defaultWorkspace(): string {
    return this.workspace;
  }

  /** Resolve and validate a workspace path (absolute input, or relative to default workspace). */
  resolveWorkspace(input?: string): string {
    const candidate = input && input.trim().length > 0 ? (path.isAbsolute(input) ? path.normalize(input) : path.resolve(this.workspace, input)) : this.workspace;
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new BridgeError('invalid_input', `Workspace is not an existing directory: ${candidate}`, {
        hint: 'Pass an absolute cwd inside an existing project, or set FREEBUFF_BRIDGE_WORKSPACE.',
      });
    }
    if (this.allowedWorkspaceRoots) {
      let realCandidate: string;
      try {
        realCandidate = fs.realpathSync(candidate);
      } catch {
        throw new BridgeError('invalid_input', `Workspace could not be resolved: ${candidate}`);
      }
      const allowed = this.allowedWorkspaceRoots.some((root) => {
        let realRoot: string;
        try {
          realRoot = fs.realpathSync(root);
        } catch {
          return false;
        }
        const relative = path.relative(realRoot, realCandidate);
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
      });
      if (!allowed) {
        throw new BridgeError('invalid_input', `Workspace is outside the allowed roots: ${candidate}`, {
          hint: 'Use a directory inside FREEBUFF_BRIDGE_ALLOWED_ROOTS (path-delimiter separated) or configure Bridge.allowedWorkspaceRoots.',
        });
      }
    }
    return candidate;
  }

  subscribe(listener: (event: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(event: BridgeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // observers must never break the bridge
      }
    }
  }

  private locate(): FreebuffLocation {
    return locateFreebuff({ env: this.env, platform: this.platform });
  }

  private configDir(): string {
    return resolveConfigDir(this.env);
  }

  status(): BridgeStatus {
    let binary: BridgeStatus['binary'];
    try {
      const location = this.locate();
      binary = { found: true, path: location.path, source: location.source };
    } catch (error) {
      const bridgeError = asBridgeError(error, 'freebuff_not_installed');
      binary = { found: false, error: `${bridgeError.code}: ${bridgeError.message}` };
    }
    let configDir: string | undefined;
    try {
      configDir = this.configDir();
    } catch (error) {
      configDir = undefined;
      void error;
    }
    return {
      bridge: { name: BRIDGE_NAME, version: VERSION },
      platform: this.platform,
      workspace: this.workspace,
      binary,
      ...(configDir ? { configDir } : {}),
      sessions: { total: this.sessions.size, activeTurns: this.activeTurnBySession.size },
      capabilities: { mcp: true, acp: true, modelSelection: false, hostMcpServers: false },
    };
  }

  private sessionInfo(record: SessionRecord): BridgeSessionInfo {
    return {
      sessionId: record.id,
      cwd: record.cwd,
      status: record.session.status,
      ...(record.session.pid !== undefined ? { pid: record.session.pid } : {}),
      createdAt: record.createdAt,
      lastUsedAt: iso(record.lastUsedAtMs),
      ...(this.activeTurnBySession.has(record.id) ? { activeTurnId: this.activeTurnBySession.get(record.id) } : {}),
    };
  }

  listSessions(): BridgeSessionInfo[] {
    return [...this.sessions.values()].map((record) => this.sessionInfo(record));
  }

  getSessionInfo(sessionId: string): BridgeSessionInfo {
    return this.sessionInfo(this.requireSession(sessionId));
  }

  private requireSession(sessionId: string): SessionRecord {
    const record = this.sessions.get(sessionId);
    if (!record) throw new BridgeError('session_not_found', `Unknown bridge session: ${sessionId}`);
    return record;
  }

  /** Close idle, non-working sessions beyond the limit or after the idle window. */
  private async pruneSessions(protectedSessionId?: string): Promise<void> {
    const now = Date.now();
    const idle = [...this.sessions.values()].filter(
      (record) => record.id !== protectedSessionId && !this.activeTurnBySession.has(record.id) && now - record.lastUsedAtMs > this.idleTimeoutMs,
    );
    const remaining = [...this.sessions.values()].filter((record) => !idle.includes(record));
    if (remaining.length >= this.maxSessions) {
      const oldest = remaining
        .filter((record) => record.id !== protectedSessionId && !this.activeTurnBySession.has(record.id))
        .sort((a, b) => a.lastUsedAtMs - b.lastUsedAtMs)
        .slice(0, remaining.length - this.maxSessions + 1);
      idle.push(...oldest);
    }
    for (const record of idle) {
      this.sessions.delete(record.id);
      await record.session.close().catch(() => undefined);
    }
  }

  async createSession(options: { cwd?: string; trustAgents?: boolean; bootTimeoutMs?: number } = {}): Promise<BridgeSessionInfo> {
    if (this.closed) throw new BridgeError('session_closed', 'The bridge is shutting down.');
    if (this.autoPrune) await this.pruneSessions();
    if (this.sessions.size + this.pendingSessionStarts >= this.maxSessions) {
      throw new BridgeError('session_limit', `Maximum concurrent bridge sessions reached (${this.maxSessions}).`, {
        recoverable: true,
        hint: 'Close an idle session (freebuff_cancel with closeSession=true or session/close) or raise the maxSessions option.',
      });
    }
    // Reserve the slot synchronously before the first await (PTY boot): concurrent
    // createSession calls must not all pass the cap check and then spawn.
    this.pendingSessionStarts += 1;
    try {
      const cwd = this.resolveWorkspace(options.cwd);
      const binary = this.locate();
      const configDir = this.configDir();
      const session = new FreebuffSession({
        cwd,
        binary: binary.path,
        configDir,
        env: this.env,
        platform: this.platform,
        trustAgents: options.trustAgents ?? this.trustAgents,
        ...(this.sessionOverrides ?? {}),
        ...(options.bootTimeoutMs !== undefined ? { bootTimeoutMs: options.bootTimeoutMs } : {}),
      });
      try {
        await session.start();
      } catch (error) {
        await session.terminate(100).catch(() => undefined);
        throw error;
      }
      const now = Date.now();
      const record: SessionRecord = { id: session.id, cwd, session, createdAt: iso(now), lastUsedAtMs: now };
      this.sessions.set(record.id, record);
      return this.sessionInfo(record);
    } finally {
      this.pendingSessionStarts -= 1;
    }
  }

  /**
   * Create or reuse a session, then start one turn. If `sessionId` is omitted
   * a fresh session is created for the resolved workspace. Preconditions
   * (unknown session, invalid prompt, busy session) reject synchronously.
   */
  async startTurn(input: StartTurnInput): Promise<StartedTurn> {
    if (this.closed) throw new BridgeError('session_closed', 'The bridge is shutting down.');
    this.pruneTurns();
    normalizePrompt(input.prompt);
    let record: SessionRecord;
    if (input.sessionId) {
      record = this.requireSession(input.sessionId);
    } else {
      const info = await this.createSession({ cwd: input.cwd });
      record = this.requireSession(info.sessionId);
    }
    if (this.activeTurnBySession.has(record.id) || record.session.status === 'working') {
      throw new BridgeError('turn_in_progress', 'This Freebuff session already has an active turn.', { recoverable: true });
    }
    if (record.session.exited) {
      this.sessions.delete(record.id);
      throw new BridgeError('session_closed', 'The Freebuff session has exited. Start a new session.');
    }
    if (record.session.status !== 'ready') {
      throw new BridgeError('not_ready', 'The Freebuff session is not ready for a prompt.', { recoverable: true });
    }

    const turnId = randomUUID();
    const createdAt = iso(Date.now());
    const controller = new AbortController();
    record.lastUsedAtMs = Date.now();
    const turn: TurnRecord = {
      id: turnId,
      sessionId: record.id,
      cwd: record.cwd,
      createdAt,
      status: 'running',
      events: [],
      controller,
      waiters: [],
      done: Promise.resolve(),
    };
    this.activeTurnBySession.set(record.id, turnId);
    this.turns.set(turnId, turn);

    const onConfirmation =
      input.onConfirmation ?? (input.confirmAdmission ? (request: ConfirmationRequest) => request.kind === 'admission' || request.kind === 'retry' : undefined);

    const settle = (result: TurnResult): void => {
      turn.status = result.status;
      turn.result = result;
      turn.finishedAtMs = Date.now();
      if (this.activeTurnBySession.get(record.id) === turnId) this.activeTurnBySession.delete(record.id);
      record.lastUsedAtMs = Date.now();
      const waiters = turn.waiters.splice(0);
      for (const resolve of waiters) resolve(result);
      this.pruneTurns();
    };

    const onEvent = (event: BridgeEvent): void => {
      turn.events.push(event);
      if (turn.events.length > this.maxEventsPerTurn) turn.events.splice(0, turn.events.length - this.maxEventsPerTurn);
      this.broadcast(event);
      try {
        input.onEvent?.(event);
      } catch {
        // observer failure is isolated
      }
    };

    const running = record.session.runTurn(input.prompt, {
      turnId,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      signal: controller.signal,
      onEvent,
      ...(onConfirmation ? { onConfirmation } : {}),
    });
    turn.done = running.then(
      (result) => settle(result),
      (error: unknown) => {
        const bridgeError = asBridgeError(error, 'internal');
        const synthetic: TurnResult = {
          turnId,
          sessionId: record.id,
          status: 'failed',
          reply: '',
          code: bridgeError.code,
          message: bridgeError.message,
          startedAt: createdAt,
          finishedAt: iso(Date.now()),
          events: turn.events,
        };
        settle(synthetic);
      },
    );

    return { turnId, sessionId: record.id, cwd: record.cwd, status: 'running', createdAt };
  }

  /** Start a turn and wait for its terminal result. */
  async runTurnAndWait(input: StartTurnInput): Promise<TurnResult> {
    const started = await this.startTurn(input);
    return this.waitForTurn(started.turnId);
  }

  waitForTurn(turnId: string): Promise<TurnResult> {
    const turn = this.turns.get(turnId);
    if (!turn) return Promise.reject(new BridgeError('turn_not_found', `Unknown turn: ${turnId}`));
    if (turn.result) return Promise.resolve(turn.result);
    return new Promise<TurnResult>((resolve) => turn.waiters.push(resolve));
  }

  getTurn(turnId: string, afterSequence = 0): BridgeTurnSnapshot {
    const turn = this.turns.get(turnId);
    if (!turn) throw new BridgeError('turn_not_found', `Unknown turn: ${turnId}`);
    const events = turn.events.filter((event) => event.sequence > afterSequence);
    return {
      turnId: turn.id,
      sessionId: turn.sessionId,
      cwd: turn.cwd,
      status: turn.status,
      createdAt: turn.createdAt,
      ...(turn.result
        ? {
            finishedAt: turn.result.finishedAt,
            reply: turn.result.reply,
            ...(turn.result.code ? { code: turn.result.code } : {}),
            ...(turn.result.message ? { message: turn.result.message } : {}),
            ...(turn.result.confirmation ? { confirmation: turn.result.confirmation } : {}),
          }
        : {}),
      events,
      nextSequence: events.length > 0 ? events[events.length - 1]!.sequence : afterSequence,
    };
  }

  /** Request cancellation of one turn. Resolves immediately; waitForTurn observes the outcome. */
  cancelTurn(turnId: string): { cancelled: boolean; status: BridgeTurnSnapshot['status'] } {
    const turn = this.turns.get(turnId);
    if (!turn) throw new BridgeError('turn_not_found', `Unknown turn: ${turnId}`);
    if (turn.status !== 'running') return { cancelled: false, status: turn.status };
    turn.controller.abort();
    return { cancelled: true, status: 'running' };
  }

  async cancelSession(sessionId: string, options: { close?: boolean } = {}): Promise<{ cancelledTurnId?: string; closed: boolean }> {
    const record = this.requireSession(sessionId);
    const activeTurnId = this.activeTurnBySession.get(sessionId);
    if (activeTurnId) {
      const turn = this.turns.get(activeTurnId);
      turn?.controller.abort();
    }
    if (options.close) {
      await this.closeSession(sessionId);
      return { ...(activeTurnId ? { cancelledTurnId: activeTurnId } : {}), closed: true };
    }
    return { ...(activeTurnId ? { cancelledTurnId: activeTurnId } : {}), closed: false };
  }

  async closeSession(sessionId: string): Promise<void> {
    const record = this.requireSession(sessionId);
    const activeTurnId = this.activeTurnBySession.get(sessionId);
    if (activeTurnId) {
      this.turns.get(activeTurnId)?.controller.abort();
      await Promise.race([
        this.turns.get(activeTurnId)?.done,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_500);
          timer.unref?.();
        }),
      ]);
    }
    this.sessions.delete(sessionId);
    this.activeTurnBySession.delete(sessionId);
    await record.session.close().catch(() => record.session.terminate(100));
  }

  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const turn of this.turns.values()) {
      if (turn.status === 'running') turn.controller.abort();
    }
    await Promise.allSettled([...this.turns.values()].map((turn) => turn.done));
    const records = [...this.sessions.values()];
    this.sessions.clear();
    this.activeTurnBySession.clear();
    await Promise.allSettled(records.map((record) => record.session.close().catch(() => record.session.terminate(100))));
    this.turns.clear();
    this.listeners.clear();
  }

  /** Drop expired finished turns and enforce the in-memory turn cap. */
  private pruneTurns(): void {
    const now = Date.now();
    for (const [id, turn] of this.turns) {
      if (turn.status !== 'running' && turn.finishedAtMs !== undefined && now - turn.finishedAtMs > this.turnTtlMs) {
        this.turns.delete(id);
      }
    }
    let excess = this.turns.size - this.maxStoredTurns;
    if (excess <= 0) return;
    const finished = [...this.turns.values()]
      .filter((turn) => turn.status !== 'running')
      .sort((a, b) => (a.finishedAtMs ?? 0) - (b.finishedAtMs ?? 0));
    for (const turn of finished) {
      if (excess <= 0) break;
      this.turns.delete(turn.id);
      excess -= 1;
    }
  }
}
