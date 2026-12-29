# Working Agreement

This repo is built by a small agent team using the same discipline as a human maintainer team:
every change is traceable, reviewable, verifiable, and reversible.

## Branches

- **`main` — production.** Holds only verified full releases. It never receives feature/docs PRs
  directly; it advances only through a reviewed `dev → main` release PR, and every release is tagged
  (`vX.Y.Z`) with a GitHub Release. Branch protection: PR required, no force pushes, no deletions.
- **`dev` — integration.** Active development. Every feature, fix, research, or docs branch starts
  from fresh `dev` and opens its PR against `dev`. After a batch of merges passes full local
  verification, `dev` is released to `main`. Protected like `main`.
- **Feature branches** — `<type>/<issue#>-<kebab-slug>` (e.g. `feat/29-appimage-inspect`), one issue
  and one concern per branch. Rebase on `dev` if it has moved; delete after merge.

```text
feature branch ──PR + review──▶ dev ──(batch verified: typecheck, tests, build, runs)──▶ release PR ──▶ main ──▶ tag + Release
```

## The loop

1. **Issue first.** Every piece of work has an issue with a goal, scope, acceptance criteria, and
   owner. Research issues produce a document; code issues produce a tested PR.
2. **Branch from fresh `dev`.** Use `<type>/<issue#>-<kebab-slug>`. Never push directly to `dev` or
   `main`; both are protected.
3. **Small commits.** Conventional commit subjects (`feat:`, `fix:`, `docs:`, `test:`, `chore:`,
   `refactor:`, `ci:`), imperative mood, 72 characters or fewer. Body explains problem → change.
   End every commit with an `Agent:` trailer naming the teammate (`OpenCode`, `Codex`, `Pi`, `Capy`).
4. **PR to `dev` with evidence.** Link the issue (`Closes #N`), list what changed, and paste real
   verification output. Use `.github/pull_request_template.md`.
5. **Review before merge.** At least one review comment with findings or explicit approval. Fix or
   answer every substantive comment. For code PRs, ask Capy for an adversarial pass when available.
6. **Merge commits only.** Merge with `gh pr merge --merge --delete-branch`; never squash or rebase
   away the research trail. Delete the branch after merge.
7. **Release gate (`dev → main`).** After enough merges accumulate on `dev`, run the full local
   verification (clean install, typecheck, tests, build, pack dry-run, relevant CLI runs). Prepare
   release notes/changelog/version on a branch → PR to `dev`; then open a release PR from `dev` to
   `main`, review it, merge with a merge commit, tag `vX.Y.Z` on the merged `main`, publish the
   GitHub Release, and fast-forward `dev` to `main`. `main` is always a verified release.

## Labels and milestones

- Types: `type:research`, `type:docs`, `type:feature`, `type:fix`, `type:test`, `type:chore`
- Areas: `area:upstream`, `area:clients`, `area:landscape`, `area:core`, `area:mcp`, `area:acp`,
  `area:cli`, `area:desktop`, `area:appimage`, `area:security`, `area:ci`, `area:release`
- Team: `team:opencode`, `team:codex`, `team:pi`, `team:capy`
- Priority: `p0`, `p1`, `p2`

## Research standards (this repo is public)

- Cite URLs, SHAs, file paths, versions, and dates. Prefer primary sources: upstream source, PRs,
  issues, docs, actual command output.
- Separate **verified** (we ran or read it directly) from **reported** (someone else said it) and
  **inferred** (our reasoning).
- Never paste secrets, tokens, cookies, credentials, or full personal config into issues, PRs,
  commits, logs, or docs. Show presence/shape, not values. Redact account-specific paths and IDs.
- Do not open issues or comments on third-party repos as part of this project unless the lead
  explicitly approves it. Research is read-only outside this repo.
- Report vulnerabilities privately through GitHub Security Advisories — see [SECURITY.md](SECURITY.md);
  do not post exploit details or secrets in public issues.

## Product guardrails

- The bridge drives the **official, allowlisted Freebuff CLI** as a user would. That is the only
  network-capable interface it may use. Desktop AppImages/Clients may be inspected offline; the
  bridge never extracts Desktop launch tokens, reads `/proc/<pid>/environ`, or calls Desktop
  `/api/*` routes without a supported, user-authorized interface.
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
