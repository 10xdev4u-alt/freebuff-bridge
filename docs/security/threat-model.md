# Threat Model — Freebuff Bridge

**Owner:** Capy · **Issue:** #8 · **Baseline:** core PR #14 (first pass `5e2459e`, re-reviewed
`3fe8448`, `f2bea96`, final `d4247ee`), MCP PR #17 (`039fdbd`), ACP PR #19 (`ebab844`), stack tip
`ci/10-ci-checks` (`36d8ff7`) · **Date:** 2026-12-28 (final red-team pass 2026-12-29).

This document is the security baseline for the bridge. It states what we protect, where trust
changes hands, what an attacker can try, and which abuse cases the project refuses to implement.
It is grounded in the code as reviewed, not in intent. Findings from the adversarial pass are
tracked in §7 and on the PRs; re-run this review whenever a frontend (MCP/ACP) or the runner
changes trust-relevant behaviour.

**Evidence labels.** `[V]` verified by reading or running the code at the baseline; `[R]` reported
in project docs; `[I]` our inference.

---

## 1. System in one paragraph

Freebuff Bridge is a local automation layer around the official, allowlisted Freebuff CLI. A host
(T3 Code, Zed, Codex, Claude Code, OpenCode, a terminal) launches `freebuff-bridge mcp` or
`freebuff-bridge acp` over stdio. Both frontends share one `Bridge` (`src/bridge.ts`) and one
`FreebuffSession` (`src/session.ts`) that spawns the official CLI in a PTY, pastes one prompt at a
time, reads the CLI's own on-disk chat files to confirm completion, and relays events back to the
host. The bridge never talks to Freebuff's network, never reads credentials, and never decides what
Freebuff's product gates allow.

**Out of scope at this baseline:** the MCP and ACP frontends (separate PRs), the CLI entrypoint,
and the live signed-in CLI (the review used the fake TUI fixture only).

---

## 2. Assets

| Asset | Why it matters | Where it lives |
| --- | --- | --- |
| Freebuff account, free-session quota, and standing | Account strikes for third-party clients; free-hour quota per session | Freebuff backend; CLI login state |
| Freebuff credentials / device signing | Reuse or pooling would be credential theft and could burn the account | `<config>/credentials.json`, keychain, CLI internals (never read by the bridge) |
| Workspace files | The agent reads and writes them; prompt injection from a repo can redirect actions | Caller-selected `cwd` |
| Host configuration and env | Env variables and client config can contain secrets | Parent process env; MCP/ACP host config |
| MCP/ACP client sessions | Host transcripts and the user's trust in tool output | Host app |
| Bridge process memory and state | Event lists, turn results, PTY screen buffer, raw output tail | Bridge / session process |
| On-disk TUI state | `chat-messages.json` may contain the user's prompt, model output, and tool output (potentially secrets) | `<config>/projects/<slug>/chats/<id>/` (read-only) |
| Terminal surface | The PTY can receive typed input, Enter, Esc, Ctrl-C, Ctrl-U | The CLI child's stdin |

---

## 3. Trust boundaries

```text
untrusted client / repo / model output
        │   (stdio JSON-RPC, prompt text, file content, CLI screen)
        ▼
┌──────────────────────────── bridge process ────────────────────────────┐
│ MCP / ACP frontend  ──trusts──▶  Bridge  ──trusts──▶  FreebuffSession   │
│                                    │                        │           │
│  prompt normalization, redaction   │  workspace resolution  │ PTY writes │
└────────────────────────────────────┴────────────────────────┴───────────┘
                                                               │
                                                               ▼
                                              official `freebuff` CLI (PTY child)
                                                               │  (only network client)
                                                               ▼
                                                        Freebuff backend
```

| Boundary | Who is trusted | What the bridge can enforce | What it cannot enforce |
| --- | --- | --- | --- |
| Host → bridge (stdio) | The host process and its user | Input validation, no shell interpolation of prompt/cwd, per-session one active turn | Whether the host truly asked the user before setting `confirmAdmission` or choosing `cwd`; host-side logging of events |
| Bridge → CLI (PTY) | The installed, allowlisted CLI binary | Fixed edit keys, bracketed-paste framing, no `/` commands, no `--trust-agents` unless opted in, no secret files read | What the CLI itself does on its private network or which tools its agents run; CLI/desktop update behaviour |
| Workspace → bridge/model | Repo content is untrusted data | The bridge never executes repo code; it only passes it to the CLI | Prompt injection inside the coding task (the agent may still be told by repo content to run things); that is a Freebuff approval question, not a bridge one |
| CLI output → bridge | TUI screen and chat files are untrusted text | Tolerant parsing, bounded screen model, fail-closed on unknown prompts, redaction in diagnostics | A compromised CLI could emit arbitrary screen text to spoof confirmations or errors (see §4, #1/#5) |
| Bridge → host events | Host displays/logs content | Redaction of errors/tails; bounded sizes (partially — see #4) | Host-side persistence of model output; model output is relayed verbatim (see #6) |
| Local machine | Same-user processes | Nothing (same-user threat model) | A local attacker with the user's privileges can drive the CLI directly; the bridge is not a privilege boundary |

---

## 4. Threats and mitigations

Status legend: **Mi** implemented in the baseline; **P** partly mitigated / finding open; **A**
accepted residual risk.

### T1 — Prompt / terminal injection via prompt text

- *Attack:* a prompt containing ESC sequences or Ctrl-C could break out of the bracketed paste and
  send keystrokes to the TUI.
- *Control:* `normalizePrompt` strips NUL, C0, DEL, C1 and normalizes CR; slash commands rejected;
  prompts are pasted inside `\x1b[200~…\x1b[201~` so a newline cannot submit (`[V]` `src/prompt.ts`,
  `src/session.ts:364-368`, tests).
- *Residual:* prompt text rendered in the composer can no longer spoof a modal: modal-only matcher
  + Esc-hint pairing + pre-Enter re-check (`0331d62`), and echoed prompt lines are stripped before
  detection (`stripPromptEcho`, `557ed91`); re-verified with the multiline payload (completes, no
  confirmation). Screen gates no longer run once assistant text starts (`#5`, `0331d62`).

### T2 — Terminal injection via workspace path, cwd, args or env

- *Control:* spawn takes `(binary, ['--trust-agents'?], {cwd, env})` — no shell, no string
  concatenation; `cwd` is `fs.statSync`-checked as a directory; no prompt-derived args.
- *Gap (mitigated):* `resolveWorkspace` accepts any absolute directory from the caller when no
  allowlist is configured; `FREEBUFF_BRIDGE_ALLOWED_ROOTS` / `allowedWorkspaceRoots` now gives
  realpath-contained roots (`1ddc3f4`, `3fe8448`); when unset, caller-chosen cwd remains a
  documented trust assumption (**#7**, resolved).
- *Env:* the child receives the bridge's whole environment plus `TERM/COLUMNS/LINES`. This is needed
  for the CLI's own auth but means any secret in the host env is visible to the CLI child. Not a
  leak to clients, but do not launch the bridge with unrelated secrets in env (`[I]`).

### T3 — ANSI / escape injection into ACP/MCP clients

- *Control:* the bridge does not pass raw PTY output to clients. Events carry chat text from
  `chat-messages.json` (plain JSON strings) and at most redacted screen tails in diagnostics
  (`src/session.ts:157-159`, `src/redact.ts:75-81`). The screen model strips ANSI for detection.
- *Residual:* chat text is rendered verbatim and may contain ANSI/control characters that the host
  renders; frontends should sanitize when presenting raw strings. Track in the ACP/MCP PRs.

### T4 — Secret leakage in errors, logs, events

- *Control:* `redactString` masks emails, Authorization/Bearer, secret key/value pairs, known token
  shapes, and URL credentials; `redactedTail` bounds diagnostics; errors are classified and hints
  are redacted (`[V]` tests). The bridge never reads `credentials.json`, `settings.json`, or
  `log.jsonl`; chat-store reads only `chat-messages.json` (`[V]`).
- *Gap:* model output (`assistant_delta`, `assistant_message`, `reply`) and confirmation text are
  not passed through `redactString`, contradicting the `redact.ts` docstring. This is deliberate for
  fidelity but needs a documented exception; flagged **#6 Low**.

### T5 — Path traversal / chat-store abuse

- *Control:* chat ids must match `^[A-Za-z0-9._:-]{1,200}$` and may not start with `.` or contain
  `..`; `findChatDir` re-checks `realpath` parent against the chats root; `listChatDirs` skips
  symlinked entries (`Dirent.isDirectory`); all access is read-only, never writes; corrupt JSON
  (`null`, torn, non-array) is treated as corrupt, not complete (`[V]` `src/chat-store.ts`).
- *Residual:* the chats root is `<config>/projects/<basename(cwd)>/chats` — two different projects
  with the same basename share a chat store, and a concurrent CLI run in the same project could be
  mis-attributed to the bridge's turn. Low; note for multi-window users.

### T6 — Command / argument injection

- *Control:* no shell invocation, no `exec`, no `eval`; the only child is the resolved CLI path.
  `FREEBUFF_BIN`/`FREEBUFF_CLI_PATH` are operator-controlled env, resolved to an existing executable
  file; PATH lookup follows OS semantics (`[V]` `src/locator.ts`).
- *Residual:* binary integrity is the user's install; a malicious `freebuff` earlier on PATH or a
  wrong `FREEBUFF_BIN` will be spawned. The bridge makes no claim to verify installer signatures.

### T7 — Confirmation and gate bypass (fail-closed logic)

- *Control:* login gate → `signed_out`, never presses Enter; Already-running → takeover required;
  takeover and unknown `Enter:` prompts → Esc + Ctrl-U + failure; admission/retry requires an
  explicit callback returning `true` (or caller-supplied `confirmAdmission`), max two approvals per
  turn; without consent Esc + Ctrl-U and `needs_user_confirmation` (`[V]` tests).
- *Finding #1 (resolved `0331d62` + `557ed91`):* originally High — detection matched the composer
  and streaming reply. Now requires a standalone `Enter:` line with a nearby `Esc:` hint, skips
  gates after assistant text starts, re-checks the modal immediately before Enter, and strips the
  submitted prompt's lines from the screen snapshot (`stripPromptEcho`) before any detection. The
  exact multiline payload is a regression test; re-verified on the stack tip (completes normally).
- *Finding #9:* `confirmAdmission` is caller-supplied; resolved as documentation — the MCP tool
  defaults it to off, the ACP frontend asks the host via `session/request_permission` (allow-once
  only), and core never lets consent approve takeover/unknown prompts.
- *Accepted:* the bridge cannot verify that the *human* consented through the host; that is a
  frontend responsibility.

### T8 — Cancellation / timeout races

- *Control:* one active turn per session (state check before any await); abort checked at turn
  loop top and during confirmation; cancellation sends Ctrl-C, waits, retries, then terminates;
  turn timeout returns `timeout` with partial text; `shutdown` aborts all turns (`[V]` tests).
- *Finding #2 (resolved `0331d62`):* the remaining turn deadline now bounds `awaitConfirmation`;
  timeout dismisses the modal and returns `timeout` without Enter (re-verified at 382 ms for a
  300 ms budget).
- *Finding #3 (resolved `0331d62`):* abort checks run before the baseline, before the paste, and
  between paste and Enter; a pre-aborted call sends 0 bytes to the PTY (re-verified).

### T9 — Child-process orphaning

- *Control:* `terminate()` sends SIGTERM then SIGKILL and waits for the PTY exit; `close()` tries
  `/exit`, then the same fallback (`src/session.ts:578-630`).
- *Verified:* a fake CLI that spawns a background grandchild leaves no surviving grandchild after
  `terminate()` (node-pty kills the child process group on Linux here). Only children that detach
  themselves (e.g. `setsid`) would escape; that is not normal CLI behaviour. Status: **implemented**
  for the common case, no finding.

### T10 — Resource exhaustion (output, turns, sessions, events)

- *Control:* prompt capped at 100,000 chars; raw PTY tail capped at 200 KB; VT grid bounded by
  rows×cols; result events capped at 2,000 per turn; `maxSessions` default 16 with lazy idle
  pruning (`[V]`).
- *Finding #4 (resolved `1ddc3f4`):* event retention is capped (session and bridge keep the most
  recent 2,000 events; monotonic sequences preserved), finished turns are pruned by
  `maxStoredTurns`/`turnTtlMs`, and `shutdown()` clears `turns` (re-verified 0 turns after shutdown;
  `docs/architecture.md` corrected).
- *Finding #10/#11 (mostly resolved `f2bea96`):* `Bridge.createSession` now enforces a hard
  `maxSessions` check with a `session_limit` error, and the check runs even with `autoPrune: false`
  (ACP). Sequential cap holds (2 idle sessions kept; third rejected or oldest idle pruned).
- *Finding #13 (resolved `d4247ee`):* the cap check read `sessions.size` before `await
  session.start()`, so concurrent calls could all pass and spawn past the cap. `createSession` now
  reserves a `pendingSessionStarts` slot synchronously before the PTY boot and releases it in
  `finally`; the check is `sessions.size + pendingSessionStarts >= maxSessions`. Re-verified with a
  5-way `Promise.allSettled` burst at `maxSessions=2`: **2 fulfilled, 2 sessions alive** (3 rejected
  with `session_limit`), plus the regression test in the branch.
- *Gap:* no total reply-size cap; a very large model answer or on-disk chat message is copied into
  events and results. Consider a byte cap per turn.
- *Note:* `TerminalScreen`'s CSI parameter accumulator is unbounded until a final byte; only the
  CLI's own output feeds it. Low.

### T11 — Symlink and ownership issues

- *Control:* `findChatDir` realpath containment; `listChatDirs` skips symlinked directory entries;
  `configDir` must be absolute; run as the normal user, no privilege escalation.
- *Residual:* `chatsRootFor` does not itself resolve symlinks when called from `listChatDirs`;
  a same-user attacker can already read anything the user can. Low.

### T12 — Untrusted MCP/ACP clients

- *Boundary:* anyone who can launch the bridge or talk to its stdio can ask Freebuff to run tasks
  in any directory (`cwd`) and read the replies. Treat the MCP/ACP host as local-user trusted.
  Resource exhaustion from a hostile host is bounded by the atomic session cap (`d4247ee`) across
  sequential and concurrent calls; the per-turn reply size cap remains a follow-up (§9).
- *Controls:* busy session → `turn_in_progress`; unknown session/turn → classified errors; no
  network listener in the core; MCP/ACP frontends must use stdio only by default.
- *Residual:* `confirmAdmission` and `trustAgents` are client-visible capabilities. The frontends
  need their own consent UI/threat note; this document will be revised when those PRs land.

### T13 — Malicious fake CLI outputs / test harness

- *Boundary:* the fake TUI (`test/fixtures/fake-freebuff.mjs`) is for tests only; it is not packaged
  (`files` in `package.json` limits the tarball to `dist`, README, LICENSE, CHANGELOG).
- *Control:* tolerant parsing, corrupt chat state rejected, fail-closed classifications; events are
  bounded at the session level.
- *Risk:* tests must not prove "passing the fake" means "safe against a hostile real CLI"; the live
  smoke runbook (`docs/runbooks/live-smoke.md`) covers live checks with the official binary.

### T14 — Product abuse cases the project explicitly refuses

- Reading, copying, pooling, or replaying Freebuff credentials or device signing.
- Reimplementing Freebuff backend HTTP/WebSocket endpoints or proxying other clients' requests.
- Imitating the CLI client allowlist / spoofing headers or fingerprints.
- Auto-approving Freebuff gates: login, ads/interstitials, quota windows, spend limits,
  `third_party_client_warning`.
- Multi-account rotation, account pools, or geo/IP evasion.
- Patching or forking the Freebuff binary, or shipping a patched CLI.
- Removing ads or altering the Desktop UI/runtime.
- Turning `/model`, `/reasoning`, or slash commands into automation (upstream #1934 shows the TUI
  picker is fragile and the bridge's v0.1 limit is the user's saved model).

If a future PR needs any of these to work, it is out of scope for the bridge and should be rejected
at review, not routed through configuration.

---

## 5. Data flows and retention

| Data | Direction | Retention | Notes |
| --- | --- | --- | --- |
| Prompt | host → bridge → PTY | bridge memory for the turn; UI screen | Cap 100k; control characters stripped |
| Chat file | disk → bridge | parsed snapshot per poll, not written | Read-only; never `log.jsonl` |
| Events | session → bridge → host | 2,000 most recent per session/bridge (finding #4 resolved); turns pruned by `maxStoredTurns`/`turnTtlMs`, cleared on `shutdown()` | Monotonic cursors preserved |
| Reply | session → bridge → host | kept in turn result | Verbatim by design; exemption documented (finding #6 resolved as docs) |
| Diagnostics | session → error hints | returned per error; debug lines via callback, redacted | `redactedTail` |
| Binary/config paths | status() | response only | No secrets; configDir is a path |
| Env | process → CLI child | process lifetime | Inherited intentionally; keep host env clean |

**No persistence by the bridge itself.** The only file writes are none; all chat-state access is
read-only. Frontend PRs must keep logs opt-in, bounded, and redacted per AGENTS.md.

---

## 6. What the bridge cannot enforce

1. Freebuff's own approval, login, ad, and quota behaviour — those stay the CLI's.
2. The host's consent UX: the host can always pass `confirmAdmission`/`trustAgents`; we can only
   make those opt-in and documented.
3. The model's actions inside the official CLI (including tools approved there); protection against
   prompt-injected repos is Freebuff's approval screen, not the bridge.
4. Same-user local attacks: any process running as the user can drive the CLI directly.
5. Integrity of the installed CLI binary.

---

## 7. Findings register (adversarial reviews: #14, #17, #19)

First pass on PR #14 (`5e2459e`), then fixes in `0331d62`, `1ddc3f4`, `3fe8448`, `557ed91`,
`f2bea96`, `d4247ee`, frontend fixes `755c36b` (MCP) / `ce47b2f` (ACP); re-reviews posted
2026-12-28 against the stack tip `ci/10-ci-checks` (`560d714`, final `36d8ff7`). PR #14 merged to
`main` at `2e6b2f5`; the final pass re-verified #13 both at `d4247ee` and on merged `main`
(`2e6b2f5`), with `f2bea96` re-run as the pre-fix negative control. A final independent red-team
pass on 2026-12-29 re-ran the #13 five-way `Promise.allSettled` `createSession` burst at `d4247ee`
(2 fulfilled / 3 `session_limit` / 2 sessions alive) and the full stack-tip suite at `36d8ff7`
(86/86 tests, typecheck clean, 0 vulns).

| Ref | Severity | Finding | Status | Where |
| --- | --- | --- | --- | --- |
| #1 | High → Medium residual → **resolved** | Confirmation heuristics matched composer/reply text; a prompt could spoof an admission prompt and cause Enter on a non-modal screen when consent is on. Modal-only matcher + Esc-hint pairing + pre-Enter re-check (`0331d62`); multiline composer echo now stripped from the screen snapshot before detection (`stripPromptEcho`, `557ed91`) with the exact payload as a regression test. **Re-verified `f2bea96`/stack tip: multiline payload completes, no confirmation; residual closed.** | **Resolved** — `0331d62`, `557ed91` | `src/session.ts`, `src/signals.ts` |
| #2 | Medium | Turn timeout did not cover the `onConfirmation()` await | **Resolved** — remaining deadline passed to `awaitConfirmation`; timeout dismisses modal, clears draft, no Enter; re-verified `timeout` at 382 ms with `timeoutMs=300` | `0331d62` (`src/session.ts`) |
| #3 | Medium | Pre-aborted AbortSignal still pasted and submitted the prompt | **Resolved** — abort checks before baseline, before paste, and between paste and Enter; re-verified 0 bytes reached the PTY | `0331d62` (`src/session.ts`) |
| #4 | Medium | `Bridge.turns` / `turn.events` unbounded; not cleared on shutdown; doc claim mismatch | **Resolved** — event cap on both session and bridge, `maxStoredTurns`/`turnTtlMs` pruning, `shutdown()` clears turns, architecture doc corrected; re-verified 0 turns after shutdown | `1ddc3f4` (`src/bridge.ts`, `docs/architecture.md`) |
| #5 | Medium | Composer/refusal/rate-limit screen heuristics could false-positive on normal assistant text | **Resolved** — screen gates run only before assistant text starts; `please wait`/`still working` removed from composer matcher | `0331d62` (`src/signals.ts`, `src/session.ts`) |
| #6 | Low | Event/reply text bypassed redaction while `redact.ts` claimed coverage | **Resolved as documentation** — deliberate exemption for model output/confirmation copy documented in `redact.ts` and architecture | `3fe8448` |
| #7 | Low | Any absolute workspace accepted from client; no root allowlist; basename chat-dir collision | **Resolved** — `FREEBUFF_BRIDGE_ALLOWED_ROOTS` / `allowedWorkspaceRoots` with realpath containment; basename collision documented | `1ddc3f4`, `3fe8448` (`src/bridge.ts`) |
| #8 | Low | Concurrent `start()` returned while still `starting` | **Resolved** — shared `startPromise` | `0331d62` (`src/session.ts`) |
| #9 | Nit | `confirmAdmission` caller contract and `docs/architecture.md:115` cap claim | **Resolved as docs** — cap claim corrected; `confirmAdmission` remains frontend-owned (MCP default off, ACP uses host permission request) | `3fe8448` |
| #10 | Medium | `maxSessions` was not a hard cap for concurrently active sessions. Hard check added in `Bridge.createSession` with `session_limit` (`f2bea96`), and the remaining concurrency race closed by `pendingSessionStarts` (`d4247ee`, #13). Sequential and burst repros now enforce the cap. | **Resolved** — `f2bea96`, `d4247ee` | `src/bridge.ts` |
| #11 | Medium | ACP passed `autoPrune: false`, which skipped pruning and therefore the `maxSessions` cap; repeated `session/new` could spawn unbounded PTYs | **Resolved** — the hard cap check runs even when `autoPrune` is false (`f2bea96`) and is now atomic under concurrency (`d4247ee`); sequential and burst repros enforce the cap | `f2bea96`, `d4247ee` (`src/bridge.ts`, `src/acp-server.ts`) |
| #12 | Low | MCP `errorResult()` text block and ACP `requestErrorFromBridge` messages used unredacted `error.message`/`hint` (structured content was redacted) | **Resolved** — `redactString` now applied to MCP text/hints and to ACP messages/hints/details, with regression tests | `755c36b` (`src/mcp-server.ts`), `ce47b2f` (`src/acp-server.ts`) |
| #13 | Medium | The `maxSessions` check in `Bridge.createSession` read `sessions.size` before `await session.start()`, so concurrent calls all passed the check and spawned past the cap | **Resolved** — synchronous `pendingSessionStarts` reservation before PTY boot (released in `finally`; check is `sessions.size + pendingSessionStarts >= maxSessions`) + 5-way `Promise.allSettled` burst test. Re-verified `d4247ee` + stack tip `36d8ff7` (2026-12-28) and again in the final red-team pass (2026-12-29): `maxSessions=2`, 5 parallel `createSession` calls → **2 fulfilled, 3 `session_limit`, 2 sessions alive**; 5 parallel `startTurn` on one session → 1 fulfilled, 4 `turn_in_progress` | `d4247ee` (`src/bridge.ts`) |

**First-pass review evidence (`5e2459e`):** `npm ci --ignore-scripts` (0 vulns), `npm run typecheck`
(clean), `npm test` 53/53 pass, and targeted repros from `/tmp/review-capy` (not committed):
pre-aborted prompt reached PTY; confirmation timeout stayed pending after 1,500 ms with a 300 ms
turn timeout; two turns retained after shutdown; a legitimate prompt containing
`Enter: confirm and send` produced `needs_user_confirmation`; a fake-CLI grandchild was reaped after
`terminate()`. Full text is on PR #14.

**Re-review evidence (`3fe8448`, 2026-12-28):** `npm run typecheck` clean, `npm test` 61/61 pass;
#2/#3/#4 repros pass.

**Second re-review (`f2bea96` / stack tip `560d714`, 2026-12-28):** core typecheck clean, 63/63
tests pass; stack tip (`ci/10-ci-checks`) 0 vulns, typecheck clean, 85/85 tests pass. #1 multiline
repro now `completed` with no confirmation; #10/#11 sequential cap holds; #13 concurrent burst
still bypassed the cap at that commit (5 parallel creates at `maxSessions=2` → 5 sessions alive).
#12 redaction confirmed in `755c36b` / `ce47b2f`.

**Final re-review (`d4247ee` / merged `main` `2e6b2f5` / stack tip `36d8ff7`, 2026-12-28):** core
`npm ci` 0 vulns, typecheck clean, **64/64** tests pass; stack tip `npm ci` 0 vulns, typecheck
clean, **86/86** tests pass. #13 burst repro (`maxSessions=2`, 5 parallel `createSession`) now
`fulfilled=2, rejected=3 (session_limit), sessions alive=2`; the same burst as parallel
`runTurnAndWait` gives the same result. Negative control: the identical repro at `f2bea96`
(pre-fix) still yields 5 fulfilled / 5 alive, confirming the burst test catches the race. #1
multiline repro still completes. All findings #1–#13 are resolved.

**Final red-team verification (`d4247ee` / stack tip `36d8ff7`, 2026-12-29, `/tmp/fb-final-capy`):**
`npm ci --ignore-scripts` 0 vulns, typecheck clean; core `test/bridge.test.ts` 11/11 pass and stack
tip `npm test` **86/86** pass. Burst repro (`maxSessions=2`, `pollIntervalMs=25`, 5 parallel
`Promise.allSettled` `createSession`): **2 fulfilled, 3 rejected with `BridgeError`
`session_limit`, `listSessions().length === 2`**; 5 parallel `startTurn` on one session: **1
fulfilled, 4 rejected with `turn_in_progress`**. No source edits were made in this pass.

**Blockers:** none. No open High, Medium, or Low findings remain in this register.

---

## 8. Verification log

| Check | Date | Result |
| --- | --- | --- |
| `npm ci --ignore-scripts` on #14 (`5e2459e`) | 2026-12-28 | 0 vulnerabilities `[V]` |
| `npm run typecheck` on #14 (`5e2459e`) | 2026-12-28 | clean `[V]` |
| `npm test` on #14 (`5e2459e`) | 2026-12-28 | 53 pass / 0 fail `[V]` |
| `npm pack --dry-run` on #14 (`5e2459e`) | 2026-12-28 | 36 files, only `dist`, `README.md`, `LICENSE`, `package.json` `[V]` |
| `npm pack --dry-run` on `main` | 2026-12-28 | N/A — core not merged yet (no `package.json` on main) `[V]` |
| Reaped grandchild after `terminate()` | 2026-12-28 | not alive `[V]` |
| Re-review #14 (`3fe8448`): typecheck + tests | 2026-12-28 | clean; **61 pass / 0 fail** `[V]` |
| Re-review #14 repros | 2026-12-28 | #2 timeout 382 ms; #3 zero PTY bytes; #4 0 turns after shutdown; #1 single-line fixed, multiline residual `needs_user_confirmation` `[V]` |
| #17 MCP (`8da18e2`): `npm ci`, typecheck, tests | 2026-12-28 | 0 vulns; clean; **67 pass / 0 fail** `[V]` |
| #19 ACP (`d297a8b`): `npm ci`, typecheck, tests | 2026-12-28 | 0 vulns; clean; **74 pass / 0 fail** `[V]` |
| #10 active-session cap repro (#14/#17) | 2026-12-28 | `maxSessions=2`, 3 parallel `hang` turns → 3 sessions alive `[V]` |
| #11 ACP `autoPrune:false` repro (#19) | 2026-12-28 | `maxSessions=4`, 6 sessions alive `[V]` |
| Re-review #14 (`f2bea96`): typecheck + tests | 2026-12-28 | clean; **63 pass / 0 fail** `[V]` |
| Stack tip `ci/10-ci-checks` (`560d714`): npm ci, typecheck, tests | 2026-12-28 | 0 vulns; clean; **85 pass / 0 fail** `[V]` |
| #1 multiline repro at `f2bea96`/stack tip | 2026-12-28 | `completed`, no confirmation `[V]` |
| #10/#11 sequential cap at `f2bea96` | 2026-12-28 | cap holds sequentially (2 sessions kept; 3rd rejected/evicted) `[V]` |
| #13 concurrent burst pre-fix (`f2bea96`) | 2026-12-28 | `maxSessions=2`, 5 parallel `createSession` → **5 fulfilled, 5 sessions alive** (negative control) `[V]` |
| Final re-review #14 (`d4247ee`, merged `main` `2e6b2f5`): npm ci, typecheck, tests | 2026-12-28 | 0 vulns; clean; **64 pass / 0 fail**; `test/bridge.test.ts` 11/11 `[V]` |
| Final stack tip `ci/10-ci-checks` (`36d8ff7`): npm ci, typecheck, tests | 2026-12-28 | 0 vulns; clean; **86 pass / 0 fail** `[V]` |
| #13 burst fix at `d4247ee` | 2026-12-28 | `maxSessions=2`, 5 parallel `createSession` → **2 fulfilled, 3 `session_limit`, 2 sessions alive**; 5 parallel `runTurnAndWait` → same (2 fulfilled, 3 `session_limit`, 2 alive) `[V]` |
| #13 negative control at `f2bea96` | 2026-12-28 | same burst repro before the fix → **5 fulfilled, 5 sessions alive** `[V]` |
| Final red-team #14 (`d4247ee`): `npm ci`, typecheck, `test/bridge.test.ts` | 2026-12-29 | 0 vulns; clean; **11 pass / 0 fail** `[V]` |
| #13 five-way `Promise.allSettled` burst at `d4247ee` | 2026-12-29 | `maxSessions=2`, 5 parallel `createSession` → **2 fulfilled, 3 `session_limit`, 2 sessions alive** `[V]` |
| #13 parallel `startTurn` at `d4247ee` | 2026-12-29 | 5 parallel starts on one session → **1 fulfilled, 4 `turn_in_progress`** `[V]` |
| Stack tip `ci/10-ci-checks` (`36d8ff7`): `npm ci`, `npm audit`, typecheck, `npm test` | 2026-12-29 | 0 vulns; clean; **86 pass / 0 fail** `[V]` |
| Fake-CLI-only caveat | — | no live signed-in turn was run on this device; see `docs/runbooks/live-smoke.md` |

Update this table when #14/#17/#19 merge and after the live smoke run.

---

## 9. Follow-ups (owner: whoever owns the next PR)

1. Add a byte cap per turn reply/event and consider hardening `TerminalScreen`'s CSI accumulator.
2. Add `SECURITY.md` if the project wants a disclosure path (issue tracker is private; no email yet).
3. Keep the `confirmAdmission` handshake test for the MCP/ACP frontends (default off; ACP host
   permission must select `allow-once`), and keep stdio-only defaults.
4. Keep the "do not copy" boundary from `docs/research/landscape.md` §8 linked from the README.
5. Completed in this cycle: #1 residual (`557ed91`), #2–#9 (`0331d62`, `1ddc3f4`, `3fe8448`),
   #10/#11 (`f2bea96`), #12 (`755c36b`, `ce47b2f`), #13 (`d4247ee`).
---

## 10. References

- `docs/research/upstream-protocol.md` — upstream contract and trust boundary evidence.
- `docs/research/landscape.md` §3/§8 — proxy category and the do-not-copy list.
- PR #14 review and re-review comments (2026-12-28) — severity-tagged findings with repros and
  fix verification (`0331d62`, `1ddc3f4`, `3fe8448`).
- PR #17 and PR #19 security review comments (2026-12-28) — frontend findings #10–#12.
- `AGENTS.md` — product guardrails; `docs/architecture.md` — module and event contract.
