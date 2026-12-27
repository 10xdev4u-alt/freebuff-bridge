# Examples — pre-alpha

All examples use placeholder paths (`/absolute/path/to/...`) and the planned command
`freebuff-bridge`. They are **pre-alpha**, not verified against a live T3 build or a
real Freebuff CLI in this research pass. No secrets are included; set credentials through
each host's environment/secret mechanism, never by editing these files.

| File | Host / frontend |
| --- | --- |
| `t3-local-acp.md` | T3 Code local ACP command (setup steps + smoke check) |
| `zed-agent-servers.json` | Zed `agent_servers` (ACP) |
| `codex-config.toml` | Codex CLI MCP server (`[mcp_servers.*]`) |
| `claude-mcp.json` | Claude Code `.mcp.json` (`mcpServers`) |
| `opencode-mcp.jsonc` | OpenCode MCP (`mcp.servers`, v2 shape) |

Planned commands: `freebuff-bridge mcp`, `freebuff-bridge acp`, `freebuff-bridge doctor`.

The `command` is the bridge (`freebuff-bridge`); `FREEBUFF_BIN` points to the
official Freebuff CLI (`freebuff`), which the bridge may invoke. Keep those two
distinct; do not point `FREEBUFF_BIN` at the bridge itself.

T3 Code's local-command UI takes literal arguments (one per row, no shell expansion).
Codex uses `env_vars`/`bearer_token_env_var` rather than expanding variables in
`config.toml`. Claude/OpenCode use explicit env maps. Always keep stdout free of logs:
it carries JSON-RPC.
