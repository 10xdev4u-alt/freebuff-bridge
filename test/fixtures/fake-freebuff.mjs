#!/usr/bin/env node
/**
 * Deterministic fake of the official Freebuff CLI's TUI + on-disk chat state.
 * Used only by tests. It is intentionally a PTY program, not a mock module, so
 * the bridge exercises the same spawn/paste/redraw/chat-store paths as it does
 * with the real binary.
 *
 * Env:
 *   FAKE_FREEBUFF_SCENARIO  success | signed-out | already-running | admission |
 *                           retry | takeover | unknown-confirm | rate-limit |
 *                           spend-limit | refusal | crash | hang | error-message |
 *                           dirty-composer | slow-boot | ignore-cancel
 *   FREEBUFF_CONFIG_DIR     where projects/<basename(cwd)>/chats/<id>/ is written
 *   FAKE_FREEBUFF_BOOT_MS   override boot delay (default 30ms)
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';

const scenario = process.env.FAKE_FREEBUFF_SCENARIO ?? 'success';
const bootMs = Number.parseInt(process.env.FAKE_FREEBUFF_BOOT_MS ?? '30', 10) || 0;
const argv = process.argv.slice(2);
const cwdIndex = argv.indexOf('--cwd');
const cwd = path.resolve(cwdIndex >= 0 && argv[cwdIndex + 1] ? argv[cwdIndex + 1] : process.cwd());
const configDir = path.resolve(process.env.FREEBUFF_CONFIG_DIR || path.join(cwd, '.fake-freebuff-config'));
const chatsRoot = path.join(configDir, 'projects', path.basename(cwd), 'chats');
const activeChatId = new Date().toISOString().replace(/:/g, '-');
const activeChatDir = path.join(chatsRoot, activeChatId);
const activeMessagesFile = path.join(activeChatDir, 'chat-messages.json');
const activeMetaFile = path.join(activeChatDir, 'chat-meta.json');
const activeRunStateFile = path.join(activeChatDir, 'run-state.json');

let draft = '';
let inPaste = false;
let running = false;
let confirmedOnce = false;
let modal = null; // { kind: 'admission' | 'retry' | 'takeover' | 'unknown', text }
let errorScreen = null;
let messages = [];
let exitTimer = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function render(lines) {
  process.stdout.write('\x1b[2J\x1b[H' + lines.join('\r\n'));
}

function renderReady(extra = '') {
  modal = null;
  errorScreen = null;
  const lines = [
    'Freebuff (fake TUI)',
    `cwd: ${cwd}`,
    ...(extra ? ['', extra] : []),
    '',
    `> ${draft}`,
    '',
    'for history  •  /model to change',
  ];
  render(lines);
}

function renderWorking(text = '') {
  render([
    'Freebuff (fake TUI)',
    `cwd: ${cwd}`,
    '',
    '⠋ Freebuff is working...',
    ...(text ? ['', text] : []),
  ]);
}

function renderModal() {
  render([
    'Freebuff (fake TUI)',
    '',
    'Freebuff wants to start a live session for this task.',
    modal.text,
    'Esc: back to draft',
  ]);
}

function renderError(text) {
  errorScreen = text;
  render(['Freebuff (fake TUI)', '', text]);
}

function writeChatFiles() {
  fs.mkdirSync(activeChatDir, { recursive: true });
  const tmp = `${activeMessagesFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(messages), 'utf8');
  fs.renameSync(tmp, activeMessagesFile);
  const stat = fs.statSync(activeMessagesFile);
  const firstPrompt = messages.find((message) => message.variant === 'user')?.content ?? '';
  fs.writeFileSync(
    activeMetaFile,
    JSON.stringify({ messageCount: messages.length, firstPrompt: firstPrompt.slice(0, 100), messagesSize: stat.size, messagesMtimeMs: stat.mtimeMs }),
    'utf8',
  );
  fs.writeFileSync(activeRunStateFile, JSON.stringify({ output: { type: 'running' }, traceSessionId: 'fake' }), 'utf8');
}

function closeModalAndRenderReady() {
  modal = null;
  errorScreen = null;
  renderReady();
}

async function startTurn(prompt, modalKind) {
  running = true;
  errorScreen = null;
  modal = null;
  renderWorking();

  messages.push({ id: randomUUID(), variant: 'user', content: prompt, timestamp: new Date().toISOString() });
  writeChatFiles();

  if (modalKind === 'admission') confirmedOnce = true;

  if (scenario === 'rate-limit') {
    running = false;
    renderError('Error: session limit reached. Free mode is briefly at capacity.');
    return;
  }
  if (scenario === 'spend-limit') {
    running = false;
    renderError('FREEBUFF_TURN_SPEND_LIMIT_ERROR_CODE: turn spend limit reached');
    return;
  }
  if (scenario === 'dirty-composer') {
    running = false;
    renderError('Error: the input box is not empty and could not be cleared');
    return;
  }
  if (scenario === 'error-message') {
    running = false;
    messages.push({ id: randomUUID(), variant: 'error', content: 'Something went wrong in fake mode', timestamp: new Date().toISOString() });
    writeChatFiles();
    renderReady('Something went wrong in fake mode');
    return;
  }

  if (scenario === 'crash') {
    renderWorking('Partial output before crash');
    messages.push({ id: randomUUID(), variant: 'ai', content: 'Partial output before crash', blocks: [{ type: 'text', content: 'Partial output before crash' }], isComplete: false, timestamp: new Date().toISOString() });
    writeChatFiles();
    setTimeout(() => process.exit(1), 90);
    return;
  }

  const aiMessage = {
    id: randomUUID(),
    variant: 'ai',
    content: '',
    blocks: [{ type: 'text', content: '', textType: 'text' }],
    isComplete: false,
    timestamp: new Date().toISOString(),
  };
  messages.push(aiMessage);
  writeChatFiles();

  const reply = scenario === 'refusal' ? "I can't help with that request." : `Echo: ${prompt}`;

  if (scenario === 'hang' || scenario === 'ignore-cancel') {
    aiMessage.content = 'Working on it...';
    aiMessage.blocks = [{ type: 'text', content: 'Working on it...', textType: 'text' }];
    writeChatFiles();
    renderWorking('Working on it...');
    return;
  }

  const chunks = [];
  const chunkSize = Math.max(4, Math.ceil(reply.length / 3));
  for (let i = 0; i < reply.length; i += chunkSize) chunks.push(reply.slice(i, i + chunkSize));

  for (let index = 0; index < chunks.length; index += 1) {
    if (!running) return;
    await sleep(45);
    if (!running) return;
    aiMessage.content += chunks[index];
    aiMessage.blocks = [{ type: 'text', content: aiMessage.content, textType: 'text' }];
    if (index === chunks.length - 1) {
      aiMessage.isComplete = true;
      aiMessage.completionTime = new Date().toISOString();
    }
    writeChatFiles();
    renderWorking(aiMessage.content);
  }

  if (!running) return;
  running = false;
  renderReady(`Freebuff: ${reply}`);
}

function submitDraft() {
  if (running) return;
  if (errorScreen) {
    errorScreen = null;
    renderReady();
    return;
  }
  if (modal) {
    // Enter on a modal confirms it in the fake. The bridge only sends Enter
    // when its caller explicitly allowed confirmation.
    const prompt = draft;
    draft = '';
    void startTurn(prompt, modal.kind);
    return;
  }
  const prompt = draft;
  draft = '';
  if (prompt.trim() === '/exit' || prompt.trim() === '/quit' || prompt.trim() === '/q') {
    process.stdout.write('\x1b[2J\x1b[HGoodbye.\r\n');
    setTimeout(() => process.exit(0), 20);
    return;
  }
  if (scenario === 'admission' && !confirmedOnce) {
    modal = { kind: 'admission', text: 'Enter: confirm and send' };
    draft = prompt;
    renderModal();
    return;
  }
  if (scenario === 'retry' && !confirmedOnce) {
    modal = { kind: 'retry', text: 'Enter: retry' };
    draft = prompt;
    renderModal();
    return;
  }
  if (scenario === 'takeover') {
    modal = { kind: 'takeover', text: 'Enter: take over' };
    draft = prompt;
    renderModal();
    return;
  }
  if (scenario === 'unknown-confirm') {
    modal = { kind: 'unknown', text: 'Enter: open advanced settings' };
    draft = prompt;
    renderModal();
    return;
  }
  if (!prompt.trim()) {
    renderReady();
    return;
  }
  void startTurn(prompt, null);
}

function cancelRunning() {
  if (!running) return;
  running = false;
  // In the fake, a cancelled turn leaves its AI message incomplete forever.
  renderReady('Turn cancelled.');
}

function handleData(data) {
  let i = 0;
  while (i < data.length) {
    if (data.startsWith('\x1b[200~', i)) {
      inPaste = true;
      i += 6;
      continue;
    }
    if (data.startsWith('\x1b[201~', i)) {
      inPaste = false;
      i += 6;
      continue;
    }
    const char = data[i];
    if (inPaste) {
      draft += char;
      i += 1;
      continue;
    }
    if (char === '\x1b') {
      // Escape: dismiss modal/error; if already ready just redraw.
      if (modal) closeModalAndRenderReady();
      else if (errorScreen) {
        errorScreen = null;
        renderReady();
      }
      i += 1;
      continue;
    }
    if (char === '\x15') {
      // Ctrl-U clears the composer, but only when no modal is blocking input.
      if (!modal && !errorScreen) {
        draft = '';
        renderReady();
      }
      i += 1;
      continue;
    }
    if (char === '\x03') {
      if (scenario === 'ignore-cancel' && running) {
        // Simulate a hung CLI that ignores Ctrl-C; the bridge must terminate it after grace.
      } else if (running) cancelRunning();
      else if (modal) closeModalAndRenderReady();
      else {
        draft = '';
        renderReady();
      }
      i += 1;
      continue;
    }
    if (char === '\r' || char === '\n') {
      submitDraft();
      i += 1;
      continue;
    }
    if (char === '\x7f' || char === '\b') {
      draft = draft.slice(0, -1);
      if (!modal && !errorScreen) renderReady();
      i += 1;
      continue;
    }
    draft += char;
    i += 1;
  }
  if (!running && !modal && !errorScreen) renderReady();
}

function boot() {
  fs.mkdirSync(activeChatDir, { recursive: true });
  // A newer empty decoy dir exists at launch, proving the bridge ranks chats
  // by saved-file mtime instead of directory mtime.
  const decoyDir = path.join(chatsRoot, `${activeChatId}-decoy`);
  fs.mkdirSync(decoyDir, { recursive: true });
  fs.writeFileSync(path.join(decoyDir, 'log.jsonl'), 'decoy launch directory\n');
  fs.writeFileSync(path.join(activeChatDir, 'log.jsonl'), 'launch log\n');

  process.stdin.setRawMode?.(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', handleData);
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));

  render(['Freebuff (fake TUI)', 'Starting...']);

  const delay = scenario === 'slow-boot' ? 2_000 : Math.max(0, bootMs);
  setTimeout(() => {
    if (scenario === 'signed-out') {
      render(['Freebuff (fake TUI)', '', 'Freebuff Login', 'Press ENTER to login...']);
      return;
    }
    if (scenario === 'already-running') {
      render(['Freebuff (fake TUI)', '', 'Freebuff is already running.', 'Enter: take over', 'Esc: back to draft']);
      return;
    }
    renderReady();
  }, delay);
}

boot();
