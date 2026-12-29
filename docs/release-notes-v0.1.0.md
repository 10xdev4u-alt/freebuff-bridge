# Freebuff Bridge v0.1.0 — Private preview

Released 2026-12-28 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (private) ·
[MIT License](../LICENSE)

One local bridge, two protocols: expose the official Freebuff CLI to MCP tools and ACP hosts such as
T3 Code and Zed without touching Freebuff credentials, backend endpoints, ads, quota, or approvals.

> Upstream `freebuff@0.2.39` has no `--acp` or headless mode ([#1799](https://github.com/CodebuffAI/freebuff/issues/1799)).
> This preview drives the installed, allowlisted CLI through a PTY. It does not bypass Freebuff's
> client gate and never reads credential files.

## Install (from source)

Requires Node.js 22+ and the official Freebuff CLI, signed in (`freebuff login`).

```sh
git clone https://github.com/10xdev4u-alt/freebuff-bridge.git
cd freebuff-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js doctor
```

Optional: `npm link` exposes `freebuff-bridge` on `PATH` (bin → `dist/cli.js`).

## Quick start

```sh
node dist/cli.js doctor [--json] [--probe]
node dist/cli.js mcp     # MCP over stdio: Codex CLI, Claude Code, OpenCode, ...
node dist/cli.js acp     # ACP v1 over stdio: T3 Code, Zed, ...
```

- **T3 Code**: Settings → Providers → Add provider → Set up manually → Run a local command.
  Command = absolute path to `freebuff-bridge`; Arguments = `acp` (one literal row); env
  `FREEBUFF_BIN=/absolute/path/to/freebuff`. Full guide: [docs/acp.md](../docs/acp.md).
- **MCP clients**: copy from [examples/](../examples/) — [Codex](../examples/codex-config.toml),
  [Claude Code](../examples/claude-mcp.json), [OpenCode](../examples/opencode-mcp.jsonc).
- **Zed ACP**: [examples/zed-agent-servers.json](../examples/zed-agent-servers.json).
- **MCP tools**: `freebuff_status`, `freebuff_run`, `freebuff_start`, `freebuff_turn`,
  `freebuff_cancel`, `freebuff_sessions`. Details: [docs/mcp.md](../docs/mcp.md).
- **ACP methods**: `initialize`, `session/new`, `session/prompt`, `session/cancel`, `session/close`.
  Admission/retry prompts are requested through `session/request_permission`; takeover/unknown
  prompts always fail closed. Details: [docs/acp.md](../docs/acp.md).

## Safety posture

- Never reads, copies, pools, or replays Freebuff credentials or device-signing material.
- Never calls Freebuff HTTP/WebSocket endpoints or imitates official client identity.
- Login, ads, quota, and approvals stay Freebuff's. Unrecognized `Enter:` prompts fail closed.
- Local stdio only; no telemetry; logs go to stderr only and are redacted.
- Optional workspace allowlist: `FREEBUFF_BRIDGE_ALLOWED_ROOTS`.
- Threat model: [docs/security/threat-model.md](../docs/security/threat-model.md).

## Verification at release

- 86 automated tests on Node 26.12.0 (85 in Pi's clean room at `6184304`, plus the atomic
  session-cap burst test): fake TUI fixture, PTY lifecycle/error modes, bridge retention, doctor/CLI,
  MCP e2e with the official client, ACP e2e with the official client.
- Official MCP SDK 2.6.0 and ACP SDK 2.16.1; Node 22+ ESM; TypeScript strict.
- `npm pack --dry-run`: 53 files — only `dist/` plus `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`, and `package.json`.
- Independent clean-room verification: [docs/verification/v0.1.0-independent.md](../docs/verification/v0.1.0-independent.md).
- Adversarial review: 13 findings across core/MCP/ACP, all resolved or explicitly documented — see
  [threat model §7](../docs/security/threat-model.md).
- Hosted GitHub Actions runs were blocked at release time by the account billing limit; the CI
  workflow is committed and the same steps pass locally. Details: [docs/ci.md](../docs/ci.md).

## Known limits and what is not verified

- **No live signed-in Freebuff turn was recorded** in this environment; tests use the deterministic
  fake CLI. Maintainers with a signed-in official CLI should follow
  [docs/runbooks/live-smoke.md](../docs/runbooks/live-smoke.md).
- Model/reasoning selection is out of scope; the user's saved/default Freebuff model is used.
- ACP v1 only; T3 Code's v2-preview probe receives `protocolVersion: 1` and relies on host fallback.
- No tool-call cards, host MCP server forwarding, images/audio/embedded context, slash-command
  updates, Desktop backend, or session history replay.
- The official CLI's `basename(cwd)` chat namespace means concurrent projects with the same directory
  basename can share chat storage; use distinct basenames for concurrent sessions.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [Architecture](../docs/architecture.md) · [CLI](../docs/cli.md) ·
  [MCP](../docs/mcp.md) · [ACP](../docs/acp.md) · [Threat model](../docs/security/threat-model.md) ·
  [CI](../docs/ci.md) · [Live smoke runbook](../docs/runbooks/live-smoke.md) ·
  [Research](../docs/research/README.md) · [Changelog](../CHANGELOG.md)
