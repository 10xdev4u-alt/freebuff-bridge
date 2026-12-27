# Working Agreement

This repo is built by a small agent team using the same discipline as a human maintainer team:
every change is traceable, reviewable, verifiable, and reversible.

## The loop

1. **Issue first.** Every piece of work has an issue with a goal, scope, acceptance criteria, and
   owner. Research issues produce a document; code issues produce a tested PR.
2. **Branch from fresh `main`.** Use `<type>/<issue#>-<kebab-slug>`, e.g. `feat/4-pty-session-runner`.
3. **Small commits.** Conventional commit subjects (`feat:`, `fix:`, `docs:`, `test:`, `chore:`,
   `refactor:`, `ci:`), imperative mood, 72 characters or fewer. Body explains problem → change.
   End every commit with an `Agent:` trailer naming the teammate (`OpenCode`, `Codex`, `Pi`, `Capy`).
4. **PR with evidence.** Open a PR that links the issue (`Closes #N`), lists what changed, and pastes
   real verification output. Use `.github/pull_request_template.md`.
5. **Review before merge.** At least one review comment with findings or explicit approval. Fix or
   answer every substantive comment. For code PRs, ask Capy for an adversarial pass when available.
6. **Merge commits only.** Merge with `gh pr merge --merge --delete-branch`; never squash or rebase
   away the research trail. Delete the branch after merge.
7. **Sync and close out.** Update the issue, sync local `main`, prune remotes. Release with tags
   when the surface is coherent.

## Labels and milestones

- Types: `type:research`, `type:docs`, `type:feature`, `type:fix`, `type:test`, `type:chore`
- Areas: `area:upstream`, `area:clients`, `area:landscape`, `area:core`, `area:mcp`, `area:acp`,
  `area:cli`, `area:security`, `area:ci`, `area:release`
- Team: `team:opencode`, `team:codex`, `team:pi`, `team:capy`
- Priority: `p0`, `p1`, `p2`

## Research standards

- Cite URLs, SHAs, file paths, versions, and dates. Prefer primary sources: upstream source, PRs,
  issues, docs, actual command output.
- Separate **verified** (we ran or read it directly) from **reported** (someone else said it) and
  **inferred** (our reasoning).
- Do not paste secrets, tokens, cookies, or full personal config. Show presence/shape, not values.
- Do not open issues or comments on third-party repos as part of this project unless the lead
  explicitly approves it. Research is read-only outside this repo.

## Product guardrails

- The bridge drives the **official, allowlisted Freebuff CLI** as a user would. That is the only
  interface it may use.
- Never read, copy, pool, or replay Freebuff credentials or device-signing material.
- Never call Freebuff's private HTTP/WebSocket endpoints, imitate the CLI's client identity, or
  patch the binary to change its network behavior.
- Login, ads, quotas, and approvals stay Freebuff's. When Freebuff says no, the bridge says no.
- Local stdio only by default. Logs are opt-in, bounded, and redact emails, tokens, auth headers,
  and anything matching common secret shapes.
- Upstream `--acp` design work is tracked in CodebuffAI/freebuff#1799. This repo automates the
  shipped TUI today and will switch to the native `--acp` surface if/when an allowlisted build
  ships it.

## Style

- TypeScript, ESM, Node.js 22+, strict mode. Keep modules small and single-purpose.
- No hidden network calls, no telemetry, no shell interpolation for user input.
- Tests use a deterministic fake Freebuff CLI; live-CLI smoke tests are opt-in and documented.
- Docs use plain language, concrete commands, and honest status labels.
