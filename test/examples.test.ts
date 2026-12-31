import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLES = path.join(REPO_ROOT, 'examples');

function readExample(name: string): string {
  return fs.readFileSync(path.join(EXAMPLES, name), 'utf8');
}

/** Minimal JSONC support for the example: drop full-line `//` comments and trailing commas. */
function parseJsonc(text: string): unknown {
  const withoutLineComments = text
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
    .replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(withoutLineComments);
}

type TomlTables = Record<string, Record<string, unknown>>;

function stripTomlComment(line: string): string {
  let inString = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitTomlArrayItems(inner: string): string[] {
  const items: string[] = [];
  let start = 0;
  let inString = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  items.push(inner.slice(start));
  return items;
}

function parseTomlBasicString(raw: string, lineNo: number): string {
  const value = raw.trim();
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) throw new Error(`line ${lineNo}: invalid string`);
  const inner = value.slice(1, -1);
  let out = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === '"') throw new Error(`line ${lineNo}: invalid string`);
    if (ch === '\\') {
      const esc = inner[i + 1];
      if (esc === undefined) throw new Error(`line ${lineNo}: invalid string`);
      i += 1;
      switch (esc) {
        case 'b':
          out += '\b';
          break;
        case 't':
          out += '\t';
          break;
        case 'n':
          out += '\n';
          break;
        case 'f':
          out += '\f';
          break;
        case 'r':
          out += '\r';
          break;
        case '"':
          out += '"';
          break;
        case '\\':
          out += '\\';
          break;
        case 'u':
        case 'U': {
          const length = esc === 'u' ? 4 : 8;
          const hex = inner.slice(i + 1, i + 1 + length);
          if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) throw new Error(`line ${lineNo}: invalid escape \\${esc}${hex}`);
          const codePoint = parseInt(hex, 16);
          if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
            throw new Error(`line ${lineNo}: invalid unicode escape \\${esc}${hex}`);
          }
          out += String.fromCodePoint(codePoint);
          i += length;
          break;
        }
        default:
          throw new Error(`line ${lineNo}: invalid escape \\${esc}`);
      }
      continue;
    }
    if (ch.charCodeAt(0) < 0x20 && ch !== '\t') throw new Error(`line ${lineNo}: control character in string`);
    out += ch;
  }
  return out;
}

function parseTomlValue(raw: string, lineNo: number): unknown {
  const value = raw.trim();
  if (!value) throw new Error(`line ${lineNo}: missing value`);
  if (value.startsWith('"')) return parseTomlBasicString(value, lineNo);
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) throw new Error(`line ${lineNo}: unterminated array`);
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    const items = splitTomlArrayItems(inner).map((item) => item.trim());
    if (items.some((item) => item.length === 0)) throw new Error(`line ${lineNo}: empty array item`);
    return items.map((item) => parseTomlValue(item, lineNo));
  }
  if (value === 'true' || value === 'false') return value === 'true';
  if (/^[+-]?(?:0|[1-9]\d*)$/.test(value)) return Number(value);
  throw new Error(`line ${lineNo}: unsupported or invalid value ${JSON.stringify(value)}`);
}

/** Dependency-free parser for the TOML subset used by examples: tables, keys, strings, arrays, booleans, ints. */
function parseTomlSubset(text: string): TomlTables {
  const tables: TomlTables = {};
  const declaredKeys = new Set<string>();
  const declaredTables = new Set<string>();
  let currentTable: string | undefined;
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const lineNo = index + 1;
    const cleaned = stripTomlComment(rawLine).trim();
    if (!cleaned) continue;
    if (cleaned.startsWith('[')) {
      const match = /^\[([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\]$/.exec(cleaned);
      if (!match) throw new Error(`line ${lineNo}: invalid table header`);
      const table = match[1]!;
      if (declaredTables.has(table)) throw new Error(`line ${lineNo}: duplicate table [${table}]`);
      const segments = table.split('.');
      for (let length = 1; length <= segments.length; length += 1) {
        const prefix = segments.slice(0, length).join('.');
        if (declaredKeys.has(prefix)) throw new Error(`line ${lineNo}: table [${table}] conflicts with a key (${prefix})`);
      }
      declaredTables.add(table);
      tables[table] = {};
      currentTable = table;
      continue;
    }
    const assign = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(cleaned);
    if (!assign) throw new Error(`line ${lineNo}: invalid assignment`);
    if (!currentTable) throw new Error(`line ${lineNo}: assignment outside a table`);
    const fullKey = `${currentTable}.${assign[1]!}`;
    if (declaredKeys.has(fullKey) || declaredTables.has(fullKey)) throw new Error(`line ${lineNo}: duplicate key ${fullKey}`);
    declaredKeys.add(fullKey);
    tables[currentTable]![assign[1]!] = parseTomlValue(assign[2]!, lineNo);
  }
  return tables;
}

test('example MCP/ACP configs are valid and point at the expected bridge modes', () => {
  const claude = JSON.parse(readExample('claude-mcp.json')) as {
    mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
  };
  const claudeEntry = claude.mcpServers?.['freebuff-bridge'];
  assert.ok(claudeEntry, 'claude-mcp.json has mcpServers.freebuff-bridge');
  assert.equal(claudeEntry.command, '/absolute/path/to/freebuff-bridge');
  assert.deepEqual(claudeEntry.args, ['mcp']);
  assert.equal(claudeEntry.env?.FREEBUFF_BIN, '/absolute/path/to/freebuff');
  assert.equal(claudeEntry.env?.FREEBUFF_BRIDGE_WORKSPACE, '/absolute/path/to/workspace');

  const zed = JSON.parse(readExample('zed-agent-servers.json')) as {
    agent_servers?: Record<string, { type?: string; command?: string; args?: string[]; env?: Record<string, string> }>;
  };
  const zedEntry = zed.agent_servers?.['freebuff-bridge'];
  assert.ok(zedEntry, 'zed-agent-servers.json has agent_servers.freebuff-bridge');
  assert.equal(zedEntry.type, 'custom');
  assert.equal(zedEntry.command, '/absolute/path/to/freebuff-bridge');
  assert.deepEqual(zedEntry.args, ['acp']);
  assert.equal(zedEntry.env?.FREEBUFF_BIN, '/absolute/path/to/freebuff');

  const opencode = parseJsonc(readExample('opencode-mcp.jsonc')) as {
    $schema?: string;
    mcp?: { servers?: Record<string, { type?: string; command?: string[]; environment?: Record<string, string> }> };
  };
  assert.match(opencode.$schema ?? '', /^https:\/\//);
  const opencodeEntry = opencode.mcp?.servers?.['freebuff-bridge'];
  assert.ok(opencodeEntry, 'opencode-mcp.jsonc has mcp.servers.freebuff-bridge');
  assert.equal(opencodeEntry.type, 'local');
  assert.deepEqual(opencodeEntry.command, ['/absolute/path/to/freebuff-bridge', 'mcp']);
  assert.equal(opencodeEntry.environment?.FREEBUFF_BIN, '/absolute/path/to/freebuff');
  assert.equal(opencodeEntry.environment?.FREEBUFF_BRIDGE_WORKSPACE, '/absolute/path/to/workspace');

  const codexText = readExample('codex-config.toml');
  const codex = parseTomlSubset(codexText);
  const codexServer = codex['mcp_servers.freebuff-bridge'];
  assert.ok(codexServer, 'codex-config.toml has [mcp_servers.freebuff-bridge]');
  assert.equal(codexServer.command, '/absolute/path/to/freebuff-bridge');
  assert.deepEqual(codexServer.args, ['mcp']);
  assert.equal(codexServer.cwd, '/absolute/path/to/workspace');
  assert.equal(codexServer.startup_timeout_sec, 10);
  assert.equal(codexServer.tool_timeout_sec, 60);
  const codexEnv = codex['mcp_servers.freebuff-bridge.env'];
  assert.ok(codexEnv, 'codex-config.toml has [mcp_servers.freebuff-bridge.env]');
  assert.equal(codexEnv.FREEBUFF_BIN, '/absolute/path/to/freebuff');
  assert.equal(codexEnv.FREEBUFF_BRIDGE_WORKSPACE, '/absolute/path/to/workspace');
  assert.equal('args' in codexEnv, false, 'args stays under the server table, not .env');
  assert.equal('command' in codexEnv, false, 'command stays under the server table, not .env');
  assert.doesNotMatch(codexText, /trust-agents/);
});

test('TOML subset parser rejects invalid syntax, duplicate declarations and misplaced keys', () => {
  assert.deepEqual(parseTomlSubset('# comment\n[a.b]\nargs = ["mcp", "x#y"] # trailing\ncommand = "a\\"b\\u0041\\U0001F600"\nflag = true\ncount = 3\n'), {
    'a.b': { args: ['mcp', 'x#y'], command: 'a"bA😀', flag: true, count: 3 },
  });
  assert.throws(() => parseTomlSubset('args = ["mcp"]'), /assignment outside a table/);
  assert.throws(() => parseTomlSubset('[a]\nargs = "mcp"\nargs = ["x"]'), /duplicate key a\.args/);
  assert.throws(() => parseTomlSubset('[a]\nargs = ["mcp"]\n[a]\ncommand = "x"'), /duplicate table \[a\]/);
  assert.throws(() => parseTomlSubset('[a]\nargs = ["mcp"\n'), /unterminated array/);
  assert.throws(() => parseTomlSubset('[a]\nargs = [mcp]\n'), /unsupported or invalid value/);
  assert.throws(() => parseTomlSubset('[a]\nargs = ["mcp",]\n'), /empty array item/);
  assert.throws(() => parseTomlSubset('[a]\ncommand = "unterminated\n'), /invalid string/);
  assert.throws(() => parseTomlSubset('[a]\ncommand = "\\/absolute"\n'), /invalid escape \\\//);
  assert.throws(() => parseTomlSubset('[a]\ncommand = "\\q"\n'), /invalid escape \\q/);
  assert.throws(() => parseTomlSubset('[a]\nstartup_timeout_sec = 010\n'), /unsupported or invalid value/);
  assert.throws(() => parseTomlSubset('[a]\ncount = -01\n'), /unsupported or invalid value/);
  assert.throws(() => parseTomlSubset('[a\ncommand = "x"\n'), /invalid table header/);
  assert.throws(() => parseTomlSubset('[a]\njust words\n'), /invalid assignment/);
  assert.throws(() => parseTomlSubset('[a]\nb = 1\n[a.b]\n'), /conflicts with a key/);
  assert.throws(() => parseTomlSubset('[a]\ncommand = "x"\n[a.command.child]\nvalue = 1\n'), /conflicts with a key/);
});

test('example files exist, use placeholder paths, and contain no secret-shaped values', () => {
  const configFiles = ['claude-mcp.json', 'codex-config.toml', 'opencode-mcp.jsonc', 'zed-agent-servers.json'];
  const docFiles = ['README.md', 't3-local-acp.md'];
  // eslint-disable-next-line no-control-regex
  const secretPattern = /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
  for (const file of [...configFiles, ...docFiles]) {
    const text = readExample(file);
    assert.ok(text.trim().length > 0, `${file} is non-empty`);
    assert.doesNotMatch(text, secretPattern, `${file} contains no secret-shaped values`);
    assert.doesNotMatch(text, /\/home\/|\/Users\//, `${file} uses placeholder paths, not real home paths`);
  }
  for (const file of configFiles) {
    assert.match(readExample(file), /\/absolute\/path\/to\//, `${file} keeps /absolute/path/to placeholders`);
  }
  const readme = readExample('README.md');
  for (const file of configFiles) assert.ok(readme.includes(file), `examples/README.md references ${file}`);
  const t3 = readExample('t3-local-acp.md');
  assert.match(t3, /freebuff-bridge/);
  assert.match(t3, /acp/);
});
