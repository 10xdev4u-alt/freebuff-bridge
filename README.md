# Freebuff Bridge

[![CI](https://github.com/10xdev4u-alt/freebuff-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/10xdev4u-alt/freebuff-bridge/actions/workflows/ci.yml)

**One local bridge, two protocols.** Expose the official [Freebuff](https://freebuff.com) CLI to
MCP tools and ACP hosts such as [T3 Code](https://t3.codes) and Zed — without touching Freebuff's
credentials, ads, session limits, or backend endpoints.

> **Status: pre-alpha / research + build in progress.** The upstream CLI has no official `--acp`
> or headless mode as of `freebuff@0.2.39` ([upstream #1799](https://github.com/CodebuffAI/freebuff/issues/1799)).
> This project is being built issue-first in the open inside a private repo; nothing here is
> published yet.

## Why

Freebuff is a free, ad-supported coding agent with 1M+ users, but it can only be driven through its
own TUI/Desktop/Web surfaces. Hosts like T3 Code, Zed, Codex, Claude Code, and OpenCode speak
[MCP](https://modelcontextprotocol.io) for tools and [ACP](https://agentclientprotocol.com) for
agent sessions. Freebuff's backend refuses third-party clients that call it directly, with a strike
against the account. So the only honest bridge is one that **drives the official CLI as-is**.

Freebuff Bridge is that bridge:

- **ACP agent (`freebuff-bridge acp`)** — ACP v1 over stdio for hosts such as T3 Code and Zed.
- **MCP server (`freebuff-bridge mcp`)** — tools for MCP clients to run, inspect, and cancel
  Freebuff tasks in a workspace.
- **One core engine** — both frontends share one PTY-backed session runner, one event stream, and
  one policy layer.
- **Diagnostics (`freebuff-bridge doctor`)** — verify the CLI, auth presence, terminal readiness,
  and client wiring without printing secrets.

## Non-negotiables

1. **No credential access.** Never read, copy, pool, or replay Freebuff tokens or device signing.
2. **No backend impersonation.** Never call Freebuff's private endpoints or imitate its client
   allowlist. The official CLI stays the only network client.
3. **No gate bypass.** Login, ads, quota, and approvals remain Freebuff's. Signed-out or limited
   accounts fail with a clear, truthful message.
4. **Local and observable.** Stdio transports bind nothing; logs are opt-in, bounded, and redacted.
5. **Truthful docs.** We distinguish verified behavior from upstream design proposals.

## Commands (v0.1.0 private preview)

```sh
freebuff-bridge doctor [--json] [--probe]   # read-only environment diagnostics
freebuff-bridge mcp                         # MCP server over stdio
freebuff-bridge acp                         # ACP v1 agent over stdio
```

Client setup and behavior are documented in [docs/cli.md](docs/cli.md), [docs/mcp.md](docs/mcp.md),
[docs/acp.md](docs/acp.md), and [examples/](examples/). The maintainer live-smoke procedure is in
[docs/runbooks/live-smoke.md](docs/runbooks/live-smoke.md).

See [TEAM.md](TEAM.md) for the crew building this and [AGENTS.md](AGENTS.md) for the issue → branch
→ PR → review → merge workflow every change follows.

## Research and security

- [docs/research/](docs/research/) — upstream protocol, client integration, and landscape notes.
- [docs/architecture.md](docs/architecture.md) — trust boundary, session runner, events, errors.
- [docs/security/threat-model.md](docs/security/threat-model.md) — assets, threats, mitigations, and
  adversarial review register.

## License

MIT © 2026 10xdev4u-alt. Freebuff is a trademark of its owners; this is an independent community
bridge, not affiliated with or endorsed by CodebuffAI.
