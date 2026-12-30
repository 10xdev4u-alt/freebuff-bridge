# ACP agent

`freebuff-bridge acp` serves the [Agent Client Protocol](https://agentclientprotocol.com) v1 over
stdio. Hosts such as **T3 Code** and **Zed** spawn it as a local agent subprocess, create sessions
with their workspace `cwd`, and stream Freebuff replies back into the editor's thread UI.

The agent uses the official `@agentclientprotocol/sdk` 2.16.1 stable v1 entrypoint. stdout carries
newline-delimited JSON-RPC only; diagnostics go to stderr.

## T3 Code setup

T3 Code supports a **Local ACP command** without ACP Registry membership:

1. Open **Settings → Providers → Add provider → Set up manually → Run a local command**.
2. **Display name:** `Freebuff Bridge (pre-alpha)`.
3. **Command:** absolute path to the installed `freebuff-bridge` binary (for example the output of
   `which freebuff-bridge`). Do not point this at Freebuff itself.
4. **Arguments** (literal, one per row, no shell expansion):
   - `acp`
5. **Environment variables** (per instance):
   - `FREEBUFF_BIN=/absolute/path/to/freebuff` (the official CLI; optional if it is on `PATH` or in
     the native config location)
6. Save, add a thread or provider instance, and send a prompt.

T3's Settings → Providers screen also shows an **Executable override** for registry agents; that is
not needed for the Local command path.

### Version negotiation (v1 vs v2 preview)

T3 negotiates ACP v2 preview when an agent supports it and falls back to v1. This bridge is **v1
only**:

- `initialize` answers `protocolVersion: 1` (even when the client's request carries
  `protocolVersion: 2`), with v1 `agentCapabilities`, `agentInfo`, and `authMethods: []`.
- A v2-shaped probe therefore receives v1 and must reconnect using v1. This is verified in
  `test/acp-server.test.ts` with a raw v2-shaped `initialize` message; T3's documented fallback is
  the recovery path.
- v2-only hosts that do not fall back are not supported.

### Zed setup

```json
{
  "agent_servers": {
    "freebuff-bridge": {
      "type": "custom",
      "command": "/absolute/path/to/freebuff-bridge",
      "args": ["acp"],
      "env": {
        "FREEBUFF_BIN": "/absolute/path/to/freebuff"
      }
    }
  }
}
```

See [`examples/zed-agent-servers.json`](../examples/zed-agent-servers.json) and
[`examples/t3-local-acp.md`](../examples/t3-local-acp.md).

## Protocol surface (v1)

| Method | Kind | Behavior |
| --- | --- | --- |
| `initialize` | request | Returns `protocolVersion: 1`, `agentInfo {name: "freebuff-bridge", title, version}`, `authMethods: []`, and only real capabilities: `loadSession: false`, `promptCapabilities {image:false, audio:false, embeddedContext:false}`, `mcpCapabilities {http:false, sse:false}`. |
| `session/new` | request | Requires an **absolute** `cwd` that is an existing directory. Starts the official Freebuff CLI in a PTY for that workspace and returns `{sessionId}`. `modes` and `configOptions` are omitted (no bogus mode ids). Host `mcpServers` are accepted for compatibility but **not forwarded** by the bridge. |
| `session/prompt` | request | Accepts `text` and `resource_link` content blocks; rejects images, audio, and embedded resources with `-32602`. Streams `session/update` → `agent_message_chunk` notifications as chat text grows, then returns one `PromptResponse`. |
| `session/cancel` | notification | Cancels the session's active turn (Ctrl-C to Freebuff). The pending `session/prompt` resolves with `stopReason: "cancelled"`. Never sends a JSON-RPC error for cancellation. |
| `session/close` | request | Cancels any active turn, reaps the Freebuff PTY, forgets the session, and returns `{}`. Idempotent for unknown session ids. |

Not implemented (and not advertised): `authenticate` (CLI login is the auth), `session/load`,
`session/list`, `session/set_mode`, `session/set_config_option`, `available_commands_update`,
`session/request_permission` from Freebuff's own tools, host MCP server forwarding, image/audio/
embedded context prompts, and Freebuff model/reasoning pickers.

## Prompt results

| Freebuff outcome | ACP response |
| --- | --- |
| Completed | Deltas already sent as `agent_message_chunk`; response `{stopReason: "end_turn"}`. |
| Cancelled via `session/cancel`, `$/cancel_request`, or client abort | `{stopReason: "cancelled"}`. |
| Explicit Freebuff refusal | If no text was streamed yet, one `agent_message_chunk` with the refusal copy; response `{stopReason: "refusal"}`. |
| Any other failure (`signed_out`, `rate_limited`, `spend_limit`, `needs_user_confirmation`, `session_takeover_required`, `unknown_confirmation`, `composer_not_empty`, `crash`, `timeout`, `turn_failed`, …) | JSON-RPC error from `RequestError.internalError` whose `data` contains `{code, status, message?, confirmation?}` and whose message starts with `Freebuff <status> (<code>):`. Quota/signed-out conditions remain distinguishable by `data.code`. |

Notifications for a prompt are queued and flushed **before** the `session/prompt` response; no
updates are sent after the response. One active prompt per session: a second `session/prompt` while
one is running is rejected with `data.code: "turn_in_progress"`.

## Admission confirmation via ACP permissions

Freebuff's first send can show `Enter: confirm and send` or `Enter: retry`. The ACP agent surfaces
these as **`session/request_permission`** requests to the host instead of pressing Enter on its own:

- `toolCall`: `{toolCallId: "freebuff-confirm-<uuid>", title: "Confirm Freebuff session admission" | "Retry Freebuff session admission", kind: "execute", status: "pending", rawInput: {kind, text}}`.
- `options`:
  - `allow-once` (`allow_once`) — "Confirm once — Enter: confirm and send" → bridge presses Enter once.
  - `reject-once` (`reject_once`) — decline → bridge sends Esc + Ctrl-U and the prompt fails with
    `data.code: "needs_user_confirmation"` and `data.confirmation {kind, text}`.
- A cancelled outcome, a permission request error, or a host that does not implement permission
  requests is treated as **declined**. The bridge never auto-approves.
- `Enter: take over` and unknown `Enter:` prompts never reach `session/request_permission`; they fail
  closed with `session_takeover_required` / `unknown_confirmation`.

If no permission UI is available in the host, a user can complete Freebuff's first-run admission
once in a terminal with the official CLI, then retry.

## Auth and login

`initialize` returns `authMethods: []`. Freebuff's own CLI login is the only auth path: run
`freebuff login` (or sign in through the TUI) before starting a session. A signed-out CLI produces a
`session/new` error with `data.code: "signed_out"`; the bridge never presses Enter on the login gate
and never reads credential files.

## Lifecycle and cleanup

- One Freebuff PTY child per ACP session. ACP owns session lifetime: idle pruning is disabled, so an
  idle thread stays usable until the host sends `session/close`, the connection closes, or the bridge
  process receives SIGINT/SIGTERM.
- Closing stdin (EOF), `session/close`, SIGINT, and SIGTERM abort active turns, close every session,
  and reap PTY children. The process exits once the ACP connection closes and all children are gone.

## Environment

| Variable | Use |
| --- | --- |
| `FREEBUFF_BIN` | Official Freebuff CLI executable (preferred). |
| `FREEBUFF_CLI_PATH` | Legacy alias. |
| `FREEBUFF_CONFIG_DIR` | Official CLI config dir (absolute); use a temp dir in tests only. |
| `FREEBUFF_BRIDGE_TRUST_AGENTS=1` | Pass `--trust-agents` to the CLI. Off by default. |
| `FREEBUFF_BRIDGE_DEBUG=1` | Redacted diagnostics on stderr. |

The session workspace comes from `session/new`'s `cwd`, not from `FREEBUFF_BRIDGE_WORKSPACE`.

## Manual smoke check

The repo's ACP e2e tests spawn the built CLI with the fake TUI and drive it with the official ACP
client SDK (`test/acp-server.test.ts`): v1 handshake, raw v2 probe/fallback, session/new, streaming
prompt, second turn, close/idempotency, cancel, permission allow/decline, refusal, invalid params,
and signed-out handling. No live T3 Code or signed-in Freebuff turn is verified in CI; use
[runbooks/live-smoke.md](runbooks/live-smoke.md) for the signed-in manual pass.

## Limits

- ACP v1 only; no native `freebuff --acp` (not shipped in `freebuff@0.2.39`).
- No model or reasoning picker. Freebuff uses the user's saved/default model.
- No tool-call cards for Freebuff's internal tools; only assistant text deltas are forwarded.
- No host MCP servers, images, audio, embedded context, slash-command list, or session history
  replay.
- JSON-RPC error responses for failed turns mean hosts may classify limits/auth failures using
  `data.code`; UI wording depends on the host.
