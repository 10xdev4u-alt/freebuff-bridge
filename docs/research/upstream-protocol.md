# Upstream Freebuff CLI/ACP Protocol and Automation Contract

Status: research v1 · Owner: **Codex** · Issue: [#1](https://github.com/10xdev4u-alt/freebuff-bridge/issues/1) · 2026-12-27

Sources: upstream snapshot `CodebuffAI/freebuff@ebd3b20e` (2026-12-27, "Sync public snapshot from
freebuff-private"), npm `freebuff@0.2.39`, the upstream issue/PR record via the GitHub API, and the
local launcher `freebuff@0.0.180` (`/usr/lib/node_modules/freebuff`) for comparison only.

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
