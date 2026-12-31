# Freebuff Bridge v0.9.0 — Least-privilege CI audit + Markdown fuzz

Released 2027-01-01 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The ninth preview hardens two verification surfaces without changing CLI/runtime behavior:
`npm run verify:release` now audits CI workflow least-privilege permissions and Dependabot
configuration, and deterministic fuzz tests lock in the safe GitHub-flavored Markdown output of
`appimage inspect --markdown` and `appimage diff --markdown`. Core bridge/MCP/ACP behavior, defaults,
JSON schema and Freebuff guardrails are unchanged.

## What's new

### 1. Least-privilege CI audits in `npm run verify:release`

Two new static checks in `src/workflow-audit.ts`, wired through `src/release-check.ts`:

- **`ci.workflow_permissions`** — every `.github/workflows/*.yml|*.yaml` must declare explicit
  top-level `permissions:`; top-level scopes must be read-only (`read`/`none`, `read-all`, `{}` or
  `{ }`); `write-all` is forbidden anywhere; job-level writes are allowed only as narrow mappings
  (e.g. CodeQL `security-events: write`). Malformed scopes/access values, invalid shapes, duplicate
  or empty top-level blocks and malformed flow mappings fail; comments, quoted keys/scalars and
  block-scalar script bodies (`run: |` decoys) are ignored. Quoted keys and flow mappings are
  parsed.
- **`ci.dependabot`** — `.github/dependabot.yml` (or `.yaml`) must declare `version: 2` and
  `updates:` block entries for both `npm` and `github-actions`, every entry with
  `target-branch: dev`; missing/wrong version, missing/inline/empty/non-sequence updates, missing
  `package-ecosystem`, missing/non-`dev` target branch and invalid ecosystems fail; comments,
  quoted scalars and dash-alone entries are handled.

Static checks 20 → 22; full gate 31 → 33. The real repo passes both checks (`least-privilege
permissions in 2 workflow(s)`; `.github/dependabot.yml: version 2, npm + github-actions entries
target dev`).

```sh
npm run verify:release -- --skip-commands
npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage
```

Limits: the auditor is a heuristic YAML-subset scanner, not a full YAML/CI parser; anchors,
aliases, merge keys, flow-style Dependabot entries and multi-document YAML are not modeled and may
go undetected; job-level empty permission blocks are not separately flagged; permission scope
names are checked for spelling only, not against GitHub's scope allowlist. It is a consistency
gate, not a security audit.

### 2. Deterministic Markdown fuzz tests

New `test/markdown-fuzz.test.ts` (seeded mulberry32 PRNG, no new dependencies):

- 32 seeded hostile report pairs with fragments covering controls/bidi/zero-width, raw
  HTML/script, pipes, backticks, Markdown emphasis/links/fences, quotes, `@`/prerelease/scope/email
  values, `http(s)://`, `www.`/`WWW.`, `&`/entities, single/double backslashes, literal `␣`,
  space runs, padding and long strings crossing every sanitizer cap, placed in every untrusted
  field.
- Coverage cases: every hostile fragment class asserted present; all-fragment report with hostile
  enum-like `kind`/resource `kind`/warning `level` casts; >100 resources capped at 100 rows with
  `… and 5 more resources`.
- Invariants on `formatAppImageMarkdown` and `formatAppImageDiffMarkdown`: deterministic output;
  no raw controls/bidi/zero-width; no raw `http(s)://`, `www.` or `@`; no raw HTML/angle brackets
  except static `<wbr>` inside `&#64;<wbr>`; consistent pipe counts per Markdown table group;
  valid heading/trailing newline; fuzz loop asserted <300 ms.
- Injectivity test: booleans/null/numbers vs quoted strings, space runs, literal `␣`, single and
  double backslashes render distinctly (curated + 60 randomized distinct strings).
- Total tests 124 → 126 (release-check suite 8, markdown-fuzz suite 2).

### 3. Review and CodeQL hardening

- CodeQL dev push analysis `2523497073` (`446d877`, PR #143) reported one high alert #3
  `js/bad-tag-filter` in the fuzz test's coverage regex (missing upper-case tag match). Fixed in
  #146/PR #147 (`d5e1e88`) by adding `/i`; dev push `46b71b5` analysis `2523532607` reports **0
  results** and alert #3 is fixed.
- Post-v0.8.0 Pi clean-room verification addendum and README dev-status wording fix remain
  recorded in #138/PR #139.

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

- **126 automated tests** (AppImage 23, markdown-fuzz 2, release-check 8, bridge 12, report-fuzz 3,
  examples 3, plus the remaining suites); typecheck/build clean. Fuzz loop asserted <300 ms; test
  body ~0.1 s plus coverage cases.
- **`npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, **33 pass / 0 fail** (22 static, 3 commands, 4 pack, 4 AppImage); 44 markdown files
  link-checked. Pack `freebuff-bridge-0.9.0.tgz`: **62 files**, **137,771 bytes packed**
  (**622,927 bytes unpacked**); no `src/`, `test/`, or `node_modules/`.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self exit 0 (`changed:false`), SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers.
- **Hosted CI:** PR #142 (`de5a2b3`, CI `53025162510`) Node 22/24/26 green; merged to `dev`
  `0c9fca0` (CI `53025587718`, CodeQL `53025587846`, analysis `2523405551` 0 results). PR #143
  (`49517bd`, CI `53028022832`) green; merged to `dev` `446d877` (CI `53028654621`, CodeQL
  `53028654555`; analysis `2523497073` had 1 result = high `js/bad-tag-filter` alert #3). PR #147
  (`d5e1e88`, CI `53029608180`) green; merged to `dev` `46b71b5` (CI `53029873246`, CodeQL
  `53029873407`; analysis `2523532607` **0 results**, alert #3 fixed). Release-prep PR and release
  PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs (0 results) are recorded on
  the release PR before tagging.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #142 (**APPROVE**:
  typecheck, 124/124 tests, 22/22 static, adversarial probes found no fail-open bypass; noted
  multi-document duplicate strictness and flow-style Dependabot rejection as documented strictness),
  PR #143 (**APPROVE**: clone at `49517bd`, `npm ci` 25 packages, 126/126 tests, 22/22 static, 3
  deterministic fuzz runs, docs accurate; noted `<300 ms` wall-clock assertion passed comfortably
  and coverage checks input classes while per-output invariants check rendered safety) and PR #147
  (**APPROVE**: diff scope, npm ci 25 packages, typecheck, markdown-fuzz 2/2, 22/22 static, 126/126
  tests, minimal `/i` fix). PR #151 release-review fixes were also independently reviewed by Pi
  (**APPROVE** on `7fe845c`: all 12 CodeRabbit findings implemented, 126/126 tests, 22/22 static,
  full gate 33/33, pack 62 files 137,771 B / 622,927 B, docs accurate). Capy paired-device
  delegations still timed out and Codex hit its daily cap — no Capy/Codex verdict claimed.
  CodeRabbit skips PRs to `dev` by config; release PR #149 review's 12 findings were fixed in
  #150/PR #151; automatic re-review was rate-limited (`fe825014-eb81-445e-bb31-09a204ab7284`) and
  the stale review was dismissed with recorded justification after fixes were verified. Verification
  record:
  [docs/verification/v0.9.0-ci-audit-markdown-fuzz.md](../docs/verification/v0.9.0-ci-audit-markdown-fuzz.md).

## Release record and post-release independent verification (2027-01-01)

- **Tag/release:** annotated tag `v0.9.0` (`d96e049…`) peels to release commit
  `8ce5222de5a03c2133e5d64f7899f2ca8883c114` (`Merge pull request #149 from 10xdev4u-alt/dev`);
  GitHub Release **v0.9.0 — Least-privilege CI audit + Markdown fuzz** is latest, non-draft and
  non-prerelease (published 2026-12-31T21:54:17Z).
- **`main` push CI/CodeQL:** CI `53044058948` (Node 22/24/26) success; CodeQL `53044059037`
  success, analysis `2523966440` **0 results**, **0 open alerts**.
- **Sync/closeout:** `dev` fast-forwarded to `main` at `8ce5222`; milestone #11 closed (7 closed,
  0 open); 0 open issues/PRs; release comments posted on #144 and #149.
- **Post-release Pi clean-room verification:** a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` verified the tagged v0.9.0 in a clean `/tmp`
  clone — **APPROVE**: tag/heads/release PASS; `npm ci`, typecheck, **126/126 tests**, **22/22
  static** (44 markdown files); release-check + markdown-fuzz **10/10**; pack 62 files 137,771 B
  packed / 622,927 B unpacked match; full `verify:release -- --appimage` **33/33** (real 0.0.213
  inspect/diff-vs-self clean, SHA-256 `2cc970a4…455884` unchanged, no temp leftovers);
  release-PR review fixes verified present. Tagged release artifacts are unchanged by this
  post-release record.
- Details: [docs/verification/v0.9.0-ci-audit-markdown-fuzz.md](../docs/verification/v0.9.0-ci-audit-markdown-fuzz.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the supplied
  AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific and entity/tag-encoded; raw source shows `&#…;`/`<wbr>`/`␣`
  markers, rendered output shows literal text; custom renderers may differ. Fuzz tests are bounded
  deterministic evidence, not a proof.
- Workflow permission / Dependabot audits are a heuristic YAML-subset scanner; anchors, aliases,
  merge keys, flow-style Dependabot entries and multi-document YAML are not modeled and may go
  undetected; CodeQL is push-only and not required on PRs; not published to npm; no Desktop
  backend, launch-token extraction, or Desktop `/api/*`.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.9.0 verification record](../docs/verification/v0.9.0-ci-audit-markdown-fuzz.md) ·
  [v0.8.0 release notes](release-notes-v0.8.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md)
