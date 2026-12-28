# Threat Model — Freebuff Bridge

**Owner:** Capy · **Issue:** #8 · **Baseline:** core PR #14 (`feat/4-core-session-runner` @ `5e2459e`) ·
**Date:** 2026-12-28.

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
- *Residual:* prompt text is rendered in the composer and can therefore trigger screen-based
  confirmation/gate heuristics — see **#1** and **#5** below. This is a live **High** (`[V]` repro).

### T2 — Terminal injection via workspace path, cwd, args or env

- *Control:* spawn takes `(binary, ['--trust-agents'?], {cwd, env})` — no shell, no string
  concatenation; `cwd` is `fs.statSync`-checked as a directory; no prompt-derived args.
- *Gap:* `resolveWorkspace` accepts any absolute directory from the caller (`src/bridge.ts:139-150`);
  there is no allowlist or symlink-escape policy; `cwd` is a client-controlled value. Documented
  trust assumption; flagged **#7 Low** (`[V]`).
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
- *Finding #1 High:* detection runs on every visible line including the composer and streaming
  reply, so prompt text can spoof an admission/retry modal; with consent set, the bridge writes
  Enter on a screen that may have no modal. Repro in the PR #14 review. Re-verify modal layout and
  re-check immediately before Enter.
- *Finding #9 nit:* `confirmAdmission` is caller-supplied. Frontends must not enable it by default
  or without a user action; add a test for the frontend handshake.
- *Accepted:* the bridge cannot verify that the *human* consented through the host; that is a
  frontend responsibility.

### T8 — Cancellation / timeout races

- *Control:* one active turn per session (state check before any await); abort checked at turn
  loop top and during confirmation; cancellation sends Ctrl-C, waits, retries, then terminates;
  turn timeout returns `timeout` with partial text; `shutdown` aborts all turns (`[V]` tests).
- *Finding #2 Medium:* turn timeout does not cover the `onConfirmation` await; a never-settling
  callback holds the turn and session in `working` forever unless the caller aborts.
- *Finding #3 Medium:* a pre-aborted signal still pastes and submits the prompt before the first
  abort check; this can start a CLI session even for a cancelled call.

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
- *Finding #4 Medium:* `Bridge.turns` is never pruned and `turn.events` is uncapped on the bridge
  path (2,000 only applies to `TurnResult.events`), and `shutdown()` leaves `turns` in memory.
  `getTurn(turnId, 0)` can return the whole uncapped list.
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
| Events | session → bridge → host | **currently unbounded in `Bridge.turns` (finding #4)**; 2,000 in `TurnResult.events` | Follow-up: cap and TTL |
| Reply | session → bridge → host | kept in turn result | Unredacted by design (finding #6 doc gap) |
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

## 7. Findings register (adversarial review, PR #14)

| Ref | Severity | Finding | Status | Where |
| --- | --- | --- | --- | --- |
| #1 | High | Confirmation heuristics match composer/reply text; prompt can spoof an admission prompt and cause Enter on a non-modal screen when consent is on | Open — review comment on #14 | `src/session.ts:426-480`, `src/signals.ts:61-83` |
| #2 | Medium | Turn timeout does not cover `onConfirmation()` await; stalled confirmation wedges turn | Open | `src/session.ts:339-357`, `523` |
| #3 | Medium | Pre-aborted AbortSignal still pastes and submits the prompt | Open | `src/session.ts:359-369` |
| #4 | Medium | `Bridge.turns` and `turn.events` unbounded; not cleared on shutdown; doc claim mismatch | Open | `src/bridge.ts:332-340`, `449-461`; `docs/architecture.md:115` |
| #5 | Medium | Composer/refusal/rate-limit screen heuristics can false-positive on normal assistant text | Open | `src/signals.ts:15-59`, `85-87`; `src/session.ts:494-515` |
| #6 | Low | Event/reply text bypasses redaction while `redact.ts` claims coverage | Open — doc decision needed | `src/redact.ts:3-6`, `src/session.ts:401-414` |
| #7 | Low | Any absolute workspace accepted from client; no root allowlist; basename chat-dir collision | Open — document or add option | `src/bridge.ts:139-150`, `src/chat-store.ts:81-88` |
| #8 | Low | Concurrent `start()` returns while still `starting` | Open | `src/session.ts:179-180` |
| #9 | Nit | `confirmAdmission` caller contract and `docs/architecture.md:115` cap claim | Open | `src/bridge.ts:320-321` |

Review evidence: `npm ci --ignore-scripts` (0 vulns), `npm run typecheck` (clean), `npm test`
(53/53 pass), and targeted repros run from `/tmp/review-capy` (not committed): pre-aborted prompt
reached PTY; confirmation timeout stayed pending after 1,500 ms with a 300 ms turn timeout; two
turns retained after shutdown; a legitimate prompt containing `Enter: confirm and send` produced
`needs_user_confirmation`; a fake-CLI grandchild was reaped after `terminate()`. The full review
text with repro snippets is on PR #14.

**Blockers for merging the core:** none from the guardrail perspective; #1 should be fixed or
explicitly accepted with a test before frontends expose `confirmAdmission`.

---

## 8. Verification log

| Check | Date | Result |
| --- | --- | --- |
| `npm ci --ignore-scripts` on #14 | 2026-12-28 | 0 vulnerabilities `[V]` |
| `npm run typecheck` on #14 | 2026-12-28 | clean `[V]` |
| `npm test` on #14 | 2026-12-28 | 53 pass / 0 fail `[V]` |
| `npm pack --dry-run` on #14 | 2026-12-28 | 36 files, only `dist`, `README.md`, `LICENSE`, `package.json` `[V]` |
| `npm pack --dry-run` on `main` | 2026-12-28 | N/A — core not merged yet (no `package.json` on main) `[V]` |
| Reaped grandchild after `terminate()` | 2026-12-28 | not alive `[V]` |
| Fake-CLI-only caveat | — | no live signed-in turn was run on this device; see `docs/runbooks/live-smoke.md` |

Update this table when MCP/ACP PRs land, when the core findings are fixed, and after the live smoke
run.

---

## 9. Follow-ups (owner: whoever owns the next PR)

1. Fix #1 and add a regression test: confirmation detection on a fake screen with composer text and
   reply text, plus re-check before Enter.
2. Bound bridge events and finished-turn retention (#4); update `docs/architecture.md:115`.
3. Apply the deadline to `awaitConfirmation` (#2) and check `signal.aborted` before PTY writes (#3).
4. Decide and document the redaction policy for model output (#6); add `SECURITY.md` if the project
   wants a disclosure path (issue tracker is private; no email yet).
5. When adding the MCP/ACP frontends: repeat this review with the frontend as an untrusted client,
   add the `confirmAdmission` handshake test (#9), and keep stdio-only defaults.
6. Keep the "do not copy" boundary from `docs/research/landscape.md` §8 linked from the README.

---

## 10. References

- `docs/research/upstream-protocol.md` — upstream contract and trust boundary evidence.
- `docs/research/landscape.md` §3/§8 — proxy category and the do-not-copy list.
- PR #14 review comment (2026-12-28) — severity-tagged findings with repros.
- `AGENTS.md` — product guardrails; `docs/architecture.md` — module and event contract.
