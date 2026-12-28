# Upstream Freebuff CLI/ACP Protocol and Automation Contract

Status: research v1 · Owner: **Codex** · Issue: [#1](https://github.com/10xdev4u-alt/freebuff-bridge/issues/1) · 2026-12-27

Sources: upstream snapshot `CodebuffAI/freebuff@ebd3b20e` (2026-12-27, "Sync public snapshot from
freebuff-private"), npm `freebuff@0.2.39`, the upstream issue/PR record via the GitHub API, and the
local launcher `freebuff@0.0.180` (`/usr/lib/node_modules/freebuff`) for comparison only.

User-facing docs are read from **<https://freebuff.com/docs>** (HTTP 200). The earlier
`docs.freebuff.page` host returns HTTP 404 at every path tried, so it is **not** cited as a source
anywhere below; the product's own `sameAs` metadata still names it, and it should be re-checked
before being used again. Re-verification commands and dates are in [Sources](#sources).

**Verified** = read directly here. **Reported** = stated by upstream/third parties. **Inferred** =
our reasoning. No signed-in session, no credential access, and no backend calls were made; the gaps
that need a live build are in the open-questions section at the end.

---

## 1. Shipped surface (`freebuff@0.2.39`)

**Verified**, `cli/src/cli-args.ts` is 83 lines and defines exactly:

| Surface | Line | Behaviour |
| --- | --- | --- |
| `-v, --version` | 47 | Print version, exit. |
| `--continue [conversation-id]` | 48 | Resume a chat; no id → most recently saved chat. |
| `--cwd <directory>` | 52 | Working directory. |
| `--trust-agents` | 56 | Load repo `.agents` + `mcp.json` without the trust prompt (CI opt-in). |
| `[command]` | 60 | Choices are exactly `login`, `doctor`, `/import`. |
| `-h, --help` | 65 | Usage. |

Anything else is a commander error and non-zero exit. **Absent** (verified in the parser and help
text): `--acp`, `-p`/`--print`, `--json`/`--output-format`, headless/one-shot, `[prompt...]`
positional, stdin prompt, `--agent`/`--max`/`--plan`. #947 and #1477 quote the same refusals on older
builds (`error: unknown option '-p'`; `command-argument value 'say hi' is invalid for argument
'command'`), and both are still open, so the surface has not changed since.

**Commands**: `freebuff login` runs `runPlainLogin()` (`cli/src/login/plain-login.ts:23-110`), a
non-TUI SSH-friendly flow that prints `Freebuff Login`, `Open this URL in your browser to log in:`,
the URL and `Waiting for login...`, then `✓ Logged in as <name> (<email>)`. It is the only auth path
that needs no TTY. `freebuff doctor` prints a redacted read-only report and exits 1 on any error
(`cli/src/doctor/index.ts:14-40`). `/import` is intercepted before the login gate
(`cli/src/entry.ts:11-22`). In-TUI slash commands (`cli/src/commands/command-registry.ts`) include
`exit`/`quit`/`q`, `new`/`clear`/`reset`, `login`, `logout`, `model`, `reasoning`, `end-session`,
`history`, `compact`, `help`, `bash`, `init`, `plan`, `review`, `queue`, `todo`, `byok` and skills.

**Launcher, not the agent** — verified from the npm tarball (30,513 B, 5 files, only dep `tar@^7`):
`bin.freebuff → index.js → cli/release-core/launcher.js`, which downloads the native binary from
`${origin}/api/releases/download/<version>/<file>` (`launcher.js:1269`; origin restricted to
`codebuff.com`/`freebuff.com`, `launcher.js:41-52`) and verifies a per-target sha256 from
`package.json.binaryChecksums` (8 targets incl. `*-baseline`). `FREEBUFF_BINARY_TARGET` preselects a
baseline build. **Launcher and binary versions differ** (local launcher `0.0.180` vs the CLI
`0.2.39`), so never gate features on the launcher string.

**Config dir** — verified, `cli/src/utils/config-dir.ts:18-38`: default `~/.config/manicode`
(`-<env>` on non-prod), override `FREEBUFF_CONFIG_DIR` which **must be absolute** or the CLI throws
(`config-dir.ts:20-25`); mode is clamped to `0700` (`:41-63`). Chats live under
`<config>/projects/<basename-of-root>/chats/<chatId>/` (`cli/src/project-files.ts:54-96`), where
`<chatId>` is an ISO timestamp with `:` replaced by `-`.

---

## 2. ACP history and status

| Item | State (2026-12-27) | Decision relevance |
| --- | --- | --- |
| [#319](https://github.com/CodebuffAI/freebuff/issues/319) ACP support | Open since 2025-09-27, 19 👍, no maintainer decision | Demand exists, nothing shipped. |
| [#947](https://github.com/CodebuffAI/freebuff/issues/947) headless/print + SDK token | Open since 2026-08-06 | No headless path either. |
| [#1477](https://github.com/CodebuffAI/freebuff/issues/1477) positional prompt (a PR) | Open since 2026-10-03 | Would remove typing the first prompt. |
| [#1799](https://github.com/CodebuffAI/freebuff/issues/1799) `--acp` design | Open since 2026-12-04, 5 comments | Canonical design thread; no yes/no. |
| [#1934](https://github.com/CodebuffAI/freebuff/issues/1934) `/model` automation fails | Open since 2026-12-20 | Proof screen-driving pickers is fragile. |
| [PR #1611](https://github.com/CodebuffAI/freebuff/pull/1611) `--acp` stdio | Closed, unmerged | Reference stdio surface. |
| [PR #1672](https://github.com/CodebuffAI/freebuff/pull/1672) ACP free-mode | Closed, unmerged | Admission/host fixes. |
| [PR #1789](https://github.com/CodebuffAI/freebuff/pull/1789) ACP + free-mode | Closed, unmerged (27 files, +4,089) | Rejected on scope/provenance/size, not design. |
| [PR #1808](https://github.com/CodebuffAI/freebuff/pull/1808) lowercase UA | Open | Prerequisite for in-tree ACP requests. |
| [PR #1809](https://github.com/CodebuffAI/freebuff/pull/1809) fail-closed `toolApproval` | Open | Needed for ACP permissions. |

**Reported** — maintainer posture (#1799): no approval of `--acp`; accepted public PRs are *ported
into the private tree* rather than merged in the open repo, which is why three good ACP PRs sit
closed with no merge. A 2026-12-25 request for a decision went unanswered.

**Reported** — what hosts asked for: T3 Code says a published `freebuff --acp` needs **zero** client
changes and that an external wrapper "is not an option" (2026-12-07); Orca already reads
`chats/<id>/chat-messages.json` and registers `freebuff --acp` but version-gates it because 0.2.39
has no ACP tokens at all (2026-12-13); T3's maintainer wants `available_commands_update` after
`session/new` for its `$` skills menu (2026-12-17).

**Inferred** — if it ships, the native surface will match the #1799 v1 proposal: `initialize`,
`session/new`, `session/prompt`, `session/cancel`, `session/set_mode`; NDJSON JSON-RPC on stdio;
stdout protocol-only; in-memory sessions; the CLI login is the auth; `--acp` implies
`--trust-agents`. Design the front-ends so this can replace the PTY path later.

---

## 3. Trust boundary

**Reported** (#1799 author, who built the closed ACP attempts): an external wrapper driving free mode
is refused by the backend with `third_party_client_warning` **and the account takes a strike**; a
self-compiled build is refused too. Hence "a separate ACP package is not viable for free mode: the
server has to be inside the official binary, using the same admission, instance metadata and device
signing as the TUI". #1789 accordingly reused `callFreebuffSession` instead of reimplementing the wire
path.

**Inferred**: the check is server-side and keyed on something only the official binary can present
(client identity and/or device signing). The public snapshot does not contain it, so we treat it as
opaque and absolute.

Why we do not route around it: a refusal lands on *the user's account* as a strike, so a bridge that
triggers it is worse than none. Copying credentials, replaying tokens, imitating client identity, or
patching the binary all turn "drives the product" into "impersonates the product", and all of those
are detectable.

| The bridge may | The bridge may not |
| --- | --- |
| Spawn the installed official `freebuff` binary. | Read/copy/pool/replay `credentials.json`, tokens, fingerprints. |
| Allocate a PTY and type/Enter/Esc/Ctrl-C like a human. | Call Freebuff HTTP/WebSocket endpoints directly. |
| Read the CLI's own chat state to detect completion. | Imitate client identity, device signing, or user-agent. |
| Set documented env (`FREEBUFF_CONFIG_DIR`) and `--cwd`/`--continue`. | Patch/re-sign the binary or alter its network behaviour. |
| Surface login/ads/quota/approvals and refuse when Freebuff refuses. | Press Enter for the user on spend/admission/approval. |
| Local stdio by default; opt-in, redacted, bounded logs. | Look like a second official client to the backend. |

**Corollary**: first-send admission, ad proposals, takeover and spend prompts are *human decisions*.
v0.1 surfaces and waits; it never confirms them.

---

## 4. Driving the TUI

**Verified** via Freebuff's own e2e harness (`freebuff/e2e/utils/freebuff-session.ts`), which is the
best public statement of the terminal contract:

- Ready marker: `FREEBUFF_CHAT_READY_TEXT = 'for history'` (`:10`) — the **second** footer line; the
  cwd line above can wrap and split strings.
- Boot signals (any one, `:13-27`): ASCII logo `█████╗  ██████╔╝`, `for history`,
  `/model to change`, `Start coding for free`, `Enter a coding task`, `Pick a model to start`,
  `Free mode isn't available`, `Press ENTER to login`, `Open this URL`,
  `will run commands on your behalf`.
- `waitForReady` (`:130-149`) is only a ≥5-non-empty-line fallback — prefer the explicit signals.
- Their tests run in tmux at 120×30; the model picker needs more height (the live test uses 50).

**Verified**: the login screen renders `Press ENTER to login...`
(`cli/src/components/login-modal.tsx:370`) and `Freebuff will run commands on your behalf`
(`cli/src/components/chat-header.tsx:59`).

**Verified** submission behaviour (`freebuff/e2e/tests/live-turn.e2e.test.ts`): type + Enter submits;
the **first** send admits the session and may raise a box with `Enter: confirm and send` or
`Esc: back to draft` (`:36-40`; `freebuff-chat-controls.tsx:219`); a failed admission shows
`Enter: retry`; a stale live session shows `Enter: take over`. Upstream's smoke retries `retry` up to
3× with backoff and **fails immediately** on `take over`, because that means someone else's session
is still open (`:157-195`). The composer is a live editor: a stray Enter submits and **starts a
billed session**, which is exactly #1934's dominant failure.

| Action | Key/command | Evidence |
| --- | --- | --- |
| Cancel turn | Ctrl-C | `live-turn.e2e.test.ts:213-219` |
| Dismiss modal/picker | Esc | `Esc: back to draft`, `Esc cancel` |
| Exit cleanly | `/exit`, `/quit`, `/q` → `exitCliCleanly()` flushes state | `command-registry.ts:407-412`, `utils/exit-cleanly.ts` |
| End paid session | `/end-session` → `Ending session.` | `live-turn.e2e.test.ts:288-300` |

**Verified**: there is no machine-readable "turn finished" line; upstream judges completion by the
expected answer appearing or by the UI going idle.

### 4.1 On-disk chat state — the better completion signal

**Verified** under `<config>/projects/<slug>/chats/<chatId>/`:

| File | Shape | Use |
| --- | --- | --- |
| `chat-messages.json` | JSON **array** of `ChatMessage` (`[]`, never `null`) | Authoritative transcript; the last assistant message carries completion flags. |
| `run-state.json` | JSON **object**; `RunState = { sessionState?, output, traceSessionId, inference? }` (`sdk/src/run-state.ts:68-76`) | In-flight vs settled. |
| `chat-meta.json` | `{ messageCount, firstPrompt, messagesSize, messagesMtimeMs }`, bound to the messages file's size/mtime (`cli/src/utils/chat-meta.ts:11-30`) | Cheap growth poll; a stale sidecar is rejected. |
| `log.jsonl` | JSONL diagnostics | Redaction-sensitive; opt-in only. |

`ChatMessage` has `isComplete?: boolean` and `isCompletion?: boolean`
(`cli/src/types/chat.ts:249-252`), and `ChatVariant` is `'ai' | 'user' | 'agent' | 'error'`
(`chat.ts:12`) — so "assistant" means `variant === 'ai'`, **not** `!== 'user'`. Writes are atomic
(`writeFileAtomic`). `--continue` with no id ranks chats by the newest `run-state.json` /
`chat-messages.json` **mtime**, not directory mtime (`project-files.ts:71-90`).

**Inferred**: poll `chat-meta.json` first and read `chat-messages.json` only when it changes; treat a
fresh launch's empty chat dir as a trap and rank by file, mirroring upstream.

### 4.2 What we will not automate (#1934)

**Reported** (v0.2.39, 23 h window, 119 spans): 108× `the input box is not empty and could not be
cleared` (typing into unknown content can submit and bill) and 11× `could not reach model '<MODEL>'
in the picker after 45 presses` (`glm-5.3-flash`, `solar-pro4`, `deepseek-v4-flash-fast`).

**Decision (lead)**: **model selection is out of scope for v0.1.** Use the model the user already
selected; optionally *read* it from the footer or chat state for display only; never open `/model`.
Same for `/reasoning`, `/byok` and every other picker.

---

## 5. Recommended v0.1 runner contract

Conservative by design: automate only the unambiguous path, and fail closed on anything that looks
like a human decision. OpenCode should implement against this section.

### 5.1 Spawn

```
argv:  [ resolved 'freebuff' ]          # add ["--continue", id] only when resuming
cwd:   user's project root (must exist)
env:   inherit; set FREEBUFF_CONFIG_DIR only when isolating (tests) — see 5.9
stdio: PTY (node-pty/bun), TERM=xterm-256color, COLUMNS=120, LINES=40
```

- Resolve the binary from `PATH`; never bundle or vendor it. Missing → `freebuff_not_installed`.
- Never add `--trust-agents` without an explicit per-project opt-in; the trust prompt is a human
  decision.
- Use either the PTY `cwd` or `--cwd`, not both.
- One PTY child per session — the CLI keeps global state, so no sharing.

### 5.2 Readiness state machine

`starting` → (`login_required` | `at_landing`) → `ready` → `awaiting_admission` → `working` → `done`
→ `exited`.

- `login_required`: `Press ENTER to login` seen → terminal `signed_out`; never press Enter.
- `at_landing`: `Pick a model to start` / `Start coding for free` / `Enter a coding task`.
- `ready`: `for history` or `/model to change`.
- Timeouts: boot 30 s (allow one 120 s cold-download attempt), admission 30 s, turn 300 s
  (configurable).
- Match on ANSI-stripped pane text; keep the raw text for diagnostics.

### 5.3 Prompt submission

1. Require `ready` (or `at_landing` with a proven-empty composer).
2. **Prove the composer is empty first** (Ctrl-U/Ctrl-C, then verify nothing changed). If that cannot
   be proven → `composer_not_empty`. This is the #1934 lesson.
3. Paste the prompt as one block (bracketed paste where supported), then send one Enter.
4. Reject prompts starting with `/` — that is a CLI command, not a task.
5. Never embed a trailing newline in the text; the Enter is the submit.

### 5.4 Confirmations

| Box copy | Action |
| --- | --- |
| `Enter: confirm and send` | Do **not** press Enter → `needs_user_confirmation`; surface the copy. An explicit user "yes" may map to Enter. |
| `Enter: retry` | Surface it; an explicit retry maps to Enter. |
| `Enter: take over` | Fail → `session_takeover_required`. |
| `Esc: back to draft` | Available to cancel. |
| Unknown `Enter:` hint | Fail closed → `unknown_confirmation`. |

### 5.5 Completion detection

Primary = disk, secondary = screen.

1. After submit, resolve the active chat dir as the newest `chats/<id>` by `chat-messages.json` /
   `run-state.json` mtime (mirror `project-files.ts:71-90`).
2. Poll every 500 ms via `chat-meta.json`; when `messageCount`/`messagesMtimeMs` change, read
   `chat-messages.json`.
3. Done when the last message is `variant === 'ai'` (or `'agent'`) with `isComplete === true` (or
   `isCompletion === true`) and no newer in-flight run state.
4. Return the concatenated assistant `content`/text blocks in order; keep tool blocks for host events.
5. Fallback when the files are unavailable: screen idle ≥2 s with the footer visible → take the last
   assistant text from the pane and mark `degraded_screen_scrape`.
6. Never conclude completion from silence alone.

### 5.6 Cancel / timeout / shutdown

| Need | Action |
| --- | --- |
| Cancel turn | Ctrl-C; wait 2 s; Ctrl-C again; `/exit` if still alive. |
| Escape modal | Esc; after the admission box also Ctrl-C to clear held input. |
| Shutdown | `/exit` (flushes), 5 s wait, SIGTERM, SIGKILL after 3 s. |
| Timeout | Cancel, return partial text + `timeout`, still shut down gracefully. |
| Crash/EOF | `crash` with the pane tail. |
| End paid session | `/end-session`, wait for `Ending session.`. |

Always reap the child; leave no PTY or tmux session behind.

### 5.7 Error classification

| Code | Trigger |
| --- | --- |
| `freebuff_not_installed` | not on `PATH`. |
| `signed_out` | `Press ENTER to login` (`login-modal.tsx:370`). |
| `rate_limited` | 429 `free_mode_rate_limited` or the branded copy (`error-handling.ts:127-155`). |
| `spend_limit` | `FREEBUFF_TURN_SPEND_LIMIT_ERROR_CODE` copy (`error-handling.ts:136-141`). |
| `needs_user_confirmation` | admission box. |
| `session_takeover_required` | takeover box. |
| `composer_not_empty` | empty-composer proof failed. |
| `timeout` | cap exceeded. |
| `crash` | non-zero exit / PTY EOF mid-turn. |
| `unknown_confirmation` | unrecognized `Enter:` prompt. |

Return the code plus the last ~40 ANSI-stripped lines; redact emails, tokens and
`Authorization`-shaped strings.

### 5.8 Not automated in v0.1

Pickers (`/model`, `/reasoning`, `/byok`), login, ads and ad proposals, spend confirmation, takeover,
`--trust-agents` without opt-in, any read or forward of `credentials.json`/`log.jsonl`, and concurrent
turns in one PTY.

### 5.9 Config-dir policy

- **Tests / fake CLI**: a temp `FREEBUFF_CONFIG_DIR` always.
- **Product**: the user's real config so login, ads, quota and history stay theirs; log the resolved
  path (presence only). Do not create a parallel profile that would look like a second client.

### 5.10 Fake-CLI fixture requirements

One PTY script with env-selected modes, covering every branch:

1. **Boot**: logo then a footer with `for history` + `/model to change` after a delay; a slow-boot
   mode (~45 s) for the boot timeout.
2. **Login gate**: `Press ENTER to login...` and wait → `signed_out`.
3. **Landing**: `Pick a model to start` / `Start coding for free`, accepting a prompt.
4. **Echo turn**: after Enter, stream tokens, then write `chat-messages.json` (last element
   `variant:'ai'`, `isComplete:true`) plus `chat-meta.json` after N ms — disk lags screen on purpose.
5. **Admission**: the first send prints `Enter: confirm and send` / `Esc: back to draft` and requires
   Enter.
6. **Retry/takeover**: `Enter: retry` then success after K retries; a separate takeover mode errors.
7. **Dirty composer**: refuses to clear → `composer_not_empty`.
8. **Rate/spend limit**: the branded copy → `rate_limited` / `spend_limit`.
9. **Hang**: accept the prompt, never finish → timeout + cancel path.
10. **Crash**: exit 1 mid-turn after partial output.
11. **Exit**: `/exit` flushes and exits 0 in <200 ms.
12. **Chat dir**: create `projects/<slug>/chats/<iso-id>/` with `:`→`-`, plus a newer *empty* dir at
    launch, to prove file-mtime ranking.
13. **ANSI**: colours and cursor moves to exercise the stripper.
14. **Corruption**: `null`/torn `chat-messages.json` must not read as a finished turn.

Assertions the suite must make: the correct code per mode; no stray Enter in confirmation modes; the
real config dir is never read; the child is reaped; no leftovers; a fake email/token is redacted.

---

## 6. Open questions / live checks

These need a signed-in, allowlisted binary:

1. Cold-boot time on slow links (does the download push `for history` past 120 s?).
2. A reliable empty-composer check (T3 Code failed at this).
3. Lag between the final screen and `isComplete` on disk.
4. Admission copy matrix across models/regions (full vs limited access).
5. Real 429 copy on a limited account.
6. Whether `/end-session` always releases server-side, and what a failed release prints.
7. Two official CLIs on one account → takeover? (we assume one PTY per session).
8. `--acp`: impossible to check until an allowlisted build ships it (#1799).
9. Product config dir + bridge spawn: do login/ads behave normally (no second-client refusal)?

Maintainer smoke test (manual, signed in):

```
freebuff doctor                 # exit 0
freebuff --cwd <tmp repo>       # confirm 'for history'
# type "reply with the word seven" → streaming + chat-messages.json isComplete
/end-session                    # 'Ending session.', no lingering session
```

---

## Sources

- Snapshot `CodebuffAI/freebuff@ebd3b20e`: `cli/src/{cli-args.ts,entry.ts,index.tsx}`,
  `cli/src/utils/{config-dir.ts,run-state-storage.ts,chat-meta.ts,error-handling.ts,exit-cleanly.ts}`,
  `cli/src/{project-files.ts,types/chat.ts,commands/command-registry.ts,login/plain-login.ts,doctor/index.ts}`,
  `cli/src/components/{freebuff-chat-controls.tsx,login-modal.tsx,chat-header.tsx}`,
  `cli/release-core/launcher.js`, `freebuff/e2e/{utils/freebuff-session.ts,tests/live-turn.e2e.test.ts}`.
- npm `freebuff@0.2.39` tarball. Issues #319 #947 #1477 #1799 #1934; PRs #1611 #1672 #1789 #1808 #1809.
- Local launcher `0.0.180` (comparison only).
- **Docs host, re-verified 2026-12-28** (resolves the discrepancy Capy raised in #3):

  ```text
  $ curl -s -o /dev/null -L -w '%{http_code}\n' https://docs.freebuff.page/
  404
  $ curl -s -o /dev/null -L -w '%{http_code}\n' https://docs.freebuff.page/cli
  404
  $ curl -s -o /dev/null -L -w '%{http_code}\n' https://freebuff.com/docs
  200
  $ curl -s -o /dev/null -L -w '%{http_code}\n' https://freebuff.com/docs/install
  200
  ```

  `https://freebuff.com/docs` is canonical (`<link rel="canonical" href="https://freebuff.com/docs">`)
  and is the URL to cite for user-facing docs. `docs.freebuff.page` is still named in Freebuff's own
  `sameAs` metadata but serves nothing; treat it as dead until it resolves again. Procedure that uses
  the live docs without touching credentials: [../runbooks/live-smoke.md](../runbooks/live-smoke.md).
