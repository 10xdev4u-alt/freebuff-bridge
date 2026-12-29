#!/usr/bin/env node
import { runAcpCommand } from './acp-server.js';
import { runMcpCommand } from './mcp-server.js';
import { VERSION } from './version.js';

const USAGE = `freebuff-bridge ${VERSION}

Usage:
  freebuff-bridge mcp       Serve MCP over stdio
  freebuff-bridge acp       Serve ACP v1 over stdio
  freebuff-bridge doctor    Check the local environment
  freebuff-bridge --help    Show this help
  freebuff-bridge --version Print the version

Environment:
  FREEBUFF_BIN                 Official Freebuff CLI executable
  FREEBUFF_CONFIG_DIR          Official CLI config dir (absolute)
  FREEBUFF_BRIDGE_WORKSPACE    Default workspace for MCP calls
  FREEBUFF_BRIDGE_TRUST_AGENTS Set to 1 to pass --trust-agents
  FREEBUFF_BRIDGE_DEBUG        Set to 1 for redacted stderr diagnostics
`;

export async function runCli(argv: string[]): Promise<number> {
  // `--stdio` is accepted as a harmless no-op for older host snippets.
  const args = argv.filter((arg) => arg !== '--stdio');
  const command = args[0];

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (command === 'mcp') {
    await runMcpCommand({ env: process.env });
    return 0;
  }
  if (command === 'acp') {
    await runAcpCommand({ env: process.env });
    return 0;
  }
  if (command === 'doctor') {
    process.stderr.write('freebuff-bridge: doctor is not wired in this build yet.\n');
    return 1;
  }
  process.stderr.write(`freebuff-bridge: unknown command "${command}". Run freebuff-bridge --help.\n`);
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`freebuff-bridge: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
