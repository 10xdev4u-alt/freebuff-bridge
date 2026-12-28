# Live Freebuff smoke runbook

Purpose: prove the **official** Freebuff CLI still behaves the way the bridge assumes, on a real
signed-in machine, without touching credentials, the backend, or anything upstream.

Read [../research/upstream-protocol.md](../research/upstream-protocol.md) §4–§6 first. This runbook is
the manual counterpart to that contract; the fake-CLI tests (§5.10) cover the deterministic cases,
this covers the live ones.

Run this before a release, after a Freebuff version bump, or whenever a host reports a bridge
regression that the fake CLI cannot reproduce.

---

## 1. Preconditions

- [ ] Official `freebuff` on `PATH` (`command -v freebuff`), installed via `npm i -g freebuff`.
      Note the **launcher** version (`freebuff --version` on the wrapper) and the **binary** version
      separately — they differ.
- [ ] Already signed in **as the human running the test**. Do not log in during the run, and never
      create a login for the bridge.
- [ ] `freebuff doctor` exits `0`.
- [ ] Node 22+ for the bridge checkout.
- [ ] A throwaway git repo for the run, e.g. `mktemp -d /tmp/fb-smoke-XXXX` with one `README.md`.
- [ ] Model left at whatever the user already selected. **Do not open `/model`** (see §4.2 of the
      research doc: picker automation is out of scope and made 119 failures in #1934).
- [ ] Nothing else running Freebuff on the same account (see the second-CLI test in §5).

### Config-dir isolation

| Context | Config dir |
| --- | --- |
| This runbook (real product behaviour) | the user's real `~/.config/manicode` — login, ads and quota must be theirs |
| Automated tests / fake CLI | a temp `FREEBUFF_CONFIG_DIR=/tmp/fb-conf-XXXX` (must be absolute) |

Never point a live smoke at a temp config dir: the run would create a second, signed-out profile and
tell you nothing about the real one. Never copy the real one into a repo or a log.

---

## 2. Manual CLI baseline

Proves the TUI itself is healthy before a bridge is blamed.

```bash
cd "$(mktemp -d /tmp/fb-smoke-XXXX)" && printf '# smoke\n' > README.md
time freebuff --cwd "$PWD"
```

Record from this session:

1. **Time to `for history`** (the footer line under the composer; also `/model to change`). This is
   the readiness marker the bridge waits for.
2. Which **boot signal** appeared first (logo, landing picker, or login prompt).
3. Whether the first send raised `Enter: confirm and send` (admission), `Enter: retry`, or
   `Enter: take over`. Copy the exact wording.
4. Type one small prompt, e.g. `Reply with the English word for the number 7, in lowercase.`
   Note: time to first token, time to finish, and whether the reply streams visibly.
5. After it finishes, find the chat dir and confirm the transcript flags:

   ```bash
   ls -1t ~/.config/manicode/projects/*/chats/ | head -3        # newest chat ids
   jq -r '.[-1] | {variant, isComplete, isCompletion}' \
     ~/.config/manicode/projects/<slug>/chats/<id>/chat-messages.json
   jq . ~/.config/manicode/projects/<slug>/chats/<id>/chat-meta.json
   ```

6. `/end-session` → expect `Ending session.`; then confirm no lingering session.
7. `/exit` → process exits, prompt returns, no orphan.

Stop and file an upstream issue (not a bridge issue) if: the TUI never reaches `for history`, the
composer cannot be cleared, or `/end-session` fails to confirm.

---

## 3. Bridge checks

Command names below are the **planned v0.1 surface**; adjust to what actually ships and note the
change in the PR that adds it.

### 3.1 Doctor

```bash
freebuff-bridge doctor
```

Expect: binary found, version pair printed (launcher vs binary), config dir resolved (path only, no
contents), no credentials touched, exit `0`.

### 3.2 MCP one-turn (`freebuff_run`)

```bash
# from an MCP host, or the repo's MCP harness
freebuff_run --cwd "$SMOKE_DIR" --prompt "Reply with the English word for the number 7, in lowercase."
```

Pass when: the tool returns the model text, the readiness markers were seen, one chat dir was written,
and the child was reaped. Fail when: it returns pane noise, times out without a partial, or leaves a
`freebuff` process behind.

### 3.3 ACP path

Local ACP in T3 Code, or the repo's SDK client:

```text
initialize → session/new → session/prompt → (session/cancel)
```

Pass when: `initialize` negotiates, `session/new` returns a session id, `session/prompt` streams the
answer and ends with a stop reason, and the process exits after the host closes. Note: if the build
has no `--acp`, this step is `N/A` — record that, do not fake it.

### 3.4 Admission / confirmation

Trigger a first send on a model that spends, or a run while another session is live. Pass when the
bridge **surfaces** `Enter: confirm and send` / `Enter: retry` / `Enter: take over` and does not press
Enter on its own. Fail on any automatic confirmation, and fail immediately if `take over` is
auto-accepted.

### 3.5 Cancellation

Start a long prompt, cancel mid-stream. Pass when: Ctrl-C path stops the turn, partial text is
returned or explicitly reported missing, and the CLI returns to the composer without exiting.

### 3.6 Shutdown / orphan check

```bash
pgrep -a -f 'freebuff' || echo "no freebuff processes"
```

Pass when nothing from the run survives. Also check no tmux session was created, and no stray
`freebuff-*` temp dirs remain. Do not run this against the user's unrelated sessions — note if any
were already running before the test.

---

## 4. Observables to record

From research §6; each row is a question the static analysis could not answer.

| # | Observable | How to measure | Pass looks like |
| --- | --- | --- | --- |
| 1 | Cold boot → `for history` | `time freebuff --cwd …` on a first run | under the bridge's boot timeout, or the timeout is raised |
| 2 | Composer-empty proof | type nothing, check footer/composer unchanged after a clear | a reliable signal exists, else the bridge keeps failing closed |
| 3 | Screen → disk lag | timestamp last token vs `isComplete` mtime | small enough that disk-first completion is not slow |
| 4 | Admission copy | capture exact strings per model/region | matches `Enter: confirm and send` / `retry` / `take over` |
| 5 | Real 429 copy | hit the free-mode rate limit | matches `free_mode_rate_limited` handling |
| 6 | `/end-session` | run it and re-check server state | `Ending session.` and released |
| 7 | Second CLI conflict | start two CLIs on one account | takeover box, not a silent double session |
| 8 | Config-dir behaviour | bridge spawn with the real config | login/ads normal, no second-client refusal |

Numbers 5 and 7 are destructive-ish: do them last, and only if the account can afford a rate-limit
window. Never use someone else's account.

---

## 5. Record template

Copy into the PR or a scratch note (never into the repo with personal data):

```text
Date (UTC):
Tester:
OS / arch:
Launcher version:            # npm wrapper
Binary version:              # what --version reports from the binary
freebuff doctor:             # exit code
Scenario:                    # baseline | mcp | acp | admission | cancel | shutdown
Result:                      # pass | fail | N/A
Observed:
  readiness marker:
  time to ready:
  admission copy:
  time to first token:
  time to finish:
  chat dir:
  isComplete on disk:
  orphans after run:
Notes (redacted):
```

---

## 6. Redaction and evidence rules

- No emails, names, tokens, cookies, auth headers, or `credentials.json` contents — ever, in logs,
  PRs, or issues. Show presence/shape only (`credentials.json exists`, `authToken length 64`).
- Pane captures: keep at most the last ~40 lines, strip ANSI, and delete any line with a path under
  the user's home or with an `@` that looks like an address.
- Screenshots: crop to the composer/footer; do not include the account chip or email.
- Do not attach `chat-messages.json` or `log.jsonl`; quote a single redacted field instead.
- If a run fails in a way that might involve the account, say "suspected account-side refusal" and
  stop — do not retry in a loop, because refusals can cost a strike (research §3).

---

## 7. What this runbook does not cover

- Model selection (`/model`, `/reasoning`, `/byok`) — out of scope for v0.1.
- Login automation — the runbook assumes a signed-in human.
- Any direct backend or network check — the bridge only drives the official binary.
- Native `--acp` live behaviour — blocked until an allowlisted build ships it (#1799).
