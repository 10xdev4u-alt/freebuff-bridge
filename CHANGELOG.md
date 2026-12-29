# Changelog

All notable changes to Freebuff Bridge are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Offline AppImage inspector** (`#29`): `freebuff-bridge appimage inspect <AppImage|AppDir> [--json] [--keep-extracted]` reports
  version/identity, SHA-256 hashes, runtime version, bundled resources, and static API-guard/MCP/ACP
  markers without running the Electron app or orchestrator; reads `package.json` from `app.asar`
  with a bounded, traversal-safe header parser; extracts file inputs in a private temp dir via the
  AppImage runtime and cleans up on success/failure/timeout. See `docs/appimage.md`.
- **Freebuff Desktop 0.0.213 research** (`#26`): `docs/research/appimage-0.0.213.md` teardown of the
  Electron main → Bun orchestrator architecture, stdin-only launch secrets, the all-`/api/*`
  launch-token guard, the three inward-facing MCP surfaces, and client-only ACP.
- **Branch workflow and public repo** (`#25`, `#31`): public repository; protected `main`
  (production releases only) and `dev` (integration) branches; feature/docs PRs target `dev`; release
  PRs merge `dev → main` after verification.

### Security

- AppImage inspector threat-model addendum and adversarial review (`#28`).

## [0.1.0] — 2026-12-28

First private preview. Drives the official Freebuff CLI (`freebuff@0.2.39`, which has no `--acp` or
headless mode) through a PTY and exposes it to MCP and ACP hosts without reading credentials,
calling Freebuff's backend, or bypassing login/ads/quota/approvals.

### Added

- **Shared core** (`#14`): PTY-backed `FreebuffSession` with visible-pane VT readiness, safe prompt
  normalization and bracketed-paste submission, disk-first completion from `chat-messages.json`,
  confirmation handling, cancel/timeout, crash classification, graceful `/exit` → SIGTERM → SIGKILL
  shutdown, secret redaction for diagnostics, read-only chat-store reader, binary locator, optional
  workspace allowlist, bounded turn/event retention, and a hard `maxSessions` cap.
- **MCP server** (`#17`): `freebuff-bridge mcp` over stdio with `freebuff_status`, `freebuff_run`,
  `freebuff_start`, `freebuff_turn`, `freebuff_cancel`, `freebuff_sessions`; progress notifications,
  MCP cancellation, ephemeral vs reused sessions, explicit `confirmAdmission`, structured errors.
- **ACP agent** (`#19`): `freebuff-bridge acp` over stdio (ACP v1) with `initialize`,
  `session/new`, `session/prompt`, `session/cancel`, `session/close`; streamed
  `agent_message_chunk` updates; admission/retry surfaced as `session/request_permission`;
  v2-preview probes receive `protocolVersion: 1` for host fallback; JSON-RPC errors carry classified
  `data.code`.
- **CLI and doctor** (`#20`): strict commands and exit codes, `doctor [--json] [--probe]` checking
  Node, `node-pty`, CLI resolution, optional bounded version probe, config-dir presence, workspace,
  and bridge version without printing secrets.
- **Tests**: deterministic fake Freebuff PTY fixture; PTY/session, bridge, doctor/CLI, official MCP
  client e2e, and official ACP client e2e suites. 86 tests at release.
- **Research** (`#11`, `#12`, `#13`, `#16`): upstream protocol/ACP history/trust boundary, host
  integration map and examples, landscape survey across GitHub/GitLab/npm/web, and a maintainer live
  smoke runbook.
- **Security** (`#18`): threat model, trust boundaries, abuse-case refusals, and adversarial review
  register with fixes.
- **CI** (`#21`): GitHub Actions workflow for Node 22/24 running install, typecheck, tests, build,
  pack dry-run, and package-content checks; local equivalent verified.
- **Independent verification** (`#22`): clean-room verification report for the release candidate.

### Changed

- `--trust-agents` is never passed unless `FREEBUFF_BRIDGE_TRUST_AGENTS=1` or the caller opts in.
- Model/reasoning pickers are intentionally not automated; Freebuff uses the user's saved model.

### Fixed

- Adversarial review findings: modal-only confirmation detection with prompt-echo stripping and
  pre-Enter re-check; confirmation waits bounded by the turn deadline; pre-aborted signals never
  submit prompts; screen error gates disabled once assistant text streams; bounded turns/events;
  shared boot promise; atomic hard concurrent-session cap (pending-slot reservation); redacted
  MCP/ACP error text.

### Security

- No credential reads, no backend impersonation, no device-signing reuse, no binary patching.
- Local stdio only; no telemetry; diagnostics on stderr only, redacted.

### Known limits

- Tested against a deterministic fake CLI and SDK clients; a live signed-in Freebuff turn is not yet
  recorded on this machine — see `docs/runbooks/live-smoke.md`.
- Hosted GitHub Actions runs were blocked at release time by the repository owner's account billing
  limit; the same steps pass locally and the workflow is committed for when billing is restored.
- ACP v1 only (no native `freebuff --acp` upstream yet); no model picker, tool-call cards, host MCP
  forwarding, image/audio prompts, Desktop backend, or session history replay.
- Not affiliated with or endorsed by CodebuffAI. Freebuff is a trademark of its owners.
