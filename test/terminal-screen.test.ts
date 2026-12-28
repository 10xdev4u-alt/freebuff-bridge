import assert from 'node:assert/strict';
import { test } from 'node:test';

import { stripAnsi, TerminalScreen } from '../src/terminal-screen.js';

test('renders plain text, carriage returns, backspaces, and line feeds', () => {
  const screen = new TerminalScreen(6, 40);
  screen.write('hello\rH');
  assert.equal(screen.text().split('\n')[0], 'Hello');
  screen.write('\r\nworld\x08\x08\x08X');
  assert.equal(screen.text(), 'Hello\nwoXld');
});

test('tracks cursor addressing, erase line, and clear screen', () => {
  const screen = new TerminalScreen(6, 40);
  screen.write('\x1b[2;3Habc\x1b[1;1Htop');
  assert.equal(screen.text().split('\n')[0], 'top');
  assert.equal(screen.text().split('\n')[1], '  abc');
  screen.write('\x1b[2;1H\x1b[2Ksecond');
  assert.equal(screen.text(), 'top\nsecond');
  screen.write('\x1b[2J\x1b[Hfresh');
  assert.equal(screen.text(), 'fresh');
});

test('ignores colors, OSC hyperlinks, and cursor visibility sequences', () => {
  const screen = new TerminalScreen(5, 60);
  screen.write('\x1b[?25l\x1b[32mReady\x1b[0m \x1b]8;;https://example.com\x07link\x1b]8;;\x07 \x1b[?25hfor history');
  assert.equal(screen.text(), 'Ready link for history');
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m'), 'red');
});

test('alternate screen switch clears the visible surface', () => {
  const screen = new TerminalScreen(5, 30);
  screen.write('old shell output');
  screen.write('\x1b[?1049h\x1b[Hchat screen');
  assert.equal(screen.text(), 'chat screen');
});

test('scrolling at the bottom keeps the newest line visible', () => {
  const screen = new TerminalScreen(4, 30);
  screen.write('one\r\ntwo\r\nthree\r\nfour\r\nfive');
  assert.equal(screen.text(), 'two\nthree\nfour\nfive');
});

test('a redraw replaces old text instead of polluting the pane snapshot', () => {
  const screen = new TerminalScreen(5, 40);
  screen.write('Enter: confirm and send');
  screen.write('\x1b[2J\x1b[Hfor history');
  assert.equal(screen.text(), 'for history');
});
