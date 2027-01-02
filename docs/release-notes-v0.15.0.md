# Freebuff Bridge v0.15.0 — Release documentation contract checks

Released 2027-01-02 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The fifteenth preview extends the release gate with documentation contract checks, with **no
CLI/tool runtime behavior changes**. `verify:release` now requires exactly one versioned
verification record linked from README and fails when `docs/ci.md` documents stale static/full
gate counts. Static checks total **25** and the full gate **36**; emitted report fields and
Freebuff guardrails are unchanged.

## What's new

### 1. Verification-record check (`docs.verification`)

- New `docs.verification` static check in `src/release-check.ts` requires exactly one
  `docs/verification/v<version>-*.md` file for the current version: it must be non-empty, start
  with a Markdown `#` heading that mentions `v<version>`, and be linked from `README.md` as
  `docs/verification/<file>`.
- Missing, multiple (names listed), empty, wrong/missing heading and unlinked records fail with
  file + reason; pass detail is
  `verification record: docs/verification/<file> (linked from README)`.
- `test/release-check.test.ts` fixture writes a verification record and README link; a new test
  covers 6 negative cases. Static checks 23 → **24**; full gate 34 → **35**; release-check suite
  12 → **13**, total tests 138 → **139**.
- Docs: `docs/ci.md` release verification section gains item 3 and renumbered items; CHANGELOG
  Unreleased.

### 2. Documented gate counts check (`docs.gate_counts`)

- New `docs.gate_counts` static check at the end of `runStaticReleaseChecks`: it computes the
  expected static total (including `docs.gate_counts` itself) and full gate total (static + 3
  commands + 4 pack + 4 AppImage), parses `docs/ci.md` for `Static checks now total **N**` and
  `full gate is **M** checks.`, and fails when the sentence is missing or the documented numbers
  differ from actual totals.
- Pass detail: `documented gate counts match: 25 static / 36 full`; mismatches report
  `docs/ci.md documents X static / Y full; actual N static / M full`.
- Fixture `docs/ci.md` includes the current count statement; a new test covers 5 negative cases
  (stale static, stale full, both stale, missing sentence, missing `docs/ci.md`). Static checks
  24 → **25**; full gate 35 → **36**; release-check suite 13 → **14**, total tests 139 → **140**.
- Docs: `docs/ci.md` release verification section gains item 4 and renumbered items, counts
  25/36; CHANGELOG Unreleased.

### 3. v0.14.0 post-release verification record

- Post-release docs (#211 / PR #212, `704a23c`, merged dev `3520acb`) recorded the v0.14.0
  release, Pi clean-room verification of tag `v0.14.0` (**APPROVE**) and README status updated to
  released now that the tag/release existed; docs-only. DeepSeek review attempt hit provider rate
  limits (no verdict).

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

- **140 automated tests** (release-check 14, audit-conformance 3, audit-fuzz 2, AppImage 24,
  markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining suites);
  typecheck/build clean.
- **`npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.15.0`), **36/36 checks**
  (25 static incl. `docs.verification`, `docs.gate_counts`, `docs.schemas`, 3 commands, 4 pack,
  4 AppImage); 56 markdown files link-checked; pack `freebuff-bridge-0.15.0.tgz`: **62 files**,
  155,282 bytes packed (706,097 bytes unpacked); real 0.0.213
  inspect/diff-vs-self clean, SHA-256 `2cc970a4…455884` unchanged, no temp leftovers.
  (PR #218 head `7cd5b7c` measured 154,811 B / 703,397 B before the #221 review-fix
  remeasurement.)
- **Hosted CI:** PR #215 `2b6ee90` (CI `53266945322`) Node 22/24/26 green; merged dev `785e679`
  (CI `53267527116`, CodeQL `53267527144`; analysis `2529920432` **0 results**, 0 open alerts).
  PR #216 `c73153a` (CI `53267926683`) green; merged dev `73133c8` (CI `53268230637`, CodeQL
  `53268230623`; analysis `2529939741` **0 results**, 0 open alerts). Release-prep PR #218 and
  release PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs and results are
  recorded on the release PR before tagging `v0.15.0`.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #215 (**APPROVE**:
  `docs.verification` logic handles missing/multiple/empty/whitespace/heading/README-link cases,
  multiple sorted, actionable messages, no false positive on real repo; 6 negative tests, 13/13
  release-check, 139/139 tests at PR head, 24/24 static/54 md, JSON 24/24, pack 62 files
  153,255/696,991 at PR #215 head, no runtime change) and PR #216 (**APPROVE**: `docs.gate_counts`
  staticTotal includes itself, full = static + 11, regex/missing/mismatch messages correct, placed
  last, no off-by-one; fixture docs/ci + 5 negative tests, 14/14 release-check, 140/140 tests,
  25/25 static/54 md, JSON 25/25, pack 62 files 154,069/699,703 at PR #216 head, docs counts and
  renumbering accurate, no behavior change). Independent DeepSeek
  (`freepi/deepseek-v4.1-flash`) review attempts were unavailable for the rest of the UTC day after
  the provider per-user daily cap ($0.50, HTTP 429 `daily_cap`) was reached following earlier rate
  limits — **no DeepSeek verdict claimed for v0.15.0**. Capy paired-device delegation still timed
  out — no Capy verdict claimed. CodeRabbit skips PRs to `dev` by config; release-PR review/triage
  is recorded on the release PR. Verification record:
  [docs/verification/v0.15.0-release-doc-contract-checks.md](../docs/verification/v0.15.0-release-doc-contract-checks.md).

## Release PR #219 review resolution (2027-01-02)

CodeRabbit reviewed release PR #219 and requested changes with 5 valid findings (fixed in
#220/PR #221): `docs.verification` heading matching now requires the complete `v<version>` token
(so `v0.15.01` and prerelease suffixes fail) and the README check inspects resolved Markdown link
destinations targeting the record (plain code paths and external URLs no longer pass); pending
`main` push CodeQL results are no longer claimed as "(0 results)" in release-verification wording;
and the TEAM pattern is formatted as inline code. Regression cases added; docs/tests only; no
runtime/emitted change; total tests remain 140; pack remeasured to 155,282 B packed /
706,097 B unpacked (PR #218 head 154,811 B / 703,397 B scoped historically).
Pi (beam) fix review requested on PR #221; verdict recorded on #221. DeepSeek unavailable (provider daily cap, no verdict claimed).

## Release record and post-release independent verification (2027-01-02)

- **Tag/release:** annotated tag `v0.15.0` (`e777112b095e3161948c95c11a35821fd8d2a74e`) peels to
  release commit `1f20421163a81d0220b5ee33090bd2d6fbed28ec` (`Merge pull request #219 from
  10xdev4u-alt/dev`); GitHub Release **v0.15.0 — Release documentation contract checks** is
  latest, non-draft and non-prerelease (published 2027-01-02T09:41:43Z).
- **`main` push CI/CodeQL:** CI `53279642263` (Node 22/24/26) success; CodeQL `53279642260`
  success, analysis `2530251116` **0 results**, **0 open alerts**.
- **Sync/closeout:** `dev` fast-forwarded to `main` at `1f20421`; dev push CI `53279890748`
  success, CodeQL `53279890815` success (analysis `2530256756` **0 results**); milestone #17
  closed (4 closed / 0 open); 0 open issues/PRs; release comments posted on #217 and #219.
- **Release PR #219 review resolution:** CodeRabbit's 2 actionable + 3 minor docs findings were
  fixed in #220/PR #221 (complete version token heading check, Markdown link destination README
  check with regressions, pending main-push CodeQL wording removed, TEAM pattern inline-coded;
  docs/tests only; total tests remain 140; pack remeasured after build to 155,282 B packed /
  706,097 B unpacked). Re-review on fix head `01a8e7b` was rate-limited (neutral); the stale
  `CHANGES_REQUESTED` review was dismissed with recorded justification after fixes, regressions,
  full JSON gate (36/36), 140/140 tests and dev push CI/CodeQL were verified. This docs-only
  post-release PR updates README status from pending-tag to released now that tag/release exist.
- **Post-release Pi clean-room verification:** a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` verified the tagged v0.15.0 in a clean `/tmp`
  clone — **APPROVE**: tag object `e777112b095e3161948c95c11a35821fd8d2a74e` peels to
  `1f20421163a81d0220b5ee33090bd2d6fbed28ec`, `main`/`dev` both at `1f20421`, GitHub Release
  latest/non-draft/non-prerelease (published 2027-01-02T09:41:43Z); `npm ci`, build/typecheck
  clean, **140/140 tests**, **21/21 targeted**, **25/25 static** (56 markdown links,
  `docs.verification` v0.15.0 record linked, `docs.gate_counts` 25 static / 36 full,
  `docs.schemas` 4 contracts), JSON `--json --skip-commands` report `schemaVersion: 1`,
  `ok: true`, version `0.15.0`, 25 checks with no preamble; full JSON `--appimage` gate
  **36/36** (SHA-256 `2cc970a4…455884` unchanged, no temp leftovers); pack
  `freebuff-bridge-0.15.0.tgz` **62 files**, **155,282 B packed / 706,097 B unpacked** (tagged
  artifact); docs consistent and tagged artifacts unchanged. At the tag, README still read
  "release pending tag (prepared 2027-01-02)" as expected; this post-release docs-only PR updates
  README status to released now that tag/release exist. Post-release docs head remeasured pack:
  62 files, 155,345 B packed / 707,056 B unpacked.
- Details: [docs/verification/v0.15.0-release-doc-contract-checks.md](../docs/verification/v0.15.0-release-doc-contract-checks.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- `docs.verification` enforces exactly one versioned verification record linked from README and a
  heading mentioning the version; it does not judge record content beyond non-emptiness. Historical
  records are not required to match the current version.
- `docs.gate_counts` compares the current count sentence in `docs/ci.md` against actual static
  check totals (including itself) and full = static + 3 commands + 4 pack + 4 AppImage; it does not
  parse historical release-gate sections.
- `verify:release` is a repo-consistency gate, not a security audit or independent verification;
  `--json` reuses human check detail strings on failure (may include paths), no timestamps, fixed
  order, validated against `docs/verify-release.schema.json`. JSON Schema contracts are repo-local
  draft 2020-12 documents validated by a dependency-free subset validator in tests; schemas ship
  in repo docs, not the npm tarball. Static inspect/diff are not a sandbox or signature verifier;
  `--appimage` executes the supplied runtime for extraction; saved-report inputs are bounded,
  validated and sanitized, never executed.
- Markdown output is GFM-specific; audit fuzz/conformance tests are bounded deterministic evidence,
  not a proof. CI audits remain heuristic YAML-subset scanners (document separators, anchors,
  aliases, merge keys, explicit tags and top-level directives rejected; other unusual constructs
  outside the rejected set may go undetected; flow-style Dependabot updates rejected as
  non-block). CodeQL is push-only and not required on PRs; not published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [MCP](../docs/mcp.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.15.0 verification record](../docs/verification/v0.15.0-release-doc-contract-checks.md) ·
  [v0.14.0 release notes](release-notes-v0.14.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md) · [doctor JSON Schema](../docs/doctor.schema.json) ·
  [AppImage inspect JSON Schema](../docs/appimage-inspect.schema.json) ·
  [AppImage diff JSON Schema](../docs/appimage-diff.schema.json)
