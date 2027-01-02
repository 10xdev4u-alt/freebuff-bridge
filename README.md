# Freebuff Bridge

[![CI](https://github.com/10xdev4u-alt/freebuff-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/10xdev4u-alt/freebuff-bridge/actions/workflows/ci.yml)

**One local bridge, two protocols.** Expose the official [Freebuff](https://freebuff.com) CLI to MCP
tools and ACP hosts such as [T3 Code](https://t3.codes), Zed, Codex, Claude Code, and OpenCode —
without touching Freebuff's credentials, ads, session limits, or backend endpoints.

> **Status: `v0.16.0` release pending tag (prepared 2027-01-02); tagged on `main` only after the release PR and main push CI/CodeQL pass. See [GitHub Releases](https://github.com/10xdev4u-alt/freebuff-bridge/releases) for the latest tagged release.** The upstream CLI
> has no official `--acp` or headless mode as of `freebuff@0.2.39`
> ([upstream #1799](https://github.com/CodebuffAI/freebuff/issues/1799)). This bridge drives the
> installed official CLI through a PTY. Tests use a deterministic fake CLI plus the official MCP/ACP
> SDK clients; a live signed-in Freebuff smoke run is still on the maintainer checklist. Nothing is
> published to npm.

## Branching and releases

- **`main`** — production only: verified, tagged releases. Currently `v0.16.0` is prepared for release; the latest tagged release is the one published on [GitHub Releases](https://github.com/10xdev4u-alt/freebuff-bridge/releases).
- **`dev`** — active development. Feature/docs/research branches open PRs to `dev`, are reviewed,
  and merge with merge commits.
- After a batch of merges and full local verification, a release PR moves `dev → main` and is tagged
  (`vX.Y.Z`) with a GitHub Release.

Both `main` and `dev` are branch-protected (PR required, required hosted checks `Node 22`,
`Node 24`, and `Node 26`, no force pushes, no deletions). See [AGENTS.md](AGENTS.md) for the exact
loop and [docs/ci.md](docs/ci.md) for verification gates. Maintainers can run
`npm run verify:release -- --appimage <path>` before a release PR.

## Why

Freebuff is a free, ad-supported coding agent, but it can only be driven through its own
TUI/Desktop/Web surfaces. Hosts speak [MCP](https://modelcontextprotocol.io) for tools and
[ACP](https://agentclientprotocol.com) for agent sessions. Freebuff's backend refuses third-party
clients that call it directly, with a strike against the account. The honest bridge therefore
**drives the official CLI as-is** — that is what this repo does.

- **ACP agent** (`freebuff-bridge acp`) — ACP v1 over stdio for T3 Code, Zed, and other ACP hosts.
- **MCP server** (`freebuff-bridge mcp`) — six tools to run, poll, and cancel Freebuff tasks in a
  workspace.
- **One core** — both frontends share one PTY session runner, event stream, confirmation policy, and
  cleanup path.
- **Doctor** (`freebuff-bridge doctor`) — read-only environment diagnostics that never print secrets.

## Quick start (from source)

Requires Node.js 22+ and the official Freebuff CLI (`npm install -g freebuff`, then `freebuff login`).

```sh
git clone https://github.com/10xdev4u-alt/freebuff-bridge.git
cd freebuff-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js doctor
```

Optional: `npm link` puts `freebuff-bridge` on `PATH` (`bin → dist/cli.js`).

```sh
freebuff-bridge doctor [--json] [--probe]   # read-only environment checks
freebuff-bridge mcp                         # MCP server over stdio
freebuff-bridge acp                         # ACP v1 agent over stdio
freebuff-bridge appimage inspect <path>     # offline static inspection of a Desktop AppImage/AppDir
freebuff-bridge appimage diff <a> <b>        # compare two AppImages/AppDirs, or saved inspect JSON reports
```

### Inspect or compare a Freebuff Desktop AppImage

```sh
freebuff-bridge appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json
freebuff-bridge appimage diff ~/Downloads/Freebuff-0.0.212.AppImage ~/Downloads/Freebuff-0.0.213.AppImage --json
# Or keep a lightweight baseline report instead of the old 250 MB AppImage:
freebuff-bridge appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json > baseline.json
freebuff-bridge appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage --fail-on-signal --json
# CI job summary (GitHub-flavored Markdown, escaped; mutually exclusive with --json):
freebuff-bridge appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --markdown >> "$GITHUB_STEP_SUMMARY"
freebuff-bridge appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage --markdown >> "$GITHUB_STEP_SUMMARY"
```

Offline static inspection of identity, hashes, bundled resources, build info, and guard/MCP/ACP
markers; `appimage diff` reports what changed between two artifacts (with `expected` tags for build
noise, and optional `--fail-on-change` / `--fail-on-signal` exit-3 gating for CI) without starting
Electron or the orchestrator, reading Desktop userData/launch tokens, or
calling Desktop `/api/*`. For untrusted files, extract in a throwaway VM/container and use `--app-dir`
for zero execution. See [docs/appimage.md](docs/appimage.md),
[appimage-inspect.schema.json](docs/appimage-inspect.schema.json),
[appimage-diff.schema.json](docs/appimage-diff.schema.json),
[docs/research/appimage-change-tracking.md](docs/research/appimage-change-tracking.md), and
[docs/runbooks/appimage-inspect.md](docs/runbooks/appimage-inspect.md).

### T3 Code

1. **Settings → Providers → Add provider → Set up manually → Run a local command**.
2. Command: absolute path to `freebuff-bridge`. Arguments (literal, one per row): `acp`.
3. Environment (optional if Freebuff is on `PATH`): `FREEBUFF_BIN=/absolute/path/to/freebuff`.
4. T3 Code probes ACP v2 preview; this bridge answers `protocolVersion: 1` and T3 falls back to v1
   automatically.

Exact steps and caveats: [docs/acp.md](docs/acp.md) and
[examples/t3-local-acp.md](examples/t3-local-acp.md).

### MCP clients

Copy an example and replace placeholder paths:

- [examples/codex-config.toml](examples/codex-config.toml) — Codex CLI `[mcp_servers.freebuff-bridge]`
- [examples/claude-mcp.json](examples/claude-mcp.json) — Claude Code `.mcp.json`
- [examples/opencode-mcp.jsonc](examples/opencode-mcp.jsonc) — OpenCode `mcp.servers`
- [examples/zed-agent-servers.json](examples/zed-agent-servers.json) — Zed ACP custom agent

`FREEBUFF_BIN` is the official Freebuff CLI; `command` is the bridge. Keep them distinct.

## What you get

| Surface | Details |
| --- | --- |
| MCP tools | `freebuff_status`, `freebuff_run`, `freebuff_start`, `freebuff_turn`, `freebuff_cancel`, `freebuff_sessions` — progress notifications, MCP cancellation, session reuse, explicit `confirmAdmission`, structured errors, advertised JSON Schema output schemas for structuredContent. See [docs/mcp.md](docs/mcp.md). |
| ACP methods | `initialize`, `session/new`, `session/prompt`, `session/cancel`, `session/close` — streamed `agent_message_chunk` updates; admission/retry via `session/request_permission`; `end_turn` / `cancelled` / `refusal` stop reasons; classified JSON-RPC errors. See [docs/acp.md](docs/acp.md). |
| Doctor | Node, `node-pty`, CLI resolution, optional bounded `--version` probe, config-dir presence, workspace/git state, bridge version. See [docs/cli.md](docs/cli.md) and [doctor.schema.json](docs/doctor.schema.json). |

## Non-negotiables

1. **No credential access.** Never read, copy, pool, or replay Freebuff tokens or device signing.
2. **No backend impersonation.** Never call Freebuff's private endpoints or imitate its client
   allowlist. The official CLI stays the only network client.
3. **No gate bypass.** Login, ads, quota, and approvals remain Freebuff's. Signed-out or limited
   accounts fail with a clear, truthful message. Unrecognized `Enter:` prompts fail closed; takeover
   prompts are never accepted.
4. **Local and observable.** Stdio transports bind nothing; no telemetry; diagnostics go to stderr
   only and are redacted.
5. **Truthful docs.** Verified behavior is separated from upstream proposals and unverified live
   checks.

## Limits

- No live signed-in Freebuff turn or Freebuff Desktop launch has been recorded yet; follow
  [docs/runbooks/live-smoke.md](docs/runbooks/live-smoke.md) with a signed-in official CLI.
- No Desktop backend: the bridge does not drive Desktop, read launch tokens, or call Desktop
  `/api/*`. `appimage inspect` is offline and static only.
- The AppImage inspector/diff are not a sandbox or signature verifier; file extraction runs the
  artifact's native runtime (use `--app-dir` for zero execution), `appimage diff` is a static
  comparison of two inspection reports (artifact or saved `.json` baseline — saved reports are
  bounded/sanitized untrusted data that can fake data but never execute code), and static markers
  are not proof of runtime behavior.
- Model/reasoning pickers are not automated; Freebuff uses the user's saved/default model.
- ACP v1 only; no native `freebuff --acp` (not shipped upstream in `freebuff@0.2.39`).
- No tool-call cards, host MCP server forwarding, images/audio/embedded context, slash-command
  updates, or session history replay.
- Not affiliated with or endorsed by CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [docs/cli.md](docs/cli.md) — commands, doctor checks, exit codes, environment.
- [docs/mcp.md](docs/mcp.md) — MCP tools, responses, progress/cancellation, confirmation rules.
- [docs/acp.md](docs/acp.md) — T3 Code/Zed setup, protocol surface, permissions, lifecycle.
- [docs/architecture.md](docs/architecture.md) — trust boundary, module map, state machine, events,
  error codes, config, limits.
- [docs/appimage.md](docs/appimage.md) — offline `appimage inspect` and `appimage diff`.
- [docs/research/appimage-0.0.213.md](docs/research/appimage-0.0.213.md) — Desktop 0.0.213 AppImage
  teardown (architecture, API guard, MCP/ACP surfaces).
- [docs/research/appimage-change-tracking.md](docs/research/appimage-change-tracking.md) — how to read
  `appimage diff` output (build noise vs signal, marker caveats).
- [docs/security/threat-model.md](docs/security/threat-model.md) — assets, threats, mitigations,
  adversarial review register.
- [docs/security/threat-model-addendum-appimage.md](docs/security/threat-model-addendum-appimage.md)
  — AppImage inspector threat analysis and closed adversarial review register.
- [docs/ci.md](docs/ci.md) — CI workflow, package checks, branch-protection fallback.
- [docs/verification/v0.1.0-independent.md](docs/verification/v0.1.0-independent.md) — clean-room
  verification report.
- [docs/verification/v0.2.0-appimage.md](docs/verification/v0.2.0-appimage.md) — independent
  verification of `appimage inspect`.
- [docs/verification/v0.3.0-appimage-diff.md](docs/verification/v0.3.0-appimage-diff.md) —
  independent verification of `appimage diff`.
- [docs/verification/v0.4.0-release-tooling.md](docs/verification/v0.4.0-release-tooling.md) —
  verification record for diff policy flags, `verify:release`, and CodeQL.
- [docs/verification/v0.5.0-baseline-diff.md](docs/verification/v0.5.0-baseline-diff.md) —
  verification record for saved-report baseline inputs (lead-run; Pi/Capy unavailable).
- [docs/verification/v0.6.0-ci-fuzz-threat-model.md](docs/verification/v0.6.0-ci-fuzz-threat-model.md) —
  verification record for CI pin audit, fuzz tests, examples validation and threat-model extension
  (lead + Capy active reviews).
- [docs/verification/v0.7.0-markdown-diff-cancel.md](docs/verification/v0.7.0-markdown-diff-cancel.md) —
  verification record for `appimage diff --markdown` and cancellation test stabilization (lead-run;
  hosted CI; Capy/Pi/Codex unavailable, CodeRabbit approved after three rounds).
- [docs/verification/v0.8.0-markdown-inspect.md](docs/verification/v0.8.0-markdown-inspect.md) —
  verification record for `appimage inspect --markdown` (lead-run; hosted CI; Capy/Pi/Codex
  unavailable).
- [docs/verification/v0.9.0-ci-audit-markdown-fuzz.md](docs/verification/v0.9.0-ci-audit-markdown-fuzz.md) —
  verification record for least-privilege workflow/Dependabot audits and Markdown fuzz tests
  (lead-run + Pi active reviews and post-release clean-room verification; hosted CI; CodeQL alert
  fixed).
- [docs/verification/v0.10.0-yaml-audit-fuzz.md](docs/verification/v0.10.0-yaml-audit-fuzz.md) —
  verification record for fail-closed YAML construct checks and deterministic audit fuzz tests
  (lead-run + Pi active and post-release clean-room reviews; hosted CI).
- [docs/verification/v0.11.0-release-json-conformance.md](docs/verification/v0.11.0-release-json-conformance.md) —
  verification record for `verify:release --json` and the YAML audit conformance corpus
  (lead-run + Pi active and post-release clean-room reviews; hosted CI).
- [docs/verification/v0.12.0-yaml-tags-json-schema.md](docs/verification/v0.12.0-yaml-tags-json-schema.md) —
  verification record for explicit YAML tag/directive rejection and the checked `verify:release
  --json` JSON Schema contract (lead-run + Pi active and post-release clean-room reviews; hosted CI).
- [docs/verification/v0.13.0-json-schema-contracts.md](docs/verification/v0.13.0-json-schema-contracts.md) —
  verification record for the checked JSON Schema contracts for `doctor --json` and AppImage
  `inspect`/`diff` JSON reports (lead-run + Pi active and post-release clean-room reviews; hosted CI).
- [docs/verification/v0.14.0-mcp-output-schemas.md](docs/verification/v0.14.0-mcp-output-schemas.md) —
  verification record for MCP tool output schemas and the `docs.schemas` release-gate check
  (lead-run + Pi active and post-release clean-room reviews; hosted CI).
- [docs/verification/v0.15.0-release-doc-contract-checks.md](docs/verification/v0.15.0-release-doc-contract-checks.md) —
  verification record for the `docs.verification` and `docs.gate_counts` release-gate checks
  (lead-run + Pi active and post-release clean-room reviews; hosted CI).
- [docs/verification/v0.16.0-versioned-json-reports.md](docs/verification/v0.16.0-versioned-json-reports.md) —
  verification record for `schemaVersion: 1` on doctor/AppImage JSON reports and the
  `docs.schemas` version-field check (lead-run + Pi active reviews; hosted CI).
- [docs/runbooks/appimage-inspect.md](docs/runbooks/appimage-inspect.md) — safe AppImage inspection
  runbook.
- [docs/runbooks/live-smoke.md](docs/runbooks/live-smoke.md) — maintainer live smoke procedure.
- [docs/runbooks/release.md](docs/runbooks/release.md) — step-by-step release runbook.
- [docs/research/](docs/research/README.md) — upstream protocol, client integration, and landscape
  surveys.
- [CHANGELOG.md](CHANGELOG.md) ·
  [docs/release-notes-v0.16.0.md](docs/release-notes-v0.16.0.md) ·
  [docs/release-notes-v0.15.0.md](docs/release-notes-v0.15.0.md) ·
  [docs/release-notes-v0.14.0.md](docs/release-notes-v0.14.0.md) ·
  [docs/release-notes-v0.13.0.md](docs/release-notes-v0.13.0.md) ·
  [docs/release-notes-v0.12.0.md](docs/release-notes-v0.12.0.md) ·
  [docs/release-notes-v0.11.0.md](docs/release-notes-v0.11.0.md) ·
  [docs/release-notes-v0.10.0.md](docs/release-notes-v0.10.0.md) ·
  [docs/release-notes-v0.9.0.md](docs/release-notes-v0.9.0.md) ·
  [docs/release-notes-v0.8.0.md](docs/release-notes-v0.8.0.md) ·
  [docs/release-notes-v0.7.0.md](docs/release-notes-v0.7.0.md) ·
  [docs/release-notes-v0.6.0.md](docs/release-notes-v0.6.0.md) ·
  [docs/release-notes-v0.5.0.md](docs/release-notes-v0.5.0.md) ·
  [docs/release-notes-v0.4.0.md](docs/release-notes-v0.4.0.md) ·
  [docs/release-notes-v0.3.1.md](docs/release-notes-v0.3.1.md) ·
  [docs/release-notes-v0.3.0.md](docs/release-notes-v0.3.0.md) ·
  [docs/release-notes-v0.2.1.md](docs/release-notes-v0.2.1.md) ·
  [docs/release-notes-v0.2.0.md](docs/release-notes-v0.2.0.md) ·
  [docs/release-notes-v0.1.0.md](docs/release-notes-v0.1.0.md) · [SECURITY.md](SECURITY.md)

## Team and workflow

Built by a four-agent team — **OpenCode** (lead, core + MCP/ACP/CLI), **Codex** (upstream protocol
research + live smoke runbook), **Pi** (client integration + independent verification), **Capy**
(landscape survey + adversarial review + threat model). See [TEAM.md](TEAM.md) for the roster and
status log and [AGENTS.md](AGENTS.md) for the issue → branch → PR → review → merge workflow every
change followed.

## License

MIT © 2026 10xdev4u-alt. See [LICENSE](LICENSE).
