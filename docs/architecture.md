# Architecture

Freebuff Bridge is one core with two thin protocol frontends:

```text
T3 Code / Zed / other ACP hosts          Codex / Claude Code / OpenCode / MCP hosts
                 │                                         │
                 ▼                                         ▼
        freebuff-bridge acp                      freebuff-bridge mcp
        (ACP v1 over stdio)                      (MCP over stdio)
                 │                                         │
                 └──────────────┬──────────────────────────┘
                                ▼
                           Bridge (src/bridge.ts)
                 sessions · turns · events · cancellation · cleanup
                                │
                                ▼
                  FreebuffSession (src/session.ts)
        PTY child (official CLI) · VT screen · signals · chat-store poller
                                │
                 ┌──────────────┴───────────────┐
                 ▼                              ▼
       official `freebuff` TUI        <config>/projects/<slug>/chats/
       (auth, ads, quota, tools)      chat-messages.json (read-only)
```

The frontends never spawn Freebuff, read its state, or know TUI copy. The session layer never
formats JSON-RPC. This is what lets a future native `freebuff --acp` replace the PTY child without
rewriting MCP or ACP.

## Trust boundary

The bridge is a local automation layer around the **official, installed Freebuff CLI**:

- It spawns `FREEBUFF_BIN`, the native binary in the Freebuff config dir, or `freebuff` on `PATH`.
- It types prompts, presses Enter/Ctrl-C/Esc, and reads the CLI's own chat files to confirm completion.
- It never reads `credentials.json`, tokens, keychain entries, `settings.json`, or `log.jsonl`.
- It never calls Freebuff HTTP/WebSocket endpoints, imitates client identity, or patches the binary.
- Login, ads, quota, and admission stay Freebuff's. If Freebuff shows an unrecognized `Enter:`
  prompt, the bridge fails closed.

**Workspace trust.** MCP/ACP clients are trusted to choose any workspace directory the user can
access unless the operator sets `FREEBUFF_BRIDGE_ALLOWED_ROOTS` (or `Bridge.allowedWorkspaceRoots`).
When set, `cwd` inputs must resolve inside one of those roots after symlinks are resolved. The
official CLI keys chat dirs by `basename(cwd)`, so two concurrent sessions in different directories
with the same basename can share a chat namespace; use distinct project basenames for concurrent
sessions.

**Redaction scope.** Logs, error messages, pane tails, and diagnostic metadata are redacted (emails,
tokens, Authorization shapes). Assistant text deltas, final replies, and Freebuff's confirmation copy
are returned verbatim because they are the requested output; the bridge never logs them.

The upstream evidence for this boundary is in
[docs/research/upstream-protocol.md](research/upstream-protocol.md).

## Modules

| File | Responsibility |
| --- | --- |
| `src/bridge.ts` | Session/turn registry, event broadcast, pagination, cancellation, idle pruning, shutdown. |
| `src/session.ts` | One PTY child, one active turn, readiness/submit/poll/cancel/close state machine. |
| `src/terminal-screen.ts` | Small VT screen model; matches only the visible pane, not raw redraw history. |
| `src/signals.ts` | Conservative readiness, login, rate-limit, spend-limit, refusal, and confirmation patterns. |
| `src/chat-store.ts` | Read-only `chat-messages.json` parser, saved-file-mtime chat ranking, baseline/delta logic. |
| `src/locator.ts` | Binary and config-dir resolution. |
| `src/prompt.ts` | Prompt normalization, control-character stripping, slash-command rejection. |
| `src/redact.ts` | Secret/email redaction and bounded structured output. |
| `src/errors.ts` | `BridgeError` and stable error codes. |

## Session lifecycle

```text
starting ──ready──▶ ready ──runTurn──▶ working ──complete──▶ ready
   │                  ▲                  │
   │                  └──cancel/decline──┤
   ├─ signed_out                          ├─ failed / cancelled / timeout → ready (unless crash)
   ├─ session_takeover_required           └─ crash → exited
   └─ timeout / crash → exited
```

1. **Boot**: spawn with PTY `cwd` and `TERM=xterm-256color`; optional `--trust-agents` only when
   explicitly enabled. Wait for the visible footer (`for history`, `/model to change`, or the
   landing prompt). `Press ENTER to login` → `signed_out` (never presses Enter). A second running
   CLI → `session_takeover_required`.
2. **Turn start**: validate the prompt, capture message counts for every chat dir, send `Ctrl-U`,
   paste `\x1b[200~…\x1b[201~`, wait briefly, send one `Enter`. Prompts beginning with `/` are
   rejected.
3. **Observation**: poll every `pollIntervalMs` (default 150 ms):
   - Chat state: find a chat whose message count grew; stream assistant text deltas; finish when the
     last new `ai`/`agent` message has `isComplete` or `isCompletion`.
   - Screen: detect confirmation boxes, rate/spend limits, composer blocks, login gates, refusals.
   - Process: detect exit and report `crash` with the redacted pane tail and exit code.
4. **Confirmation**: Only a standalone modal-shaped `Enter:` hint next to an `Esc:` hint is treated
   as a confirmation. Lines echoed from the submitted prompt are stripped from the screen snapshot
   first, so neither a single-line nor a multiline prompt quoting modal copy can spoof a box; the
   remaining modal is re-checked immediately before pressing Enter. `Enter: confirm and send` / `Enter: retry` are surfaced to the
   caller. Only an explicit `onConfirmation` returning `true` (or MCP `confirmAdmission: true`) presses
   Enter once. Without consent the bridge sends Esc + Ctrl-U and returns `needs_user_confirmation`.
   The turn deadline also bounds how long the bridge waits for the callback; a late answer returns
   `timeout` without pressing Enter. `Enter: take over` and unrecognized `Enter:` prompts always fail
   closed. Screen gates (rate limit, refusal, composer blocks) run only before assistant output
   starts, so phrases like "please wait" in the answer cannot abort a working turn.
5. **Cancel/timeout**: a pre-aborted signal returns `cancelled` without writing to the PTY; an abort
   between paste and Enter clears the draft instead of submitting. Otherwise send Ctrl-C, wait up to
   `cancelGraceMs`; retry once; if Freebuff still has not returned to the prompt, terminate the child.
   A timeout returns `timeout` with partial text.
6. **Close**: Ctrl-C if working, Ctrl-U, type `/exit` + Enter, wait, then SIGTERM/SIGKILL fallback.
   `Bridge.shutdown()` aborts active turns, awaits them, closes all sessions, and clears maps.

## Completion detection

On-disk chat state is the primary signal. Raw screen text is never scraped for the answer.

- Chat dirs live at `<configDir>/projects/<basename(cwd)>/chats/<chatId>/`. Ranking is by newest
  saved-file mtime of `chat-messages.json`/`run-state.json`, so a fresh launch's newer empty chat
  dir never wins.
- `chat-messages.json` must be a JSON array. Missing → empty; literal `null`, torn JSON, or non-array
  → `corrupt` and ignored, never treated as complete.
- Text comes from `blocks` where `type === 'text'` and `textType !== 'reasoning'`, falling back to
  `content`. Tool and reasoning blocks are skipped.
- A new `variant: 'error'` message (or `userError`) becomes `turn_failed`, `rate_limited`,
  `spend_limit`, or `refusal` when the copy matches those classifiers.

## Events

Every `BridgeEvent` has a per-session monotonic `sequence`, `type`, `timestamp`, `sessionId`,
`turnId`, optional `message`/`code`, and optional redacted `data`.

Types: `turn_started`, `assistant_delta`, `assistant_message`, `confirmation_required`, `notice`,
`error`, `turn_completed` (and `state` reserved).

`assistant_delta` carries only the newly appended suffix. `assistant_message` carries the final full
reply. ACP forwards deltas as `agent_message_chunk`; MCP emits progress notifications when the client
supplies a progress token.

Only the most recent **2,000 events per turn** are retained in `Bridge` memory and in `TurnResult`
(older events are dropped; sequence numbers stay monotonic so `afterSequence` cursors remain valid).
`Bridge` keeps at most 200 turns (configurable via `maxStoredTurns`) and drops finished turns after
30 minutes (configurable via `turnTtlMs`); `shutdown()` clears all turns. Turns dropped from memory
return `turn_not_found` to later polls.

## Error codes

`freebuff_not_installed`, `spawn_failed`, `signed_out`, `rate_limited`, `spend_limit`, `refusal`,
`needs_user_confirmation`, `session_takeover_required`, `composer_not_empty`,
`unknown_confirmation`, `composer_busy`, `timeout`, `cancelled`, `crash`, `turn_in_progress`,
`turn_not_found`, `session_not_found`, `session_closed`, `not_ready`, `invalid_input`,
`unconfirmed_completion`, `turn_failed`, `session_limit`, `appimage_failed`, `internal`.

`maxSessions` (default 16) is a hard cap on concurrent live PTY sessions, including sessions with
active turns; idle sessions are pruned first when auto-pruning is enabled, otherwise creation fails
with `session_limit` until a session is closed.

Turn outcomes resolve with `TurnResult.status` (`completed`, `failed`, `cancelled`, `timeout`);
precondition and input failures reject with `BridgeError`.

## Configuration

| Variable | Meaning |
| --- | --- |
| `FREEBUFF_BIN` | Official Freebuff CLI executable. Preferred. |
| `FREEBUFF_CLI_PATH` | Legacy alias for `FREEBUFF_BIN`. |
| `FREEBUFF_CONFIG_DIR` | Official CLI config dir (absolute). Defaults to `~/.config/manicode`. |
| `FREEBUFF_BRIDGE_WORKSPACE` | Default workspace for MCP calls and relative `cwd`. |
| `FREEBUFF_BRIDGE_TRUST_AGENTS=1` | Pass `--trust-agents` to the CLI. Off by default. |
| `FREEBUFF_BRIDGE_ALLOWED_ROOTS` | Optional path-delimiter-separated allowlist of workspace roots (symlinks resolved). Unset = trust the local client to choose any existing directory. |
| `FREEBUFF_BRIDGE_DEBUG=1` | Redacted debug lines to stderr (CLI layer). |

Secrets are never placed in these variables or printed in status output.

## Testing

`test/fixtures/fake-freebuff.mjs` is an executable PTY program that renders a TUI and writes
real-shaped chat state under a temp `FREEBUFF_CONFIG_DIR`. It covers success/multi-turn, multiline,
admission, retry, takeover, unknown confirmations, rate/spend limits, dirty composer, refusal, error
messages, crash, hang, slow boot, signed-out, already-running, and a newer empty decoy chat dir.
No test reads the real config dir or needs a signed-in Freebuff account.

## Limits

- No model picker or `/reasoning` automation (upstream #1934 shows it is fragile). Freebuff uses the
  user's saved model.
- No Desktop backend; CLI only. `appimage inspect` and `appimage diff` are offline static tools,
  not a Desktop backend.
- No screen-scrape fallback for the answer text; disk-first only, with timeout if the store never
  updates.
- One active turn per PTY child; at most `maxSessions` live PTY sessions (default 16, hard cap).
- No upstream `--acp` (not shipped in `freebuff@0.2.39`); the ACP frontend is a bridge-side
  implementation for hosts such as T3 Code and Zed.

## Repository workflow

- `main` = production releases only (tagged `vX.Y.Z`).
- `dev` = integration branch for features, fixes, research, docs.
- Feature branches open PRs to `dev`; after a verified batch, a release PR merges `dev → main` and
  is tagged. Full rules: [AGENTS.md](../AGENTS.md). CI and branch protection: [ci.md](ci.md).

## Related documents

- [Threat model](security/threat-model.md) — assets, trust boundaries, threat catalogue, adversarial
  review register.
- [AppImage inspector threat-model addendum](security/threat-model-addendum-appimage.md) — T1–T9
  analysis and closed adversarial review register for `appimage inspect`.
- [AppImage 0.0.213 teardown](research/appimage-0.0.213.md) — Desktop AppImage architecture, API
  guard, MCP/ACP surfaces.
- [AppImage inspector](appimage.md) — offline `appimage inspect` command.
- [AppImage inspection runbook](runbooks/appimage-inspect.md) — safe usage steps and exit codes.
- [Live smoke runbook](runbooks/live-smoke.md) — signed-in maintainer verification procedure.
- [Independent v0.1.0 verification](verification/v0.1.0-independent.md) — clean-room report from Pi.
- [Independent v0.2.0 AppImage verification](verification/v0.2.0-appimage.md) — clean-room report
  for `appimage inspect`.
- [Independent v0.3.0 AppImage diff verification](verification/v0.3.0-appimage-diff.md) —
  clean-room report for `appimage diff`.
- [v0.4.0 release tooling verification](verification/v0.4.0-release-tooling.md) — lead + Pi-comment
  record for diff policy flags, `verify:release`, and CodeQL.
- [v0.5.0 baseline diff verification](verification/v0.5.0-baseline-diff.md) — lead record for
  saved-report baselines and parse-error hardening (Pi/Capy unavailable).
- [v0.6.0 CI/fuzz/threat-model verification](verification/v0.6.0-ci-fuzz-threat-model.md) — lead-run
  verification for action-pin audit, fuzz tests, examples validation and threat model; Capy active
  review covered the threat-model extension (PR #111) and release prep (PR #112), not #103–#105 code.
- [v0.7.0 Markdown diff/cancel verification](verification/v0.7.0-markdown-diff-cancel.md) — lead-run
  record for `appimage diff --markdown` and cancellation test stabilization (Capy/Pi/Codex
  unavailable; CodeRabbit approved after three rounds).
- [v0.8.0 Markdown inspect verification](verification/v0.8.0-markdown-inspect.md) — lead-run record
  for `appimage inspect --markdown` (Capy/Pi/Codex unavailable).
- [v0.9.0 CI audit/Markdown fuzz verification](verification/v0.9.0-ci-audit-markdown-fuzz.md) —
  lead-run + Pi active review record for least-privilege workflow/Dependabot audits, deterministic
  Markdown fuzz tests, and the CodeQL `js/bad-tag-filter` fix.
- [v0.10.0 YAML audit/fuzz verification](verification/v0.10.0-yaml-audit-fuzz.md) — lead + Pi
  active review record for fail-closed YAML construct checks and deterministic audit fuzz tests.
- [v0.11.0 release JSON/conformance verification](verification/v0.11.0-release-json-conformance.md) —
  lead + Pi active review record for `verify:release --json` and the YAML audit conformance corpus.
- [v0.12.0 YAML tags/JSON schema verification](verification/v0.12.0-yaml-tags-json-schema.md) —
  lead + Pi active review record for explicit YAML tag/directive rejection and the verified
  `verify:release --json` JSON Schema contract.
- [v0.13.0 JSON Schema contracts verification](verification/v0.13.0-json-schema-contracts.md) —
  lead + Pi active review record for the checked `doctor --json` and AppImage `inspect`/`diff`
  JSON Schema contracts and shared dependency-free contract validator.
- [v0.14.0 MCP output schemas verification](verification/v0.14.0-mcp-output-schemas.md) —
  lead + Pi active review record for MCP tool output schemas and the `docs.schemas` release-gate
  check.
- [v0.15.0 release doc contract checks verification](verification/v0.15.0-release-doc-contract-checks.md) —
  lead + Pi active review record for the `docs.verification` and `docs.gate_counts` release-gate
  checks.
- [v0.16.0 versioned JSON report contracts verification](verification/v0.16.0-versioned-json-reports.md) —
  lead + Pi active review record for `schemaVersion: 1` on doctor/AppImage JSON reports and the
  `docs.schemas` version-field check.
- [Release runbook](runbooks/release.md) — end-to-end release procedure.
- [CI](ci.md) — workflow, local equivalent, branch protection and release gate.
- [MCP](mcp.md) · [ACP](acp.md) · [CLI](cli.md) · [Research](research/README.md).
