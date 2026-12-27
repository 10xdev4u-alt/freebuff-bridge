# MCP/ACP client integration map

**Issue:** [#2](https://github.com/10xdev4u-alt/freebuff-bridge/issues/2) — `[clients] Map MCP/ACP integration paths for T3 Code and peer hosts`
**Owner:** Pi · **Research date:** 2026-12-27 · **Status:** research deliverable, pre-alpha examples

This document maps how real MCP/ACP hosts consume a local agent bridge. It covers the primary host (T3 Code), Zed, Codex CLI, Claude Code, OpenCode, and the contract implications for `freebuff-bridge`. All paths in `examples/` use placeholders; no secrets or machine-specific paths are included.

**Status labels used below**

- **Verified locally** — we ran the command or inspected the artifact on this machine. Nothing in this research pass is in this category: we did not install or launch apps.
- **Documented** — read from the primary source listed, on 2026-12-27.
- **Inferred** — our reasoning about behavior the source does not state explicitly.

---

## 1. T3 Code (primary host)

T3 Code is an ACP **client**, not an MCP server. It runs an agent process over stdio and speaks ACP. `docs/user/providers-acp.md` is the authoritative UI/configuration source.

### 1.1 Registering a local ACP command

Current path (documented, 2026-12-27):

1. **Settings → Providers → Add provider → Set up manually → Run a local command**.
2. Enter the **command**, its **literal arguments (one per row — no shell expansion)**, and a display name. Example shape: command `freebuff-bridge`, args `acp` (or `mcp` for the MCP mode, if that build exposes it).
3. On mobile: **Add provider → Enter manually**, set **Agent source** to **Local command**.
4. Provide credentials through the instance's **Environment variables** (or sign in with the agent's auth flow). T3 stores credentials in the agent's own store; changing a shared login stops new threads for that agent while keeping history.

A private/non-registry agent is fully supported: the local command path does not require ACP Registry membership. Registry agents install under `<t3-home>/tools/<agent-id>/<version>/` with SHA-256 verification when provided; an **Executable override** can use a local binary instead.

Implications for our command: T3 does not expand shell syntax in `args`, so flags must be separate rows; `cwd` is chosen by T3 for the provider/session, so relative paths in our args are not a portable interface. Use absolute or `$HOME`-style placeholders in examples. stdout must stay clean (see §4).

Copy-paste setup: `examples/t3-local-acp.md`.

### 1.2 ACP version negotiation (v1 vs v2 preview)

Documented behavior (T3 docs, 2026-12-27):

- T3 Code negotiates **ACP v2 preview** when the agent supports it and **falls back to ACP v1 automatically**.
- For `claude-agent-acp`, set `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` in the instance environment overrides to force ACP v1.

Protocol facts from agentclientprotocol.com (fetched 2026-12-27):

- **v1 `initialize`**: request `protocolVersion: 1` plus `clientCapabilities` (`auth.terminal`, `fs.readTextFile`, `fs.writeTextFile`, `terminal`) and optional `clientInfo`; response returns the chosen integer `protocolVersion`, `agentCapabilities` (e.g. `loadSession`, `promptCapabilities`, `mcpCapabilities`), optional `agentInfo`, and `authMethods`. If the agent does not support the requested version it must answer with the latest it supports; if the client cannot use that version, it should close and tell the user. Missing/invalid params are `-32602`.
- **v2 `initialize`**: `protocolVersion: 2`, and v2 uses `capabilities`/`info` (not role-specific `clientCapabilities`/`agentCapabilities`) with `info` required. The agent selects the highest version ≤ requested, or rejects with `-32022` and structured `requested`/`supported` data. A v2-only agent rejects a v1 client; a v1-only agent can answer a v2 request with `protocolVersion: 1`, but **the v1 request lacks the v2 client capability fields, so fs/terminal support is lost on that connection** (ACP v2 migration doc). A client that needs them should reconnect with a v1 `initialize`.
- **v2 also removes the `modes` object from the `session/new` response**; modes/configuration move toward session config options. Do not assume `modes` exists on a v2 connection.
- **Gotcha for us:** a single bridge process cannot both "only v1" and "v2 with full fs/terminal" unless it implements the v2 shape and falls back cleanly. T3's documented automatic fallback is the recovery path; our server should answer `initialize` with the highest version it truly implements and include only capabilities it can honor.

**What our `initialize` should answer:** `protocolVersion` 2 if we implement v2's baseline, otherwise 1; `capabilities`/`agentCapabilities` reflecting only implemented features; `info` with name/version; `authMethods: []` unless we implement terminal/API-key auth. Advertising `loadSession` when we cannot replay history is worse than omitting it (clients must not call `session/load`). Advertising `promptCapabilities.image/audio/embeddedContext` we do not implement causes clients to send prompts we may fail to parse.

### 1.3 Session lifecycle T3 expects

ACP v1 (agentclientprotocol.com, fetched 2026-12-27):

| Step | Request | Required/expected result |
| --- | --- | --- |
| Initialize | `initialize` | Chosen protocol version + capabilities + `authMethods` |
| Create session | `session/new` with `cwd`, `mcpServers`, optional `systemPrompt`/`configOptions` | `sessionId` (v1 may also return `modes` and/or `configOptions`) |
| Resume | `session/load` (if `loadSession`) / `session/resume` (v2 capability) | Replay `session/update` notifications, then result |
| Prompt | `session/prompt` with `sessionId` + `prompt` content blocks | Eventually a result with `stopReason` |
| Update | Agent → client `session/update` notifications | Content chunks, tool calls, modes, commands, config, usage |
| Cancel | `session/cancel` notification | Agent should stop and answer the original `session/prompt` with `stopReason: "cancelled"` |
| Permission | Agent → client `session/request_permission` | Client returns an outcome (selected option or cancelled) |

Key details:

- **`session/new` params:** `cwd` and `mcpServers` are the baseline; v2 makes `mcpServers` optional. `mcpServers` entries are MCP server configs (command/args/env or URL/headers). If we do not support embedded MCP servers, accept and ignore the array (or fail explicitly with `-32602` only when the host requires them); T3 can supply its own MCP servers for the agent process.
- **`session/prompt` params:** `sessionId` and `prompt` (content blocks: text, image, audio, resource link/embedded). The request is long-running; it must not be answered until the turn ends. Cancellations arrive as a **notification**, not an error response; the agent must still return a normal response to `session/prompt` with `cancelled`.
- **`session/update` variants** (v1 schema, 2026-12-27): `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, `usage_update`, `notice`, and subagent/compaction variants. T3 renders text/tool/plan/commands from these.
- **`available_commands_update`** is how slash commands reach T3: agent sends `availableCommands` (name, description, input hint). T3 docs say agent slash commands appear under **Provider** in `/` and `$`-prefixed commands in the `$` skill menu. If we omit it, T3 shows no slash-command list — not a fatal error.
- **Modes/config options:** v1 can return `modes { currentModeId, availableModes: [{id,name,description}] }` in `session/new`, and support `session/set_mode`; `current_mode_update` reports changes. Modern v1 also supports `configOptions` + `session/set_config_option` (and `session/options` before a session exists). v2 has no `modes` in `session/new`; config options are the route.
- **What if we advertise no modes?** A mode selector may be absent or empty. T3 should still run prompts; mode-dependent tool/permission behavior is simply not offered. **Inferred:** an empty `availableModes` with a bogus `currentModeId` is the risky case — always return a valid current mode or omit `modes` entirely. Permissions are separate from modes; omitting modes does not disable `session/request_permission`.
- **Permissions:** `session/request_permission` is the agent asking the client to approve a tool/action. T3 maps the answer to the thread's permission mode (Supervised / Auto-accept edits / Auto / Full access; docs `permission-modes.md`). File reads/searches never wait for approval per T3 docs. Our bridge should forward tool-call permission requests with stable tool call IDs and option IDs, and treat client cancellation as "denied/cancelled", not success.
- **Auth:** `initialize` may return `authMethods` (terminal or other types); `session/new` may fail with `auth_required` until the client completes auth. T3 supports browser sign-in, terminal sign-in, and API keys via environment variables. MCP OAuth is handled by the agent's MCP client, not by T3 on our behalf.
- **Tokens/usage:** standard `PromptResponse.usage` counters produce per-turn token usage; cumulative session totals can inflate turns. Not required to connect, but useful.

### 1.4 Upstream interaction reports

Upstream Freebuff ACP design work is tracked in CodebuffAI/freebuff#1799; issue #2 also cites #1934 and an Orca comment. **Codex owns the Freebuff upstream protocol deep-dive (#1)**; this document records the T3 host behavior above and leaves Freebuff-specific CLI reports to that track. No Freebuff credentials or private endpoints were used.

---

## 2. Zed

Zed is an ACP **client** and can also host MCP servers. External agents run as separate processes speaking ACP over stdio.

Custom agent registration (`agent_servers` in Zed's settings file, written via Agent Settings → External Agents → Add Agent → Add Custom Agent; documented 2026-12-27):

```json
{
  "agent_servers": {
    "freebuff-bridge": {
      "type": "custom",
      "command": "/absolute/path/to/freebuff-bridge",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

- `type: "custom"` runs a command that speaks ACP. Registry agents use `"type": "registry"` and accept only `env` overrides instead of `command`/`args`.
- Both types accept `default_mode`, `default_config_options`, and `favorite_config_option_values` (keyed by option ID) for agents that support modes/options.
- If `opencode`/the binary is not on PATH, set `command` to the absolute path from `which`. Zed docs also note appending `--print-logs` to `args` for troubleshooting (for OpenCode specifically).
- Zed docs: external-agent threads do not apply Zed agent profiles/skills; model/provider/auth are usually owned by the agent; Zed MCP servers **may be forwarded over ACP** to the agent, and native MCP config may also be read by the agent. Tool permissions may be governed by Zed ACP/tool forwarding.
- Zed's own MCP server config is separate from `agent_servers`; use Zed's MCP settings for Zed-hosted MCP servers, and `agent_servers` for ACP agents.

Copy-paste config: `examples/zed-agent-servers.json`.

---

## 3. MCP clients

MCP is request/response JSON-RPC with tools, resources, and prompts. Current documented revision is **2026-07-28** (backward-compatible with older initialize-based revisions); stdio servers must never write logs/warnings to stdout, because stdout carries JSON-RPC. Use stderr for logs. Cancellation and progress are optional notifications.

### 3.1 Server configuration shapes

**Codex CLI** — `~/.codex/config.toml` (or a trusted project `.codex/config.toml`):

```toml
[mcp_servers.freebuff-bridge]
command = "/absolute/path/to/freebuff-bridge"
args = ["mcp"]
cwd = "/absolute/path/to/workspace"
startup_timeout_sec = 10
tool_timeout_sec = 60

[mcp_servers.freebuff-bridge.env]
FREEBUFF_BIN = "/absolute/path/to/freebuff"
FREEBUFF_BRIDGE_WORKSPACE = "/absolute/path/to/workspace"
```

- `command` is required for stdio; `args`, `env`, `env_vars`, `cwd`, `startup_timeout_sec`, `tool_timeout_sec`, `enabled`, `enabled_tools`, `disabled_tools`, and `default_tools_approval_mode` are supported per the config reference. `env_vars` forwards parent variables; secrets should use `env_vars`/`bearer_token_env_var` rather than literals where supported.
- Codex does not expand variables inside `config.toml`; name them (`env_vars`, `bearer_token_env_var`, `env_http_headers`) instead.
- `codex mcp add <name> -- <command> [args...]` and `codex mcp add --env KEY=value ...` are supported; `codex mcp list/get/remove` manage entries. Prefer editing the file for reviewable changes.

In these examples `command` is the bridge (`freebuff-bridge`); `FREEBUFF_BIN` points to the official Freebuff CLI (`freebuff`), which the bridge may invoke. Keep the two distinct.

**Claude Code** — project `.mcp.json` (or `~/.claude.json` for user scope; `claude mcp add-json` writes it):

```json
{
  "mcpServers": {
    "freebuff-bridge": {
      "command": "/absolute/path/to/freebuff-bridge",
      "args": ["mcp"],
      "env": {
        "FREEBUFF_BIN": "/absolute/path/to/freebuff",
        "FREEBUFF_BRIDGE_WORKSPACE": "/absolute/path/to/workspace"
      }
    }
  }
}
```

- `.mcp.json` entries need project approval on first use; `claude mcp list` shows pending/failed/connected status. `claude mcp add` / `claude mcp add-json` manage scopes (local/project/user). Claude Code passes `CLAUDE_PROJECT_DIR` to spawned stdio servers; use `${CLAUDE_PROJECT_DIR:-.}` if a path depends on it. Logs to stdout corrupt the protocol; stderr only.

**OpenCode** — `opencode.jsonc` (v2 shape; server names are under `mcp.servers`, not directly under `mcp`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "freebuff-bridge": {
        "type": "local",
        "command": ["/absolute/path/to/freebuff-bridge", "mcp"],
        "environment": {
          "FREEBUFF_BIN": "/absolute/path/to/freebuff",
          "FREEBUFF_BRIDGE_WORKSPACE": "/absolute/path/to/workspace"
        }
      }
    }
  }
}
```

Check the installed OpenCode version's schema; older builds used a different `mcp` key. `opencode mcp add` is the CLI alternative.

**T3 Code / Zed as MCP hosts:** T3's documented provider surface is ACP, not MCP servers (no MCP server registration documented in `providers-acp.md` as of 2026-12-27). Zed has native MCP settings in addition to external ACP agents; external agents may receive Zed MCP servers over ACP. Treat "T3 as an MCP host" as not documented until T3 source/docs say otherwise.

### 3.2 Long-running calls, cancellation, progress

- **Tool call:** client sends `tools/call` (with an optional `progressToken` in `_meta`); server responds with `content` and structured content where supported. Server may send `notifications/progress` with the same token; progress must increase and may include a human-readable `message`.
- **Cancellation:** client sends `notifications/cancelled` with the request id (and optional reason); server must stop processing and **must not send a response** for the cancelled request. Over stdio the notification is the signal; over Streamable HTTP, closing the response stream also cancels. Servers may ignore cancellation for non-cancellable work but should document that.
- **Timeouts:** clients impose startup/tool timeouts; a server that ignores cancellation can be killed, leaving partial state. The bridge should clean up child processes/PTYs on cancellation and on stdin close.
- **MCP vs ACP cancellation:** ACP's `session/cancel` cancels a prompt turn (the agent must return `stopReason: "cancelled"`). MCP's `notifications/cancelled` cancels one JSON-RPC request. Map both to the same underlying operation cancel; do not emit an error response for an ACP cancellation.

Copy-paste examples: `examples/codex-config.toml`, `examples/claude-mcp.json`, `examples/opencode-mcp.jsonc`. All use `freebuff-bridge mcp`.

---

## 4. Bridge contract implications (checklist for OpenCode)

### ACP (agent side)

**Required**

1. **Stdio purity:** speak newline-delimited JSON-RPC on stdout only. All logs, debug output, and warnings go to stderr. Never write partial/framed data to stdout. Exit cleanly on EOF/termination and kill child processes.
2. **`initialize`:** support v1 (protocolVersion 1) and, if implemented, v2 (2). Return the highest supported version ≤ request, with `capabilities`/`agentCapabilities` and `info` only for what is real. Include `authMethods: []` unless implemented. Implement `-32602` invalid params, `-32601` method not found, `-32002` server error, and `-32022` unsupported version (v2) with `requested`/`supported` data.
3. **`session/new`:** accept `cwd`, `mcpServers` (optional in v2), optional `systemPrompt`, `configOptions`, and legacy mode fields if present. Return a unique `sessionId`; v1 may return `modes` (valid `currentModeId` + `availableModes`) and/or `configOptions`; v2 should not depend on `modes`. Reject with `-32602` on unsupported/invalid params rather than silently ignoring security-relevant fields.
4. **`session/prompt`:** accept content blocks (text at minimum; image/audio/embedded resource if advertised). Stream `session/update` notifications (`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `usage_update`) as they happen. Return exactly one response with `stopReason` (`end_turn`, `max_tokens`, `max_output_tokens`, `refusal`, `error`, or `cancelled`).
5. **`session/cancel`:** notification only. Stop model/tool work as soon as possible, flush allowed updates, then respond to the pending `session/prompt` with `stopReason: "cancelled"`. Do not return a JSON-RPC error for cancellation.
6. **Permissions:** implement `session/request_permission` (or map to a client-supported equivalent) with stable tool-call IDs; return selected/cancelled outcomes. Never auto-approve destructive actions; bridge policy belongs in Freebuff's own approval flow.
7. **Commands/modes/options:** send `available_commands_update` with `/` commands and `$` skill commands as applicable; send `current_mode_update`/`config_option_update` when they change. If modes are unsupported, omit `modes` and do not send a bogus current mode.
8. **Errors:** JSON-RPC errors with numeric codes and `data` where useful. `auth_required` for auth blockers; method-not-found for unsupported methods. Do not leak secrets or paths in error messages beyond what the user needs.

**Must not / v0.1 risks**

- Do not claim `loadSession` unless we can replay history; T3 will otherwise attempt `session/load`.
- Do not advertise `promptCapabilities.image/audio/embeddedContext` unless we parse them; malformed content can fail the turn.
- Do not send notifications after the `session/prompt` response (the turn is over); cancellation may arrive after the response only if the client is buggy, but queued updates should be flushed before responding.
- Do not use ACP `session/cancel` semantics for MCP `notifications/cancelled`; they are different scopes.
- Do not require a `modes` object from clients; v2 removed it. Accept missing modes and fall back to config options/default mode.
- If we only implement v1, be prepared for T3 to negotiate v2 first and fall back; if we only implement v2, a v1-only client must be rejected cleanly (v1-only agents cannot speak v2 shapes; T3 has a fallback, but other clients may not).
- v0.1 scope that could break T3: claiming `loadSession`, returning empty/missing `modes` with a stale `currentModeId`, sending `available_commands_update` with malformed command IDs, treating permission denial as an error, or writing anything to stdout. These are the top five.

### MCP (server side)

1. **Stdio purity** (same rule): stdout = JSON-RPC only; stderr = logs. No LSP `Content-Length` framing; newline-delimited JSON-RPC.
2. **`initialize`:** answer the requested revision (2026-07-28 and legacy 2025 revisions as supported), return `capabilities` (tools at minimum; resources/prompts/logging only if implemented), `serverInfo`, and protocol version. Handle re-initialization/new sessions per the SDK's contract.
3. **`tools/list` / `tools/call`:** stable, namespaced tool names; return content blocks and structured content where supported. Implement `notifications/cancelled` for the request id (stop and do not respond), and `notifications/progress` when the client supplied a token. Enforce a maximum timeout even with progress.
4. **Long-running work:** either return promptly with progress, or use the MCP tasks extension where supported. Do not hold a tool call open indefinitely; clients time out and may kill the process.
5. **Cancellation cleanup:** terminate child processes/PTYs, remove temp files, and release workspaces on MCP cancellation, ACP `session/cancel`, process EOF, and SIGTERM/SIGINT. Make operations idempotent where they can be retried.
6. **Env/cwd:** honor `FREEBUFF_BIN`, `FREEBUFF_BRIDGE_WORKSPACE`, and the host-provided cwd. Do not rely on the caller's environment for secrets; use documented env vars and never log values. `env_vars`/forwarding behavior differs by host (Codex forwards by name; Claude/OpenCode use explicit maps).
7. **Auth:** MCP HTTP servers may need OAuth/bearer; the bridge should keep auth in the host/agent, not in logs. ACP auth uses the agent's own auth methods.
8. **Protocol version:** MCP clients negotiate; answer the version the client selected (or the latest supported ≤ request). Do not assume 2026-07-28 only; legacy clients exist.

**Cross-cutting:** one binary, two frontends (`acp`, `mcp`), same core runner and policy. `doctor` should print protocol versions, discovered binaries, env resolution, and stderr/log paths without secrets. Local stdio only by default; logs opt-in, bounded, redacted.

---

## 5. Compatibility matrix

Fetched 2026-12-27. No local launches were performed, so every row is **Documented** unless noted. "Config" points to the copy-paste example.

| Host | Protocol / role | Status | Config example | Caveats |
| --- | --- | --- | --- | --- |
| T3 Code | ACP client (v2 preview, v1 fallback) | Documented | `examples/t3-local-acp.md` | Local command args are literal, no shell expansion; v2 has no `modes`; automatic v1 fallback; models/commands/modes reported by agent; credentials per instance |
| Zed | ACP client for external agents; native MCP host | Documented | `examples/zed-agent-servers.json` | `agent_servers` custom = command/args/env; registry = `type:"registry"` + env only; external agents don't inherit Zed profiles/skills; MCP may be forwarded over ACP |
| Codex CLI | MCP stdio/HTTP client/server config | Documented | `examples/codex-config.toml` | `[mcp_servers.<id>]`; no `env` expansion, use `env_vars`/`bearer_token_env_var`; startup/tool timeouts; approvals per tool |
| Claude Code | MCP stdio/HTTP client | Documented | `examples/claude-mcp.json` | `.mcp.json` project approval; scopes local/project/user; stdout corruption breaks stdio; `CLAUDE_PROJECT_DIR`; long calls have idle timeouts |
| OpenCode | ACP client (`opencode acp`) and MCP host (`mcp.servers`) | Documented | `examples/opencode-mcp.jsonc` | v2 config nests servers under `mcp.servers`; older builds differ; `opencode acp` for ACP, `opencode mcp add` for MCP |
| JetBrains / VS Code / other ACP clients | ACP clients | Documented (general) | — | Support varies by version; use `agent_servers`/native equivalent or the ACP registry; verify per IDE |
| Freebuff bridge | ACP agent + MCP server | Planned (pre-alpha) | all examples | Must implement §4; v0.1 ACP fallback and MCP stdio only; no secrets in examples |

**Gap notes:** T3's MCP-host support is not documented; Zed/Codex/Claude/OpenCode MCP configs are for the bridge as an MCP server. ACP configs are for the bridge as an agent. A host can do both (OpenCode, Zed), but the bridge must choose the frontend explicitly (`acp` vs `mcp`) so a client cannot accidentally talk the wrong protocol.

---

## Sources (primary, fetched 2026-12-27)

- T3 Code `docs/user/providers-acp.md` — https://raw.githubusercontent.com/pingdotgg/t3code/main/docs/user/providers-acp.md
- T3 Code repo tree (`packages/effect-acp`, `apps/server/src/orchestration-v2/Adapters`, `apps/web/src/components/settings/AcpRegistrySearchStep.tsx`) — https://github.com/pingdotgg/t3code
- ACP v1 Initialization — https://agentclientprotocol.com/protocol/v1/initialization.md
- ACP v1 Session Setup — https://agentclientprotocol.com/protocol/v1/session-setup.md
- ACP v1 Prompt Turn — https://agentclientprotocol.com/protocol/v1/prompt-turn.md
- ACP v1 Session Modes — https://agentclientprotocol.com/protocol/v1/session-modes.md
- ACP v1 Session Config Options — https://agentclientprotocol.com/protocol/v1/session-config-options.md
- ACP v1 Cancellation — https://agentclientprotocol.com/protocol/v1/cancellation.md
- ACP v2 Initialization / Migration — https://agentclientprotocol.com/protocol/v2/initialization.md · https://agentclientprotocol.com/protocol/v2/migration.md
- MCP docs index — https://modelcontextprotocol.io/llms.txt
- MCP Build an MCP server (2026-07-28) — https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server.md
- MCP Cancellation — https://modelcontextprotocol.io/specification/2026-07-28/basic/utilities/cancellation.md
- MCP Progress — https://modelcontextprotocol.io/specification/2026-07-28/basic/utilities/progress.md
- Zed External Agents — https://zed.dev/docs/ai/external-agents · All Settings (`agent_servers`) — https://zed.dev/docs/reference/all-settings
- OpenCode ACP — https://opencode.ai/docs/cli/acp · MCP servers — https://opencode.ai/docs/mcp-servers
- OpenAI Codex MCP — https://developers.openai.com/codex/mcp · config reference — https://developers.openai.com/codex/config-file/config-reference
- Claude Code MCP — https://code.claude.com/docs/en/mcp
- Upstream Freebuff ACP design: CodebuffAI/freebuff#1799 (owned by Codex; not re-audited here).

**Verification note:** all claims above are Documented from the listed sources unless labeled Inferred. Nothing was executed against Freebuff or a live bridge in this pass. Run `freebuff-bridge doctor` and a one-turn ACP/MCP smoke test before v0.1 release; capture stderr separately to prove stdout purity.
