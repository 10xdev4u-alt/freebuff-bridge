import fs from 'node:fs';
import path from 'node:path';

import { BridgeError } from './errors.js';
import { resolveConfigDir } from './locator.js';

/**
 * Read-only view of the official CLI's on-disk chat state:
 *   <config>/projects/<basename(cwd)>/chats/<chatId>/
 *     chat-messages.json  (array of ChatMessage)
 *     chat-meta.json      (optional sidecar summary)
 *     run-state.json      (in-flight run state)
 *     log.jsonl           (diagnostics — intentionally never read)
 *
 * The bridge never writes, moves, or deletes anything here, and never reads
 * credentials/settings files. Polling these files is how a turn is confirmed
 * complete without screen-scraping the answer text.
 */

const CHAT_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

export interface ChatDirInfo {
  id: string;
  dir: string;
  /** Newest mtime of chat-messages.json / run-state.json (0 when unsaved). */
  savedAtMs: number;
}

export type ParsedVariant = 'ai' | 'user' | 'agent' | 'error' | 'unknown';

export interface RawChatMessage {
  id?: unknown;
  variant?: unknown;
  content?: unknown;
  blocks?: unknown;
  isComplete?: unknown;
  isCompletion?: unknown;
  timestamp?: unknown;
  userError?: unknown;
}

export interface ParsedChatMessage {
  variant: ParsedVariant;
  text: string;
  isComplete: boolean;
  isError: boolean;
  timestamp?: string;
}

export interface ChatSnapshot {
  chatId: string;
  dir: string;
  messages: ParsedChatMessage[];
  corrupt: boolean;
}

export interface ChatBaseline {
  /** Message count per chat id captured before a prompt was submitted. */
  counts: Record<string, number>;
}

export interface NewTurnDelta {
  /** Latest assistant or error message written after the baseline, if any. */
  message?: ParsedChatMessage;
  /** Text of `message` when it is an assistant/agent message. */
  text: string;
  /** True once the latest new assistant message is marked complete. */
  complete: boolean;
  /** True when a new error message was written. */
  failed: boolean;
  /** True when at least one new user message appeared after the baseline. */
  sawNewUser: boolean;
  /** Number of new messages observed after the baseline. */
  newMessageCount: number;
}

export function isSafeChatId(chatId: string): boolean {
  return CHAT_ID_RE.test(chatId) && !chatId.startsWith('.') && !chatId.includes('..');
}

export function chatsRootFor(cwd: string, configDir: string): string {
  return path.join(configDir, 'projects', path.basename(path.resolve(cwd)), 'chats');
}

export function chatDirFor(cwd: string, chatId: string, configDir: string): string {
  if (!isSafeChatId(chatId)) throw new BridgeError('invalid_input', 'Invalid Freebuff chat id.');
  return path.join(chatsRootFor(cwd, configDir), chatId);
}

/** List chat directories, ranked by saved-file mtime (not directory mtime). */
export async function listChatDirs(cwd: string, configDir: string = resolveConfigDir()): Promise<ChatDirInfo[]> {
  const root = chatsRootFor(cwd, configDir);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const chats: ChatDirInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeChatId(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const [messagesStat, runStateStat] = await Promise.all([
      fs.promises.stat(path.join(dir, 'chat-messages.json')).catch(() => undefined),
      fs.promises.stat(path.join(dir, 'run-state.json')).catch(() => undefined),
    ]);
    chats.push({
      id: entry.name,
      dir,
      savedAtMs: Math.max(messagesStat?.mtimeMs ?? 0, runStateStat?.mtimeMs ?? 0),
    });
  }
  chats.sort((a, b) => b.savedAtMs - a.savedAtMs || a.id.localeCompare(b.id));
  return chats;
}

export async function findChatDir(cwd: string, chatId: string, configDir: string = resolveConfigDir()): Promise<string | null> {
  if (!isSafeChatId(chatId)) return null;
  const root = chatsRootFor(cwd, configDir);
  const dir = path.join(root, chatId);
  try {
    const stat = await fs.promises.stat(dir);
    if (!stat.isDirectory()) return null;
    const [realRoot, realDir] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(dir)]);
    return path.dirname(realDir) === realRoot ? realDir : null;
  } catch {
    return null;
  }
}

function extractText(raw: RawChatMessage): string {
  const blocks: string[] = [];
  if (Array.isArray(raw.blocks)) {
    for (const block of raw.blocks) {
      if (!block || typeof block !== 'object') continue;
      const record = block as Record<string, unknown>;
      if (record.type !== 'text') continue;
      if (record.textType === 'reasoning') continue;
      const content = typeof record.content === 'string' ? record.content : typeof record.text === 'string' ? record.text : undefined;
      if (content) blocks.push(content);
    }
  }
  if (blocks.length > 0) return blocks.join('');
  return typeof raw.content === 'string' ? raw.content : '';
}

export function parseChatMessage(value: unknown): ParsedChatMessage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as RawChatMessage;
  const variant: ParsedVariant =
    raw.variant === 'ai' || raw.variant === 'user' || raw.variant === 'agent' || raw.variant === 'error' ? raw.variant : 'unknown';
  const userError = typeof raw.userError === 'string' && raw.userError.trim().length > 0 ? raw.userError : undefined;
  const text = userError ?? extractText(raw);
  return {
    variant,
    text,
    isComplete: raw.isComplete === true || raw.isCompletion === true,
    isError: variant === 'error' || userError !== undefined,
    ...(typeof raw.timestamp === 'string' ? { timestamp: raw.timestamp } : {}),
  };
}

/**
 * Read chat-messages.json. Missing file → empty chat; torn literal `null`,
 * invalid JSON, or a non-array shape → `corrupt: true` (never treated as a
 * completed turn). Never modifies the file.
 */
export async function readChatSnapshot(dir: string, chatId: string): Promise<ChatSnapshot> {
  let rawText: string;
  try {
    rawText = await fs.promises.readFile(path.join(dir, 'chat-messages.json'), 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { chatId, dir, messages: [], corrupt: false };
    return { chatId, dir, messages: [], corrupt: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { chatId, dir, messages: [], corrupt: true };
  }
  if (!Array.isArray(parsed)) return { chatId, dir, messages: [], corrupt: true };
  const messages: ParsedChatMessage[] = [];
  for (const item of parsed) {
    const message = parseChatMessage(item);
    if (message) messages.push(message);
  }
  return { chatId, dir, messages, corrupt: false };
}

/** Capture message counts for every known chat before submitting a prompt. */
export async function captureChatBaseline(cwd: string, configDir: string = resolveConfigDir()): Promise<ChatBaseline> {
  const counts: Record<string, number> = {};
  for (const chat of await listChatDirs(cwd, configDir)) {
    const snapshot = await readChatSnapshot(chat.dir, chat.id);
    counts[chat.id] = snapshot.corrupt ? 0 : snapshot.messages.length;
  }
  return { counts };
}

/** Compute the active turn delta for one chat relative to the pre-submit baseline. */
export function computeNewTurnDelta(snapshot: ChatSnapshot, baselineCount: number): NewTurnDelta {
  const newMessages = snapshot.messages.slice(Math.max(0, baselineCount));
  let message: ParsedChatMessage | undefined;
  let sawNewUser = false;
  for (const item of newMessages) {
    if (item.variant === 'user') sawNewUser = true;
    // Later tool/subagent messages can follow the main assistant message. The
    // last ai/agent/error message is the one carrying the answer state.
    if (item.variant === 'ai' || item.variant === 'agent' || item.variant === 'error' || item.isError) message = item;
  }
  const failed = message !== undefined && message.isError;
  const complete = message !== undefined && !failed && (message.variant === 'ai' || message.variant === 'agent') && message.isComplete;
  return {
    ...(message ? { message } : {}),
    text: message && !failed ? message.text : '',
    complete,
    failed,
    sawNewUser,
    newMessageCount: newMessages.length,
  };
}

/**
 * Find the chat containing the first new activity after a baseline. Chats are
 * ranked by saved-file mtime so a fresh launch's empty chat dir cannot win.
 */
export async function findActiveChatAfter(
  cwd: string,
  baseline: ChatBaseline,
  configDir: string = resolveConfigDir(),
): Promise<{ chat: ChatDirInfo; snapshot: ChatSnapshot; baselineCount: number; delta: NewTurnDelta } | undefined> {
  for (const chat of await listChatDirs(cwd, configDir)) {
    const baselineCount = baseline.counts[chat.id] ?? 0;
    const snapshot = await readChatSnapshot(chat.dir, chat.id);
    if (snapshot.corrupt) continue;
    if (snapshot.messages.length > baselineCount) {
      const delta = computeNewTurnDelta(snapshot, baselineCount);
      if (delta.newMessageCount > 0) return { chat, snapshot, baselineCount, delta };
    }
  }
  return undefined;
}
