# MCP server

`freebuff-bridge mcp` serves the Model Context Protocol over stdio. The process is local, reads
JSON-RPC on stdin, writes protocol messages on stdout, and sends diagnostics to stderr only.

The bridge uses the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.6.0), which
serves both the 2026-07-28 protocol revision and legacy 2025-era clients from the same tool
definitions.

## Client setup

Copy the relevant file from [`examples/`](../examples/):

| Host | Example | Notes |
| --- | --- | --- |
| Codex CLI | [`examples/codex-config.toml`](../examples/codex-config.toml) | `[mcp_servers.freebuff-bridge]`; add a longer `tool_timeout_sec` for real tasks (e.g. 600). |
| Claude Code | [`examples/claude-mcp.json`](../examples/claude-mcp.json) | Project `.mcp.json`; approve the server on first use. |
| OpenCode | [`examples/opencode-mcp.jsonc`](../examples/opencode-mcp.jsonc) | `mcp.servers` entry. |

`FREEBUFF_BIN` is the **official Freebuff CLI** executable; `command` is the bridge. Keep them
distinct. Set `FREEBUFF_BRIDGE_WORKSPACE` to the default project directory for `freebuff_run` calls
that omit `cwd`.

## Tools

| Tool | Behavior hints | Description |
| --- | --- | --- |
| `freebuff_status` | read-only, idempotent | Bridge version, resolved CLI path/source, config dir, default workspace, session counts, and honest capabilities. Never prints credentials or environment values. |
| `freebuff_run` | destructive, open-world | Run one prompt and wait for the reply. Without `sessionId` a fresh PTY session is created and closed afterwards; with `sessionId` an existing session is reused. Supports `cwd`, `timeoutSeconds` (1–3600), `confirmAdmission`. |
| `freebuff_start` | destructive, open-world | Start a turn and return `turnId` + `sessionId` immediately. Poll with `freebuff_turn`; cancel with `freebuff_cancel`. |
| `freebuff_turn` | read-only, idempotent | Return turn status, reply (when finished), error code/message, and paginated events (`afterSequence` → `nextSequence`). |
| `freebuff_cancel` | idempotent | Cancel a turn by `turnId` or a session's active turn by `sessionId`. `closeSession: true` also reaps the PTY. |
| `freebuff_sessions` | read-only, idempotent | List bridge-owned sessions with workspace, status, PID, timestamps, and active turn id. |

`freebuff_run` and `freebuff_start` can edit files and run commands in the workspace through
Freebuff. Clients should treat them as destructive and open-world (Freebuff models may use the web
and connected tools).

## Responses

Every tool returns text content for humans/LLMs plus `structuredContent` for programs:

```json
{
  "ok": true,
  "turnId": "…",
  "sessionId": "…",
  "status": "completed",
  "reply": "…",
  "cwd": "/path/to/workspace",
  "ephemeral": true
}
```

Failures return `isError: true` with a classified error:

```json
{
  "ok": false,
  "error": {
    "code": "needs_user_confirmation",
    "message": "Freebuff needs explicit confirmation before sending: \"Enter: confirm and send\"…",
    "recoverable": false,
    "details": { "kind": "admission" }
  }
}
```

Stable codes are defined in `src/types.ts` and explained in [architecture.md](architecture.md#error-codes).

## Output schemas

All six tools advertise a JSON Schema `outputSchema` (an object schema generated from the Zod
definitions in `src/mcp-server.ts`) in `tools/list`, and the MCP SDK validates successful
`structuredContent` against the advertised schema on every call:

| Tool | Required `structuredContent` fields |
| --- | --- |
| `freebuff_status` | `ok`, `bridge`, `platform`, `workspace`, `binary`, `sessions`, `capabilities` |
| `freebuff_run` | `ok`, `turnId`, `sessionId`, `status`, `reply`, `cwd`, `ephemeral` |
| `freebuff_start` | `ok`, `turnId`, `sessionId`, `cwd`, `status` (`running`) |
| `freebuff_turn` | `ok`, `turnId`, `sessionId`, `cwd`, `status`, `createdAt`, `events`, `nextSequence` |
| `freebuff_cancel` | `ok`, `cancelled`, `closed` |
| `freebuff_sessions` | `ok`, `sessions` |

Optional and nested fields (`code`, `message`, `confirmation`, `conversationId`, `finishedAt`,
`reply`, `turnId`, `sessionId`, `status`, `pid`, `activeTurnId`, `configDir`, event fields, and
session/status objects) are constrained in the advertised schema (enums for turn statuses, event
types, confirmation kinds and bridge error codes). Failed tool calls return `isError: true` (the
classified error envelope above or a failed-turn payload for `freebuff_run`) and are exempt from
`outputSchema` validation by the MCP SDK; they keep the shapes documented under Responses.

## Progress, cancellation, and timeouts

- When the client sends a `progressToken`, `freebuff_run` emits `notifications/progress` for the
  turn start, confirmation prompts, and assistant text deltas. Progress counters increase
  monotonically. Progress is best-effort and does not replace `freebuff_turn` polling for
  `freebuff_start`.
- If the client cancels a `freebuff_run` request (`notifications/cancelled` / aborted signal), the
  bridge cancels the Freebuff turn and closes an ephemeral session. Cancelled requests receive no
  response, per MCP.
- `timeoutSeconds` bounds a turn (default 300 s). On timeout Freebuff is cancelled; the tool returns
  a `timeout` outcome with any partial reply.

## Admission confirmation (`confirmAdmission`)

Freebuff's first send can show `Enter: confirm and send` (or `Enter: retry`). Pressing Enter admits a
live Freebuff session and may consume account quota. By default the bridge **never** presses Enter:
the tool fails with `needs_user_confirmation` and includes the exact prompt text.

Set `confirmAdmission: true` only when the user explicitly approved starting/admitting the session.
The bridge then presses Enter once per confirmation (at most twice), and never confirms:

- `Enter: take over` → always `session_takeover_required`
- any unrecognized `Enter: …` prompt → always `unknown_confirmation`

## Sessions and cleanup

- `freebuff_run` with no `sessionId` is ephemeral: the PTY is closed when the turn settles.
- `freebuff_start` sessions stay alive for follow-up turns. Idle sessions are pruned after 15
  minutes (configurable in the `Bridge` API) or when 16 sessions are exceeded. Use
  `freebuff_cancel({ sessionId, closeSession: true })` to release one explicitly.
- When the MCP connection closes (stdin EOF) or the process receives SIGINT/SIGTERM, the bridge
  aborts active turns and closes every PTY child.

## Not supported

- Model or reasoning selection — Freebuff uses the user's saved/default model.
- Passing host MCP servers through to Freebuff.
- Image/audio prompts.
- Desktop backend.
- Host loops or unattended confirmation of ads/spend/takeover prompts.
