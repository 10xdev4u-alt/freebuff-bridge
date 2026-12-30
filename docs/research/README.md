# Research index

Three parallel deep dives feed the Freebuff Bridge design. Each lands through its own issue and PR.

| Document | Owner | Issue | Question |
| --- | --- | --- | --- |
| [upstream-protocol.md](upstream-protocol.md) | Codex | #1 | What does the official Freebuff CLI accept and emit today, how does its TUI/chat state work, and what is the real status of in-tree ACP? |
| [client-integration.md](client-integration.md) | Pi | #2 | How do T3 Code, Zed, Codex, Claude Code, OpenCode, and other hosts configure MCP and ACP, and what will work on day one? |
| [landscape.md](landscape.md) | Capy | #3 | What already exists on GitHub, GitLab, and the web, what gaps remain, and what must we not copy or break? |
| [appimage-0.0.213.md](appimage-0.0.213.md) | Codex | #26 | How is the Freebuff Desktop 0.0.213 AppImage built, what guards its `/api/*` routes, and what MCP/ACP surfaces exist? |
| [appimage-change-tracking.md](appimage-change-tracking.md) | Codex | #47 | How do you read `appimage diff` results between Desktop builds — which changes are build noise vs meaningful signal? |

Ground rules: cite primary sources, separate verified from reported and inferred, and never paste
credentials.
Status notes:

- `upstream-protocol.md` carries the v0.1 runner contract (§5) and the fake-CLI behaviour list
  (§5.10) that the core runner and its tests implement against. Model pickers are explicitly out of
  scope for v0.1: the bridge uses the user's already-selected model and reads it only for display.

## Runbooks

| Runbook | Owner | Issue | Use |
| --- | --- | --- | --- |
| [live-smoke.md](../runbooks/live-smoke.md) | Codex | #15 | Maintainer procedure to verify the bridge against a real signed-in Freebuff CLI before a release or after a version bump. |
