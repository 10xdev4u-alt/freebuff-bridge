# Freebuff Bridge v0.10.0 — Fail-closed YAML audit + audit fuzz

Released 2027-01-01 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The tenth preview hardens the CI verification audits and adds deterministic fuzz coverage for
them, with **no CLI/runtime behavior changes**. Core bridge/MCP/ACP behavior, defaults, JSON
schema and Freebuff guardrails are unchanged.

## What's new

### 1. Fail-closed YAML construct checks in CI audits

The workflow checks (`ci.action_pins`, `ci.workflow_triggers`, `ci.workflow_permissions`) and
`ci.dependabot` now explicitly reject YAML constructs the heuristic scanner does not model,
instead of silently skipping them:

- document separators (`---` / `...` at top level),
- merge keys (`<<:`),
- anchors (`&name`) and aliases (`*name`).

Detection ignores comments, block-scalar bodies, quoted strings/globs (e.g. `"*"`,
`"release/*"`), shell-quoted plain-scalar decoys (`run: echo '<<: *decoy'`) and apostrophes inside
words (`Don't &anchor`), while still checking flow-style mappings such as
`{ <<: *perms, base: &perms { permissions: write-all } }`. This closes the residual gap where
merge keys/anchors could hide `write-all` permissions or extra documents. Static checks remain
**22**; the real repo passes 22/22.

Limits: the scanner remains a heuristic YAML-subset parser; explicit YAML tags/directives or other
unusual constructs outside the rejected set are not modeled; flow-style Dependabot `updates:`
entries are rejected as non-block sequences.

### 2. Deterministic audit fuzz tests

New `test/audit-fuzz.test.ts` (seeded mulberry32 PRNG, no new dependencies):

- **Workflow fuzz:** valid templates and permission variants (`read-all`, `{}`, block, quoted,
  multiline flow) pass; block-scalar and shell-quoted plain-scalar decoys are ignored; fixed
  security injections fail the relevant audit (top-level write-all/write scope, missing top-level
  permissions, job-flow write-all, unpinned action, `pull_request_target` trigger, merge key/alias,
  anchor, document separator); 24 random valid decoy workflows pass; 60 hostile workflow-like
  documents never throw, stay deterministic, return bounded issue strings without raw controls.
- **Dependabot fuzz:** 30 random valid variants (indent 0/2, same-indent and dash-alone sequences,
  quote styles, comments with decoy tokens, nested groups, swapped order) pass; fixed invalid cases
  fail deterministically (bad/missing version, missing ecosystems, target `main`/missing, missing
  ecosystem, inline/empty/nested updates, document separator, anchor/alias/merge key appended,
  anchor on an update item); omitting `directory` remains valid; 60 hostile Dependabot-like
  documents never throw, stay deterministic and bounded.
- Both fuzz loops assert <300 ms (observed ~35 ms workflow / ~14 ms Dependabot locally; Pi measured
  ~57 ms / ~22 ms). Total tests 127 → **129** (audit-fuzz suite 2).

## Install (from source)

Requires Node.js 22+ and the official Freebuff CLI, signed in (`freebuff login`).

```sh
git clone https://github.com/10xdev4u-alt/freebuff-bridge.git
cd freebuff-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js doctor
```

## Verification at release

- **129 automated tests** (release-check 9, audit-fuzz 2, AppImage 23, markdown-fuzz 2, bridge 12,
  report-fuzz 3, examples 3, plus remaining suites); typecheck/build clean.
- **`npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, **33 pass / 0 fail** (22 static, 3 commands, 4 pack, 4 AppImage); 46 markdown files
  link-checked; pack `freebuff-bridge-0.10.0.tgz`: **62 files**, **143,004 bytes packed**
  (**648,316 bytes unpacked**); no `src/`, `test/`, or `node_modules/`.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self exit 0 (`changed:false`), SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers.
- **Hosted CI:** PR #158 final head `e820232` (CI `53047087983`; first head `394611d`, CI
  `53046421893`) Node 22/24/26 green; merged to `dev` `303c46c` (CI `53047276898`, CodeQL
  `53047276887`). PR #159 head `14bef1e` (CI `53048208663`) green; merged to `dev` `bb4a74b` (CI
  `53048713123`, CodeQL `53048713178`; analysis `2524100573` **0 results**, 0 open alerts).
  Release-prep PR and release PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs
  (0 results) are recorded on the release PR before tagging.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #158 (**APPROVE**:
  detection logic and fail-closed checks pass, 127/127 tests, 22/22 static, no fail-open; a minor
  false positive on the shell-quoted decoy `run: echo '<<: *decoy'` was found and fixed in
  `e820232` (quote masking + structural-boundary checks), later hardened to structural node
  scanning in #163/PR #164, then CI re-verified) and PR #159
  (**APPROVE**: typecheck clean, 129/129 tests, 22/22 static, 5 deterministic fuzz runs with
  bounded timing, docs consistent). Release PR #162 CodeRabbit review requested changes with 4
  findings (plain-scalar quote masking hiding flow entries, multi-line quoted scalar state,
  punctuation inside plain scalars as false boundaries, `|+2`/`>+2` block-scalar header order);
  all were fixed in #163/PR #164 with structural YAML node scanning and regression tests. A second
  CodeRabbit review round at `b5e56f9` found 7 more valid issues (explicit-key `?` anchors,
  comment-like closing quote line `# "` hiding anchored jobs, plain-scalar continuation lines,
  implicit flow-sequence mappings, unescaped table pipes), all fixed in #165/PR #166; Pi
  re-reviewed both fix PRs. Capy paired-device delegation still timed out and Codex hit daily cap
  — no Capy/Codex verdict claimed; release PR review resolution is recorded on the release PR.
  Verification record:
  [docs/verification/v0.10.0-yaml-audit-fuzz.md](../docs/verification/v0.10.0-yaml-audit-fuzz.md).

## Release record and post-release independent verification (2027-01-01)

- **Tag/release:** annotated tag `v0.10.0` (`a354fae…`) peels to release commit
  `62b8fbb5412e534d395183f86f880fae1bfa9eb2` (`Merge pull request #162 from 10xdev4u-alt/dev`);
  GitHub Release **v0.10.0 — Fail-closed YAML audit + audit fuzz** is latest, non-draft and
  non-prerelease (published 2027-01-01T04:25:25Z).
- **`main` push CI/CodeQL:** CI `53087949205` (Node 22/24/26) success; CodeQL `53087949204`
  success, analysis `2525166520` **0 results**, **0 open alerts**.
- **Sync/closeout:** `dev` fast-forwarded to `main` at `62b8fbb`; milestone #12 closed (5 closed,
  0 open); 0 open issues/PRs; release comments posted on #160 and #162.
- **Post-release Pi clean-room verification:** a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` verified the tagged v0.10.0 in a clean `/tmp`
  clone — **APPROVE**: tag/heads/release PASS; `npm ci` (25 packages), typecheck, **129/129
  tests**, **22/22 static** (46 markdown files); release-check + audit-fuzz **11/11**;
  audit-fuzz deterministic (224 ms / 233 ms); pack 62 files **143,004 B packed / 648,316 B
  unpacked** match; full `verify:release -- --appimage` **33/33** (real 0.0.213 inspect/diff-vs-self
  clean, SHA-256 `2cc970a4…455884` unchanged, no temp leftovers); both review-fix rounds verified
  present. Tagged release artifacts are unchanged by this post-release record.
- Details: [docs/verification/v0.10.0-yaml-audit-fuzz.md](../docs/verification/v0.10.0-yaml-audit-fuzz.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the supplied
  AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific and entity/tag-encoded; fuzz tests (Markdown and audit) are
  bounded deterministic evidence, not a proof.
- CI audits are heuristic YAML-subset scanners: document separators, anchors, aliases and merge
  keys are now rejected explicitly, while explicit YAML tags/directives or other unusual constructs
  outside the rejected set are not modeled and may go undetected; flow-style Dependabot `updates:`
  entries are rejected as non-block. `verify:release` is a repo-consistency gate, not a security
  audit; CodeQL is push-only and not required on PRs; not published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.10.0 verification record](../docs/verification/v0.10.0-yaml-audit-fuzz.md) ·
  [v0.9.0 release notes](release-notes-v0.9.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md)
