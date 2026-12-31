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

  const codex = readExample('codex-config.toml');
  assert.match(codex, /^\[mcp_servers\.freebuff-bridge\]$/m);
  assert.match(codex, /^\[mcp_servers\.freebuff-bridge\.env\]$/m);
  assert.match(codex, /^command = "\/absolute\/path\/to\/freebuff-bridge"$/m);
  assert.match(codex, /^args = \["mcp"\]$/m);
  assert.match(codex, /^FREEBUFF_BIN = "\/absolute\/path\/to\/freebuff"$/m);
  assert.match(codex, /^FREEBUFF_BRIDGE_WORKSPACE = "\/absolute\/path\/to\/workspace"$/m);
  assert.doesNotMatch(codex, /trust-agents/);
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
