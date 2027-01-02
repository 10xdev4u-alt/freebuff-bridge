# Changelog

All notable changes to Freebuff Bridge are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.16.0] — 2027-01-02

Sixteenth preview: publishes an explicit `schemaVersion: 1` field on the `doctor --json`,
`appimage inspect --json` and `appimage diff --json` reports and requires `schemaVersion` const 1
in all published JSON Schema contracts, with no other CLI/runtime behavior changes. Saved legacy
inspection reports without `schemaVersion` still parse and normalize to 1. Core bridge/MCP/ACP
behavior, emitted report fields beyond `schemaVersion`, and guardrails are unchanged.

### Added

- **Versioned JSON report contracts** (`#224`): `doctor --json`, `appimage inspect --json` and
  `appimage diff --json` reports now start with `schemaVersion: 1` (const in
  `docs/doctor.schema.json`, `docs/appimage-inspect.schema.json`,
  `docs/appimage-diff.schema.json`). `parseInspectReportJson` accepts saved reports with or without
  `schemaVersion` (present value must be `1`; legacy reports normalize to `1`) and rejects other
  values with `invalid_input`. Tests assert schemaVersion on emitted/live/saved/diff reports and
  cover missing/wrong schemaVersion negative samples; docs/cli.md, docs/appimage.md updated; no
  other fields or behavior changed. Total tests remain **140**.
- **Published JSON Schema `schemaVersion` enforcement** (`#225`): `docs.schemas` now requires
  every published schema to list `schemaVersion` in `required` and declare
  `properties.schemaVersion` with `type: "number"` and `const: 1`; failure names the file and
  reason. Added `type: "number"` to the four existing schema `schemaVersion` fields; fixture
  schemas updated and four negative cases added (not required, property missing, wrong const,
  wrong type). Static checks remain 25 / full 36; total tests remain **140**. Docs: `docs/ci.md`
  release verification item 2; no runtime/emitted behavior change.

### Changed

- **Post-release Pi clean-room verification of v0.15.0** (`#222`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.15.0 in
  a clean `/tmp` clone — **APPROVE**: annotated tag `v0.15.0` (`e777112b…`) peels to `1f20421…`,
  `main`/`dev` both `1f20421…`, GitHub Release latest/non-draft/non-prerelease (published
  2027-01-02T09:41:43Z); build/typecheck clean, **140/140 tests**, 21/21 targeted, **25/25 static**
  (56 markdown links, `docs.verification` v0.15.0 record linked, `docs.gate_counts` 25 static/36
  full, `docs.schemas` 4 contracts), JSON `--json` report `schemaVersion: 1`, `ok: true`, version
  `0.15.0`, full JSON `--appimage` gate **36/36** (SHA-256 `2cc970a4…455884` unchanged, no temp
  leftovers), pack 62 files **155,282 B packed / 706,097 B unpacked** at tag v0.15.0 matching docs;
  tagged artifacts unchanged. Release record (tag/release, main push CI `53279642263` + CodeQL
  `53279642260`, analysis `2530251116` 0 results / 0 open alerts, dev synced, milestone #17
  closed) and post-release addendum recorded in verification record, `docs/ci.md`, release notes,
  TEAM and README (released status now that tag exists).

### Verification

- **140 automated tests** at release (release-check 14, audit-conformance 3, audit-fuzz 2,
  AppImage 24, markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining
  suites); typecheck/build clean.
- `npm run --silent verify:release -- --json --appimage <0.0.213>` → exit 0, stdout pure JSON
  (`schemaVersion: 1`, `ok: true`, version `0.16.0`), **36/36 checks** (25 static incl.
  `docs.verification`, `docs.gate_counts` = 25 static / 36 full, `docs.schemas` = 4 schema
  contracts valid with `schemaVersion` const 1, 3 commands, 4 pack, 4 AppImage); 58 markdown files
  link-checked; pack `freebuff-bridge-0.16.0.tgz` 62 files (~157 KB packed, ~714 KB
  unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #226 head `82324b5` (CI
  `53282620582`), dev push `a246cfe` (CI `53283086746`, CodeQL `53283086774`; analysis
  `2530338529` 0 results, 0 open alerts), PR #227 head `df2ed11` (CI `53283690724`) and dev push
  `e793fe0` (CI `53284133775`, CodeQL `53284133763`; analysis `2530363915` 0 results, 0 open
  alerts); release-prep PR and release PR `dev → main` gate the final head; `main` push CI +
  CodeQL run IDs and results recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #226 (APPROVE: schemaVersion first
  field on all three emitted reports, saved-report parser normalizes legacy missing to 1 and
  rejects 2/'1', schemas required+const 1, +12 appimage assertions; 48/48 targeted, 140/140 tests,
  25/25 static/56 md, JSON 25/25, pack 62 files 155,635/708,333 at PR #226 head) and PR #227
  (APPROVE: docs.schemas schemaVersion required/type/const checks minimal, all four schemas gained
  type number, fixture + 4 negatives, 14/14 release-check, 140/140 tests, 25/25 static/56 md, JSON
  25/25, pack 62 files 155,979/709,950 at PR #227 head; no runtime/emitted change).
- **DeepSeek (freepi):** unavailable for the rest of the UTC day after the provider per-user daily
  cap ($0.50, HTTP 429 `daily_cap`) was reached following earlier rate limits — **no DeepSeek
  verdict claimed for v0.16.0**.
- **Capy:** paired-device delegation continues to time out — no Capy verdict claimed for v0.16.0.
  **CodeRabbit:** skips PRs to `dev` by config; release PR review/triage is recorded on the
  release PR.

## [0.15.0] — 2027-01-02

Fifteenth preview: extends the release gate with documentation contract checks, with no CLI/tool
runtime behavior changes. `verify:release` now requires exactly one versioned verification record
linked from README (`docs.verification`) and fails when `docs/ci.md` documents stale static/full
gate counts (`docs.gate_counts`); static checks total **25** and the full gate **36**. Core
bridge/MCP/ACP behavior, emitted report fields and guardrails are unchanged.

### Added

- **Documented gate counts check in `verify:release`** (`#214`): new `docs.gate_counts` static
  check compares `docs/ci.md`'s documented static and full gate counts against the actual check
  totals (static includes `docs.gate_counts` itself; full = static + 3 commands + 4 pack + 4
  AppImage); missing count sentences or stale numbers fail with documented vs actual counts.
  Static checks 24 → **25**; full gate 35 → **36**. Release-check suite 13 → **14**, total tests
  139 → **140**. Docs: `docs/ci.md` release verification section (new item 4, renumbered items,
  counts); no runtime/emitted behavior change.
- **Verification-record check in `verify:release`** (`#213`): new `docs.verification` static check
  requires exactly one `docs/verification/v<version>-*.md` file for the current version, non-empty
  with a leading Markdown `#` heading mentioning `v<version>`, linked from `README.md` as
  `docs/verification/<file>`; failures name the file and reason, missing, empty, wrong-heading,
  multiple and unlinked records are covered by negative tests. Static checks 23 → **24**; full
  gate 34 → **35** with commands/pack/AppImage. Release-check suite 12 → **13**, total tests 138 →
  **139**. Docs: `docs/ci.md` release verification section (new item 3, renumbered items, counts);
  no runtime/emitted behavior change.

### Changed

- **Post-release Pi clean-room verification of v0.14.0** (`#211`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.14.0 in
  a clean `/tmp` clone — **APPROVE**: annotated tag `v0.14.0` (`e9bf6ea1…`) peels to `455adee…`,
  `main`/`dev` both `455adee…`, GitHub Release latest/non-draft/non-prerelease (published
  2027-01-02T07:13:35Z); build/typecheck clean, **138/138 tests**, 19/19 targeted, **23/23 static**
  (54 markdown links, `docs.schemas` 4 contracts), JSON `--json` report `schemaVersion: 1`,
  `ok: true`, version `0.14.0`, full JSON `--appimage` gate **34/34** (SHA-256 `2cc970a4…455884`
  unchanged, no temp leftovers), pack 62 files **152,360 B packed / 692,256 B unpacked** at tag
  v0.14.0 matching docs; tagged artifacts unchanged. Release record (tag/release, main push CI
  `53264576988` + CodeQL `53264576905`, analysis `2529845797` 0 results / 0 open alerts, dev
  synced, milestone #16 closed) and post-release addendum recorded in verification record,
  `docs/ci.md`, release notes, TEAM and README (released status now that tag exists).

### Fixed

- **v0.15.0 release PR review fixes** (`#220`, PR #221): `docs.verification` now requires the
  complete current version token in the record heading (rejecting longer versions such as
  `v0.15.01` and prerelease suffixes) and a Markdown link destination in `README.md` resolving to
  the record (plain code paths and external URLs no longer pass); root/nested-style negative cases
  added. v0.15.0 release-gate notes no longer claim pending main-push CodeQL "(0 results)" before
  tagging; TEAM pattern formatted as inline code. Docs/tests only; no runtime/emitted change;
  total tests remain 140; pack sizes refreshed.

### Verification

- **140 automated tests** at release (release-check 14, audit-conformance 3, audit-fuzz 2,
  AppImage 24, markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining
  suites); typecheck/build clean.
- `npm run --silent verify:release -- --json --appimage <0.0.213>` → exit 0, stdout pure JSON
  (`schemaVersion: 1`, `ok: true`, version `0.15.0`), **36/36 checks** (25 static incl.
  `docs.verification`, `docs.gate_counts`, `docs.schemas` = 4 schema contracts valid, 3 commands,
  4 pack, 4 AppImage); 56 markdown files link-checked; pack `freebuff-bridge-0.15.0.tgz` 62 files
  (~155 KB packed, ~706 KB unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256
  unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #215 head `2b6ee90` (CI
  `53266945322`), dev push `785e679` (CI `53267527116`, CodeQL `53267527144`; analysis
  `2529920432` 0 results, 0 open alerts), PR #216 head `c73153a` (CI `53267926683`) and dev push
  `73133c8` (CI `53268230637`, CodeQL `53268230623`; analysis `2529939741` 0 results, 0 open
  alerts); release-prep PR and release PR `dev → main` gate the final head; `main` push CI +
  CodeQL run IDs and results are recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #215 (APPROVE: `docs.verification`
  logic handles missing/multiple/empty/whitespace/first-heading/README-link cases, multiple sorted,
  actionable messages, no false positive on real repo; 6 negative tests, 13/13 release-check,
  139/139 tests at PR head, 24/24 static/54 md, JSON 24/24, pack 62 files 153,255/696,991 at PR
  #215 head, no runtime change) and PR #216 (APPROVE: `docs.gate_counts` staticTotal includes
  itself, full = static + 11, regex/missing/mismatch messages correct, placed last, no off-by-one;
  fixture docs/ci + 5 negative tests, 14/14 release-check, 140/140 tests, 25/25 static/54 md, JSON
  25/25, pack 62 files 154,069/699,703 at PR #216 head, docs counts/renumbering accurate, no
  behavior change).
- **DeepSeek (freepi):** review attempts were unavailable for the rest of the UTC day after the
  provider per-user daily cap ($0.50, HTTP 429 `daily_cap`) was reached following earlier rate
  limits — **no DeepSeek verdict claimed for v0.15.0**.
- **Capy:** paired-device delegation continues to time out — no Capy verdict claimed for v0.15.0.
  **CodeRabbit:** skips PRs to `dev` by config; release PR review/triage is recorded on the
  release PR.

## [0.14.0] — 2027-01-02

Fourteenth preview: advertises JSON Schema output contracts for all MCP tools and enforces the
published JSON Schema documents in the release gate, with no CLI/tool runtime behavior changes.
The MCP SDK now validates successful tool `structuredContent` against each tool's advertised
`outputSchema`; `verify:release` adds a `docs.schemas` static check (23 static / 34 full checks).
Core bridge/MCP/ACP behavior, tool inputs, annotations, emitted report fields and guardrails are
unchanged.

### Added

- **MCP structured output schemas** (`#202`): all six `freebuff_*` tools now pass a zod
  `outputSchema` to the MCP server (advertised as JSON Schema in `tools/list`): status, run,
  start, turn, cancel and sessions payloads, including event/confirmation/error-code enums and
  optional fields. The MCP SDK validates successful `structuredContent` against the advertised
  schema on every call; error results (`isError: true`) keep the classified error envelope or
  failed-turn payload and are exempt. Added a `tools/list` contract test asserting object schemas
  and required fields for all six tools; MCP suite 6 → 7, total tests 136 → **137**. Docs:
  `docs/mcp.md` output schemas section, README MCP row; no tool input, annotation or behavior
  changes.

- **Published JSON Schema contracts enforced in `verify:release`** (`#203`): new `docs.schemas`
  static check requires `docs/verify-release.schema.json`, `docs/doctor.schema.json`,
  `docs/appimage-inspect.schema.json` and `docs/appimage-diff.schema.json` to exist, parse as JSON,
  and be draft 2020-12 object schemas with matching repo `$id`, non-empty `title`/`description`,
  `additionalProperties: false`, non-empty `properties`, and non-empty `required` entries declared
  in `properties`; failures name file + reason. Static checks 22 → **23**; full gate 33 → **34**
  with commands/pack/AppImage. Added fixture + negative tests for `docs.schemas`; release-check
  suite 11 → 12, total tests 137 → **138**. Docs: `docs/ci.md` release verification section and
  counts; no emitted behavior change.

### Changed

- **Post-release Pi clean-room verification of v0.13.0** (`#200`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.13.0 in
  a clean `/tmp` clone — **APPROVE**: annotated tag `v0.13.0` (`8299d643…`) peels to `43f2b72…`,
  `main`/`dev` both `43f2b72…`, GitHub Release latest/non-draft/non-prerelease (published
  2027-01-02T05:51:43Z); build/typecheck clean, **136/136 tests**, 41/41 targeted, **22/22 static**
  (52 markdown links), JSON `--json` report `schemaVersion: 1`, `ok: true`, version `0.13.0`, full
  JSON `--appimage` gate **33/33** (SHA-256 `2cc970a4…455884` unchanged, no temp leftovers), pack
  62 files **148,264 B packed / 671,939 B unpacked** at tag v0.13.0 matching docs; tagged artifacts
  unchanged. Release record (tag/release, main push CI `53256324993` + CodeQL `53256325047`,
  analysis `2529626847` 0 results / 0 open alerts, dev synced, milestone #15 closed) and
  post-release addendum recorded in verification record, `docs/ci.md`, release notes, TEAM and
  README (released status now that tag exists).

### Fixed

- **v0.14.0 release PR review fixes** (`#209`, PR #210): restored the historical v0.13.0
  Verification unpacked pack size to `~672 KB` (exact 671,939 B at tag `v0.13.0`; had drifted to
  `~692 KB`) and reworded v0.14.0 release-gate notes so pending `main` push CI/CodeQL results are
  not claimed before tagging. Docs-only; no code/schema/emitted change; total tests remain 138;
  pack sizes refreshed.

### Verification

- **138 automated tests** at release (release-check 12, audit-conformance 3, audit-fuzz 2,
  AppImage 24, markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining
  suites); typecheck/build clean.
- `npm run --silent verify:release -- --json --appimage <0.0.213>` → exit 0, stdout pure JSON
  (`schemaVersion: 1`, `ok: true`, version `0.14.0`), **34/34 checks** (23 static incl.
  `docs.schemas` = 4 schema contracts valid, 3 commands, 4 pack, 4 AppImage); 54 markdown files
  link-checked; pack `freebuff-bridge-0.14.0.tgz` 62 files (~152 KB packed, ~692 KB
  unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #204 head `4d5e7c5` (CI
  `53258989291`), dev push `6de14b7` (CI `53259618589`, CodeQL `53259618590`; analysis
  `2529713803` 0 results, 0 open alerts), PR #205 head `b85debf` (CI `53260161667`) and dev push
  `b0f053b` (CI `53260673138`, CodeQL `53260673124`; analysis `2529742432` 0 results, 0 open
  alerts); release-prep PR and release PR `dev → main` gate the final head; `main` push CI +
  CodeQL run IDs (0 results) recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #204 (APPROVE: 7/7 MCP,
  137/137 tests at PR head, 22/22 static/52 md, JSON 22/22, pack 62 files 150,056/681,696 at PR
  #204 head; outputSchema definitions match emitted `structuredContent` for all six tools and
  scenarios, tests/docs accurate, no findings) and PR #205 (APPROVE: 12/12 release-check,
  138/138 tests, 23/23 static/52 md, JSON 23/23, pack 62 files 151,487/688,343 at PR #205 head;
  `docs.schemas` failure cases/file+reason messages/truncation/10 negative cases verified, no
  false positives, docs counts accurate).
- **DeepSeek (freepi) review attempts:** independent Codex-provider review attempts on PR #204 and
  PR #205 failed HTTP 429 rate limits (provider retry limits; retry after 2027-01-02 06:22:57 UTC
  and 06:33:25 UTC respectively) — **no DeepSeek verdict claimed for v0.14.0**.
- **Capy:** paired-device delegation continues to time out — no Capy verdict claimed for v0.14.0.
  **CodeRabbit:** skips PRs to `dev` by config; release PR review/triage is recorded on the
  release PR.

## [0.13.0] — 2027-01-02

Thirteenth preview: publishes checked JSON Schema contracts for the remaining machine-readable CLI
reports (`doctor --json`, `appimage inspect --json`, `appimage diff --json`) and reuses a shared
dependency-free contract validator in tests, with no CLI/runtime behavior changes. Core
bridge/MCP/ACP behavior, defaults, existing command JSON outputs and Freebuff guardrails remain
unchanged.

### Added

- **Checked JSON Schema contract for `doctor --json`** (`#190`): new `docs/doctor.schema.json`
  (JSON Schema draft 2020-12, strict `additionalProperties: false`) documents the report shape:
  required `ok`, `bridge`, `node`, `platform`, `workspace`, `flags` (`trustAgents`, `debug`,
  optional non-negative `allowedRoots` count), deterministic `checks` (`name`/`status` enums,
  `detail`, optional `hint`) and non-negative `summary` counts. Extracted the dependency-free
  schema validator into shared `test/schema-validator.ts` (reused by the verify-release contract
  test), added enum support, and added tests validating emitted pass/warn/fail/skip/`--probe`
  reports plus real CLI `doctor --json` output with malformed negative samples. Docs: `docs/cli.md`,
  `docs/ci.md`, README; no change to emitted report fields.
- **Checked JSON Schema contracts for `appimage inspect` and `appimage diff` reports** (`#191`):
  new `docs/appimage-inspect.schema.json` and `docs/appimage-diff.schema.json` (JSON Schema draft
  2020-12, strict `additionalProperties: false`) document every field of the `--json` reports:
  inspect result/kind/source, optional desktop/identity/hashes (64-hex SHA-256 pattern)/sizes/
  markers (all 9 booleans)/buildInfo/resources/warnings/appimage metadata/extractedDir; diff
  result/kind `appimage_diff`/before-after sides/changed/changes (path, scalar or null values,
  expected)/notes/warnings. Extended the shared `test/schema-validator.ts` with `pattern` support
  and added tests validating live inspect, saved-report round-trip, unchanged/changed/mixed-kind/
  failed diff reports and malformed negative samples. Docs: `docs/appimage.md`, `docs/cli.md`,
  `docs/ci.md`, README; no change to emitted report fields.

### Changed

- **Post-release Pi clean-room verification of v0.12.0** (`#189`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.12.0 in
  a clean `/tmp` clone — **APPROVE**: annotated tag `v0.12.0` (`c887b108…`) peels to `4e16ca6…`,
  `main`/`dev` both `4e16ca6…`, GitHub Release latest/non-draft/non-prerelease (published
  2027-01-01T16:00:41Z); typecheck clean, **134/134 tests**, 14/14 targeted, **22/22 static**
  (50 markdown links), JSON `--json` report `schemaVersion: 1`, `ok: true`, version `0.12.0`,
  full JSON `--appimage` gate **33/33** (SHA-256 `2cc970a4…455884` unchanged, no temp leftovers),
  pack 62 files **146,586 B packed / 664,992 B unpacked** at tag v0.12.0 matching docs; tagged
  artifacts unchanged. Release record (tag/release, main push CI `53162249227` + CodeQL
  `53162249210`, analysis `2527144677` 0 results / 0 open alerts, dev synced, milestone #14
  closed) and post-release addendum recorded in verification record, `docs/ci.md`, release notes,
  TEAM and README (released status now that tag exists).

### Fixed

- **v0.13.0 release PR review fix** (`#198`, PR #199): shared schema validator
  (`test/schema-validator.ts`) now checks `Object.hasOwn(schema.properties, key)` before selecting
  a child schema, so extra own `constructor`, `toString` or `__proto__` properties are rejected by
  `additionalProperties: false` instead of selecting inherited `Object.prototype` members as
  schemas. Root and nested regression samples added to the verify-release, doctor and AppImage
  schema contract tests with valid controls preserved. Test-only validator bug; no runtime
  behavior or emitted report change; total tests remain 136. Docs/triage updated; pack sizes
  remeasured.

### Verification

- **136 automated tests** at release (release-check 11, audit-conformance 3, audit-fuzz 2,
  AppImage 24, markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites);
  typecheck/build clean.
- `npm run --silent verify:release -- --json --appimage <0.0.213>` → exit 0, stdout pure JSON
  (`schemaVersion: 1`, `ok: true`, version `0.13.0`), **33/33 checks** (22 static, 3 commands,
  4 pack, 4 AppImage); 52 markdown files link-checked; pack `freebuff-bridge-0.13.0.tgz` 62 files
  (~148 KB packed, ~672 KB unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256
  unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #193 head `9783499` (CI
  `53248675545`), dev push `3d9c8ca` (CI `53249213093`, CodeQL `53249212964`; analysis
  `2529436088` 0 results, 0 open alerts), PR #194 head `5ad2f94` (CI `53249820775`) and dev push
  `b3a33d6` (CI `53250756286`, CodeQL `53250756219`; analysis `2529475460` 0 results, 0 open
  alerts); release-prep PR and release PR `dev → main` gate the final head; `main` push CI +
  CodeQL run IDs (0 results) recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #193 (APPROVE: schema matches
  `DoctorReport`, validator handles enum/type/const/required/additionalProperties/items/minimum/
  minLength, 21/21 targeted, 135/135 tests, 22/22 static/50 md, JSON 22/22, no `src` behavior
  change) and PR #194 (APPROVE: inspect/diff schemas match TS interfaces, `pattern` support
  correct, 45/45 targeted, 136/136 tests, 22/22 static/50 md, JSON 22/22, no findings).
- **DeepSeek (freepi) active reviews:** independent Codex-provider subagents on
  `freepi/deepseek-v4.1-flash` reviewed PR #193 (APPROVE: schema field-for-field match, faithful
  validator extraction + enum, 9/9 mutation probes rejected, live CLI `doctor --json` validated,
  21/21 targeted, 135/135 tests, 22/22 static/50 md, JSON 22/22) and PR #194 (APPROVE: both
  schemas match report types, pattern guard additive, 24/24 AppImage, 136/136 tests, 22/22 static/
  50 md, JSON 22/22, 15 negative samples; no blockers/nits).
- **Capy:** paired-device delegation continues to time out — no Capy verdict claimed for v0.13.0.
  **CodeRabbit:** skips PRs to `dev` by config; release PR review/triage is recorded on the
  release PR.

## [0.12.0] — 2027-01-01

Twelfth preview: closes the last documented YAML-audit residual and publishes a checked JSON
Schema contract for the machine-readable release gate, with no CLI/runtime behavior changes.
Workflow and Dependabot audits now reject explicit YAML tags and directives, and
`docs/verify-release.schema.json` (validated by tests) documents `verify:release --json`. Core
bridge/MCP/ACP behavior, defaults, existing command JSON schema and guardrails are unchanged.

### Added

- **Checked JSON Schema contract for `verify:release --json`** (`#181`): new
  `docs/verify-release.schema.json` (JSON Schema draft 2020-12) documents the schemaVersion 1
  report shape: required fields, strict `additionalProperties: false`, non-negative integer
  summary counts, `version` string-or-null, non-empty check names. `docs/ci.md` links the schema
  and `test/release-check.test.ts` validates actual pass/fail/missing-package (`version: null`)
  reports against it with a dependency-free validator, plus negative malformed-report samples.
  Release-check suite 10 → 11; total tests 133 → 134.
- **Explicit YAML tags and directives rejected in CI audits** (`#180`): the workflow audits and
  `ci.dependabot` now fail closed on top-level YAML directives (`%YAML`, `%TAG`, `...` directive
  lines) and explicit tag tokens (`!tag`, `!!str`, `!<...>`) at block key/value/sequence and flow
  key/value/item node boundaries. Plain-scalar tag-like text (`echo ! important`), quoted tags,
  comments and block-scalar bodies remain valid. Regression cases added to `test/release-check.test.ts`
  and `test/audit-conformance.test.ts`; static checks remain 22.

### Changed

- **Post-release Pi clean-room verification of v0.11.0** (`#178`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.11.0 in
  a clean `/tmp` clone — **APPROVE**: tag `v0.11.0` (annotated `9ebe371…`) peels to `4a03482…`,
  `main`/`dev` both `4a03482…`, GitHub Release latest/non-draft/non-prerelease (published
  2027-01-01T07:05:19Z); `npm ci`, typecheck, **133/133 tests**, **22/22 static gate** (48 markdown
  links), JSON `--json --skip-commands` report `schemaVersion: 1`, `ok: true`, version `0.11.0`,
  **22/22**, full JSON `--appimage` gate **33/33** (SHA-256 `2cc970a4…455884` unchanged, no temp
  leftovers), targeted conformance+release-check **13/13**, pack 62 files **144,832 B packed /
  656,244 B unpacked** match, docs no stale sizes. Tagged release artifacts unchanged; release
  record (main CI `53104237290` + CodeQL `53104237428`, analysis `2525613919` 0 results, 0 open
  alerts; `dev` synced; milestone #13 closed) and post-release addendum recorded in verification
  record, `docs/ci.md`, release notes, README and TEAM.

### Fixed

- **v0.12.0 release PR review fixes** (`#187`, PR #188): implicit flow-sequence mapping detection now
  requires a valid YAML mapping separator (colon followed by whitespace, flow indicator or end), so
  the valid plain scalar `[foo:!bar]` is no longer treated as an implicit mapping/tag while
  `[os: !!str x]` and `[os: &runner ubuntu, os: *runner]` remain rejected. README release status now
  marks `v0.12.0` as **release pending tag** (prepared 2027-01-01) and points to GitHub Releases for
  the latest tagged release instead of claiming released before tagging; `verify:release` patterns
  preserved. Regression cases added; docs/triage updated; pack sizes refreshed.

### Verification

- **134 automated tests** at release (release-check 11, audit-conformance 3, audit-fuzz 2,
  AppImage 23, markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites);
  typecheck/build clean.
- `npm run --silent verify:release -- --json --appimage <0.0.213>` → exit 0, stdout pure JSON
  (`schemaVersion: 1`, `ok: true`, version `0.12.0`), **33/33 checks** (22 static, 3 commands,
  4 pack, 4 AppImage); 50 markdown files link-checked; pack `freebuff-bridge-0.12.0.tgz` 62 files
  (~147 KB packed, ~665 KB unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256
  unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #182 head `746dbe2` (CI
  `53129067506`), dev push `6a65142` (CI `53150682003`, CodeQL `53150682064`; analysis
  `2526839582` 0 results), PR #183 head `5458836` (CI `53150807927`) and dev push `0a776c0` (CI
  `53152878113`, CodeQL `53152878171`; analysis `2526896143` **0 results**, 0 open alerts).
  Release-prep PR and release PR `dev → main` gate the final head; release PR #186 review fixes
  (#187/PR #188) verified with regression tests; `main` push CI + CodeQL run IDs (0 results)
  recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` independently reviewed PR #182 (APPROVE:
  typecheck, 13/13 targeted, 133/133 tests, 22/22 static, tag/directive detection wired at
  block+flow boundaries, decoys handled, T17 updated, no issues) and PR #183 (APPROVE: schema
  constraints match report, validator meaningful with negative samples, 14/14 targeted, 134/134
  tests, docs/counts accurate). Capy delegation still timed out and Codex hit daily cap — no
  verdict claimed from them; release-prep PR and release PR reviews recorded on the release PR.

## [0.11.0] — 2027-01-01

Eleventh preview: makes the release gate machine-readable and locks the YAML audit rules into a
conformance corpus, with no CLI/runtime behavior changes. `verify:release --json` emits a
deterministic JSON report for CI/tooling, and a table-driven corpus covers accepted/rejected
workflow permissions, unsupported YAML constructs, pins/triggers and Dependabot rules. Core
bridge/MCP/ACP behavior, defaults, JSON schema and guardrails are unchanged.

### Added

- **Machine-readable `verify:release --json`** (`#169`): `npm run --silent verify:release -- --json` emits a
  single deterministic JSON document on stdout with `schemaVersion: 1`, `ok`, `version`,
  `summary` `{ total, passed, failed }` and `checks` `[{ name, ok, detail }]` (no timestamps, fixed
  check order). Gate-command stdio and progress lines are redirected to stderr so stdout remains
  parseable even without `--skip-commands`; default human output and exit codes (0/1/2) are
  unchanged, `--help` documents `--json`. Tests: release-check CLI JSON pass/fail/determinism/
  usage/human-unchanged assertions (release-check suite 9 → 10; total tests 130).
- **YAML audit conformance corpus** (`#170`): new `test/audit-conformance.test.ts` (3 table-driven
  tests) directly exercises `auditWorkflowPermissions`, `auditWorkflowText` and
  `auditDependabotConfig`: accepted permission variants (read-all/quoted/`{}`/flow/multiline
  flow/next-line flow, narrow job writes, `env`/`with`/nested permissions keys ignored); rejected
  permission cases (missing/write-all/top-level write/duplicate/empty/malformed/missing access);
  accepted YAML decoys (quoted globs, shell quotes, plain-scalar punctuation/continuations,
  multi-line quoted scalars, block-scalar `|+2`/`|2+`/`>+2`/`>2+`, quoted flow items); rejected
  unsupported YAML (document separators, anchors/aliases/merge keys in block/flow/explicit-key/
  implicit flow-sequence positions, comment-like closing quote hiding anchored job); pin/trigger
  conformance (unpinned/tag/missing-comment/docker/trigger forms/block-scalar decoys); Dependabot
  accepted/rejected cases (same-indent/dash-alone/quotes/comments/nested/missing directory;
  version/ecosystems/target/updates/unsupported constructs). Total tests 130 → 133 (conformance
  suite 3).

### Changed

- **Post-release Pi clean-room verification of v0.10.0** (`#167`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.10.0 in
  a clean `/tmp` clone — **APPROVE**: tag `v0.10.0` (annotated `a354fae…`) peels to `62b8fbb…`,
  `main`/`dev` both `62b8fbb…`, GitHub Release latest/non-draft/non-prerelease (published
  2027-01-01T04:25:25Z); `npm ci`, typecheck, **129/129 tests**, **22/22 static gate** (46 markdown
  links), release-check + audit-fuzz **11/11**, audit-fuzz deterministic (224/233 ms), pack 62
  files **143,004 B packed / 648,316 B unpacked** match, full `verify:release -- --appimage`
  **33/33** (SHA-256 `2cc970a4…455884` unchanged, no temp leftovers); both release-PR review-fix
  rounds verified present. Tagged release artifacts unchanged; release record (main CI
  `53087949205` + CodeQL `53087949204`, analysis `2525166520` 0 results, 0 open alerts; `dev`
  synced; milestone #12 closed) and post-release addendum recorded in verification record,
  `docs/ci.md`, release notes, README and TEAM.

### Verification

- **133 automated tests** at release (release-check 10, audit-conformance 3, audit-fuzz 2,
  AppImage 23, markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites);
  typecheck/build clean.
- `npm run verify:release -- --json --appimage <0.0.213>` → exit 0, stdout pure JSON
  (`schemaVersion: 1`, `ok: true`), **33/33 checks** (22 static, 3 commands, 4 pack, 4 AppImage);
  48 markdown files link-checked; pack `freebuff-bridge-0.11.0.tgz` 62 files (~145 KB packed,
  ~656 KB unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp
  leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #171 head `50d3f47` (CI
  `53095061737`), dev push `fbebf54` (CI `53095782928`, CodeQL `53095782823`; analysis
  `2525380444` 0 results), PR #172 head `a3afff6` (CI `53096228414`) and dev push `f5bd470` (CI
  `53098252345`, CodeQL `53098252405`; analysis `2525447492` **0 results**, 0 open alerts).
  Release-prep PR and release PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs
  (0 results) recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` independently reviewed PR #171 (APPROVE:
  typecheck, 130/130 tests, release-check 10/10, JSON schema/order/determinism, `version: null` on
  missing/invalid package.json, exit codes/usage unchanged, adversarial probes pass) and PR #172
  (APPROVE: conformance corpus meaningful/non-vacuous, 13/13 targeted, 133/133 tests, docs
  accurate). Capy delegation still timed out and Codex hit daily cap — no verdict claimed from
  them; release-prep PR and release PR reviews are recorded on the release PR.

## [0.10.0] — 2027-01-01

Tenth preview: closes the residual YAML-audit gap and fuzz-tests the auditors, with no CLI/runtime
behavior changes. `verify:release` now explicitly rejects unmodeled YAML constructs (document
separators, anchors, aliases, merge keys) so hidden mappings cannot bypass CI checks, and
deterministic fuzz tests cover the workflow/Dependabot audit scanners. Core bridge/MCP/ACP
behavior, defaults, JSON schema and guardrails are unchanged.

### Added

- **Fail-closed YAML construct checks in CI audits** (`#156`): the workflow audits
  (`ci.action_pins`, `ci.workflow_triggers`, `ci.workflow_permissions`) and `ci.dependabot` now
  explicitly reject YAML constructs the heuristic scanner does not model — document separators
  (`---`/`...`), anchors (`&name`), aliases (`*name`) and merge keys (`<<:`) — while ignoring
  comments, block-scalar bodies and quoted strings/globs. This closes the residual gap where
  merge keys/anchors could hide `write-all` permissions or extra documents. Regression fixtures
  cover workflow and Dependabot separators/anchors/aliases/merge keys plus quoted glob/comment/
  block-scalar decoys. Static checks remain 22.
- **Deterministic audit fuzz tests** (`#157`): new `test/audit-fuzz.test.ts` uses seeded
  mulberry32 PRNG to fuzz the workflow and Dependabot scanners: random valid workflows/Dependabot
  variants (indent styles, same-indent/dash-alone sequences, quotes, comments, quoted globs,
  shell-quoted and block-scalar decoys), fixed security injections (top-level/job write-all,
  missing top-level permissions, unpinned actions, `pull_request_target`, anchors/merge keys,
  bad versions/ecosystems/targets, nested/inline updates, unsupported YAML constructs), plus 60
  hostile workflow-like and 60 hostile Dependabot-like documents. Asserts no throws, deterministic
  results, bounded issue strings without raw control characters, fail-closed injections, valid
  templates passing, and <300 ms fuzz loops. Total tests 127 → 129 (audit-fuzz suite 2).

### Changed

- **Post-release Pi clean-room verification of v0.9.0** (`#154`): a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` independently verified the released v0.9.0 in a
  clean `/tmp` clone — **APPROVE**: tag `v0.9.0` (annotated `d96e049…`) peels to `8ce5222…`,
  `main`/`dev` both `8ce5222…`, GitHub Release latest/non-draft/non-prerelease; `npm ci`,
  typecheck, **126/126 tests**, **22/22 static gate** (44 markdown links), release-check +
  markdown-fuzz **10/10**, pack 62 files **137,771 B packed / 622,927 B unpacked** match, full
  `verify:release -- --appimage` **33/33** (SHA-256 `2cc970a4…455884` unchanged, no temp
  leftovers); release-PR review fixes verified present. Tagged release artifacts unchanged; release
  record (main CI `53044058948` + CodeQL `53044059037`, analysis `2523966440` 0 results, 0 open
  alerts; `dev` synced; milestone #11 closed) and post-release addendum recorded in verification
  record, `docs/ci.md`, release notes, README and TEAM.

### Fixed

- **v0.10.0 release PR review hardening** (`#163`, PR #164): replaced line-based quote masking in
  unsupported-YAML detection with structural node scanning (block keys/values, sequence items,
  flow collections via `parseFlowNodeAt`, multi-line quoted scalar state), so plain-scalar
  apostrophes cannot mask later flow anchors/aliases or hide flow-job `write-all` mappings, while
  plain-scalar punctuation (`feature-*suffix`, `ls -- *test.ts`) and shell-quoted decoys
  (`run: echo '<<: *decoy'`) remain valid; multi-line quoted scalars (`"first\n <<: *decoy\n
  last"`) pass; `parseBlockScalarHeader` accepts both indicator orders (`|+2`/`|2+`, `>+2`/`>2+`).
  Second CodeRabbit review round: normalized explicit-key (`?`) indicators before key token
  checks, preserved multi-line quote state through comment removal (comment-like closing quote
  lines such as `# "` no longer hide anchored jobs), skipped plain-scalar continuation lines by
  owning indent, audited implicit mapping items in flow sequences (`[ os: &runner ubuntu, os: *runner ]`)
  while keeping quoted scalars scalar; escaped table pipes in threat-model/TEAM docs. Regression
  tests added for all findings; 129 tests remain, static checks 22.

### Verification

- **129 automated tests** at release (release-check 9, audit-fuzz 2, AppImage 23, markdown-fuzz 2,
  bridge 12, report-fuzz 3, examples 3, plus remaining suites); typecheck/build clean; audit-fuzz
  loops asserted <300 ms (observed ~35 ms workflow / ~14 ms Dependabot; Pi runs ~57 ms / ~22 ms).
- `npm run verify:release -- --appimage <0.0.213>` → exit 0, **33/33 checks** (22 static incl.
  fail-closed YAML constructs in workflows + Dependabot, 3 commands, 4 pack, 4 AppImage); 46
  markdown files link-checked; pack `freebuff-bridge-0.10.0.tgz` 62 files (~143 KB packed,
  ~648 KB unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp
  leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #158 final head `e820232`
  (CI `53047087983`; first head `394611d` CI `53046421893`), PR #159 head `14bef1e` (CI
  `53048208663`); dev push `bb4a74b` (CI `53048713123`, CodeQL `53048713178`; analysis
  `2524100573` **0 results**, 0 open alerts) green. Release-prep PR and release PR `dev → main`
  gate the final head; release PR #162 review fixes (#163/PR #164, #165/PR #166) verified with
  regression tests; `main` push CI + CodeQL run IDs (0 results) recorded on the release PR before
  tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` independently reviewed PR #158 (APPROVE:
  detection logic/fail-closed checks pass, 127/127 tests, 22/22 static, no fail-open; minor
  false positive on a shell-quoted plain-scalar decoy fixed in `e820232` with regression,
  re-verified CI) and PR #159 (APPROVE: typecheck, 129/129 tests, 22/22 static, 5 deterministic
  fuzz runs, bounded timing, docs consistent). Capy delegation still timed out and Codex hit
  daily cap — no verdict claimed from them. Release-prep PR and release PR reviews are recorded
  on the release PR.

## [0.9.0] — 2027-01-01

Ninth preview: hardens CI supply-chain checks and Markdown report validation with no CLI/runtime
behavior changes. `verify:release` now audits workflow least-privilege permissions and Dependabot
config (static checks 20 → 22, full gate 31 → 33), and deterministic fuzz tests lock in the safe
GitHub-flavored Markdown escaping invariants for `appimage inspect/diff --markdown`. Core
bridge/MCP/ACP behavior, defaults, JSON schema and guardrails are unchanged.

### Added

- **CI least-privilege + Dependabot audits in `verify:release`** (`#140`): two new static checks.
  `ci.workflow_permissions` requires explicit top-level `permissions:` in every workflow, allows
  only read-only top-level scopes (`read`/`none`, `read-all`, `{}`), permits narrow job-level writes
  (e.g. CodeQL `security-events: write`), forbids `write-all` anywhere, and rejects malformed
  scopes/access values, invalid shapes, duplicate or empty top-level blocks while ignoring comments
  and block-scalar script bodies. `ci.dependabot` requires `.github/dependabot.yml` (or `.yaml`)
  with `version: 2`, `npm` + `github-actions` update entries and `target-branch: dev` on every
  entry. Static checks 20 → 22; full gate 31 → 33; `test/release-check.test.ts` expanded with
  positive/negative fixtures (release-check suite 6 → 8; total 124 tests).
- **Deterministic Markdown fuzz tests** (`#141`): new `test/markdown-fuzz.test.ts` uses a seeded
  mulberry32 PRNG to generate 32 hostile report pairs plus coverage cases (every hostile fragment
  class, hostile enum-like `kind`/`level` casts, >100 resources). Asserts inspect/diff Markdown
  output is deterministic and safe: no raw control/bidi/zero-width chars, no raw `http(s)://`,
  `www.` or `@`, no raw HTML/angle brackets except static `<wbr>` inside `&#64;<wbr>`, consistent
  pipe counts per Markdown table group, and distinct rendering for booleans/null/numbers vs quoted
  strings, space runs, literal `␣`, and single/double backslashes; fuzz loop stays under 300 ms.
  Total tests 124 → 126 (new markdown-fuzz suite 2).

### Changed

- **Post-release Pi clean-room verification of v0.8.0** (`#138`): after the Pi provider was fixed
  (refreshed model `magpie/freeai/cheaperinference/beam-contributor`), a fresh Pi subagent
  independently verified released v0.8.0 in a clean `/tmp` clone: tag/heads/release PASS, `npm ci`,
  typecheck, **122/122 tests**, **20/20 static gate** (42 markdown links), AppImage **23/23**, manual
  `appimage inspect --markdown`, `--json --markdown` exit 2, pack sizes 130,384 B / 580,059 B match
  — **APPROVE**. Fixed Pi's one cosmetic finding: README status now says "`dev` is synced with
  `main` between release batches" (previously "integrates the next preview" while both pointed at
  `bc5fdca`). Tag/release artifacts unchanged; verification record addendum added.

### Fixed

- **CodeQL `js/bad-tag-filter` in Markdown fuzz coverage regex** (`#145`, canonical #146, PR #147):
  made the raw HTML coverage pattern case-insensitive (`/i`) so it matches upper/lower-case tags;
  cleared the open high alert #3 reported on dev push `446d877`; dev push `46b71b5` CodeQL
  analysis `2523532607` reports 0 results.
- **v0.9.0 release PR review hardening** (`#150`, PR #151): workflow permissions audit now inspects
  only workflow/job declarations (ignores `permissions` keys in `env`/`with`/steps), traverses
  flow-style job mappings (inline/next-line/`jobs: {...}`) and rejects `write-all` there, unquotes
  scalar `read-all`/`write-all`, collects multiline flow mappings, and rejects flow entries missing
  an access value; Dependabot audit accepts same-indent block sequences under `updates:` and
  rejects nested mappings that are not the direct update sequence. Markdown fuzz collision test
  no longer adds unique prefixes, skips duplicate raw inputs and adds `&`/`a&amp;`/`aamp;` collision
  pairs. Docs corrected (unmodeled YAML may go undetected; scope names checked for spelling only)
  and duplicate README/architecture v0.9.0 verification links removed.

### Verification

- **126 automated tests** at release (AppImage 23, markdown-fuzz 2, release-check 8, bridge 12,
  report-fuzz 3, examples 3, plus the remaining suites); typecheck/build clean. Markdown fuzz loop
  asserted <300 ms; 32 seeded hostile report pairs plus all-fragment/enum-cast/>100-resource cases.
- `npm run verify:release -- --appimage <0.0.213>` → exit 0, **33/33 checks** (22 static incl.
  `ci.action_pins` 5 uses / 2 workflows, `ci.workflow_triggers`, `ci.workflow_permissions`
  least-privilege in 2 workflows, `ci.dependabot` version 2 + npm/github-actions target dev;
  3 commands, 4 pack, 4 AppImage); 44 markdown files link-checked; pack
  `freebuff-bridge-0.9.0.tgz` 62 files (~138 KB packed, ~623 KB unpacked);
  real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #142 (`de5a2b3`, CI
  `53025162510`), dev push `0c9fca0` (CI `53025587718`, CodeQL `53025587846`, analysis
  `2523405551` 0 results), PR #143 (`49517bd`, CI `53028022832`), dev push `446d877` (CI
  `53028654621`, CodeQL `53028654555`; analysis `2523497073` had 1 result = high `js/bad-tag-filter`
  alert #3), PR #147 (`d5e1e88`, CI `53029608180`) and dev push `46b71b5` (CI `53029873246`,
  CodeQL `53029873407`, analysis `2523532607` **0 results**, alert #3 fixed). Release-prep PR and
  release PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs (0 results) are
  recorded on the release PR before tagging.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` independently reviewed PR #142 (APPROVE:
  typecheck, 124/124 tests, 22/22 static; adversarial probes found no fail-open bypass), PR #143
  (APPROVE: clone at `49517bd`, npm ci 25 packages, 126/126 tests, 22/22 static, 3 deterministic
  fuzz runs, docs accurate) and PR #147 (APPROVE: diff scope, npm ci, typecheck, markdown-fuzz
  2/2, 22/22 static, 126/126 tests, minimal `/i` fix). Capy delegation still timed out and Codex
  hit its daily cap — no verdict claimed from them. Post-release v0.8.0 Pi verification and README
  wording fix remain recorded via #138/PR #139.

## [0.8.0] — 2026-12-31

Eighth preview: adds safe GitHub-flavored Markdown output for `appimage inspect`
(`--markdown`), companion to `appimage diff --markdown`, reusing the hardened escaping/URL/@/mailto
helpers. No core bridge/MCP/ACP runtime behavior changes; defaults, JSON schema and guardrails are
unchanged.

### Added

- **`appimage inspect --markdown`** (`#131`): safe GFM inspection report (heading + Result/Kind/
  Warnings/Markers summary; Field/Value table for source, kind, result, identity, desktop, AppImage,
  app.asar, orchestrator, buildInfo JSON, extracted path; 9-row Markers table; Resources table
  capped at 100 rows with remainder note; Warnings table; disclaimer). Reuses hardened Markdown
  escaping/URL/@/mailto/entity helpers; mutually exclusive with `--json` (usage exit 2); existing
  text/JSON/`--keep-extracted`/`--app-dir` behavior unchanged. Tests: hostile inspect report +
  CLI `--markdown`/conflict; AppImage suite 22 → 23 (total 122). Docs: `docs/appimage.md`,
  `docs/cli.md`, README; threat model T15/T16 updated.

### Verification

- **122 automated tests** at release (121 + 1 inspect Markdown formatter test; AppImage suite 23,
  bridge 12, release-check 6, fuzz 3, examples 3); typecheck/build clean.
  `npm run verify:release -- --appimage <0.0.213>` → exit 0, **31/31 checks** (20 static, 3 commands,
  4 pack, 4 AppImage); 40 markdown files link-checked; pack `freebuff-bridge-0.8.0.tgz` 62 files
  (~130 KB packed, ~580 KB unpacked); real 0.0.213 inspect/diff clean, SHA-256 unchanged, no temp leftovers;
  real `appimage inspect <0.0.213> --markdown` prints safe field/markers/resources tables with
  `&#64;<wbr>` identity and URL entities; `--json --markdown` exits 2.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #132 (`666439e`, CI
  `52998181554`); `dev` push `f61c0f4` (CI `52998552459`, CodeQL `52998552492`) green. Release prep
  PR and release PR `dev → main` gate the final head; `main` push CI + CodeQL must be green before
  tagging (recorded on release PR).
- **Review/availability:** release PR #124 was CodeRabbit-APPROVED after three rounds for v0.7.0;
  v0.8.0 PR #132 had lead review only (Capy delegation timed out; Pi auth 401; Codex daily cap).
  No Capy/Pi/Codex verdict is claimed for v0.8.0; no live signed-in Freebuff/Desktop run.

## [0.7.0] — 2026-12-31

Seventh preview: CI-friendly Markdown summaries for `appimage diff` plus cancellation-test
reliability. Adds `--markdown` output with entity-escaped GFM tables, stabilizes the timing-sensitive
cancel test and adds deterministic grace-expiry coverage. No core bridge/MCP/ACP runtime behavior
changes; defaults, diff JSON schema and Freebuff guardrails are unchanged.

### Added

- **`appimage diff --markdown` CI summaries** (`#119`): new mutually-exclusive Markdown output mode
  (`--json` + `--markdown` is a usage error, exit 2) printing a GFM report with result summary
  (`CHANGED`/`SAME`/`FAILED`, total/expected/signal counts), before/after table, notes, sorted
  changes table (or `No changes`), warnings table and disclaimer. Untrusted values, paths, notes,
  warnings and enum-like cells (`kind`, `level`) pass through existing diff sanitizers plus
  newline collapsing and HTML-entity escaping for Markdown/HTML metacharacters (`|`, backticks,
  `<`, `>`, `&`, `_`, `*`, `[`, `]`, `~`, `\`), so table/HTML injection is prevented; bare
  `scheme://`/`www.` autolinks are neutralized (`&#58;`/`&#46;` with original `www.` case
  preserved), every `@` becomes `&#64;<wbr>` so identity cells (incl. prerelease `0.7.0-beta`) and
  email-like values cannot become `mailto:` links, string values are double-quoted to stay
  distinct from booleans/null/numbers/empty string (`true` → `yes` vs `"yes"`, `null` →
  `(absent)` vs `"(absent)"`, empty string → `""`), strings encode spaces/markers/backslashes
  injectively (space → visible `␣`, literal U+2423 `␣` → `\␣`, literal `\` → `\\`, spaces emitted
  as `&#9251;`), and change values keep sanitized diff limits (up to 600 chars; source 500,
  identity 200/80/200, warnings 650) so long differing values remain visible. Policy flags and exit
  precedence are unchanged. Works with saved-report baselines, AppImages and AppDirs. Docs:
  `docs/appimage.md`, `docs/cli.md`, README; threat model T15/T16 updated. Release-PR #124 review
  findings (round 1: string/primitive collisions, 180-char cutoff, bare URL links, `kind`/`level`
  escaping; round 2: visible whitespace, case-preserving `WWW.`, `@` mailto autolinks; round 3:
  literal `␣` vs space collision) fixed in #125/PR #126, #127/PR #128 and #129/PR #130.
- **Cancellation test stabilization** (`#118`): raised the ready-path test `cancelGraceMs` from
  250 ms to 1 s to remove the hosted-CI timing race that flaked Node 24 on PR #117 (`'exited' !==
  'ready'`), and added a deterministic `ignore-cancel` fake scenario + grace-expiry test asserting
  cancelled result, terminated/exited session and clean `cancelSession` close. Bridge suite
  11 → 12 tests; no production behavior change.

### Verification

- **121 automated tests** at release (118 + 1 grace-expiry bridge test + 2 Markdown formatter tests;
  AppImage suite 22, bridge 12, release-check 6, fuzz 3, examples 3); typecheck/build clean.
  `npm run verify:release -- --appimage <0.0.213>` → exit 0, **31/31 checks** (20 static, 3 commands,
  4 pack, 4 AppImage); 40 markdown files link-checked; pack `freebuff-bridge-0.7.0.tgz` 62 files
  (~128 KB packed, ~567 KB unpacked); real 0.0.213 inspect/diff clean, SHA-256 unchanged, no temp leftovers;
  real `appimage diff <same> --markdown` prints SAME summary, `--json --markdown` exits 2; GitHub
  GFM render check of hostile Markdown (prerelease identity, URLs/www, visible spaces, space vs
  literal `␣`, single/double backslash, email-like values, `<script>`/pipes/backticks) produced 0
  anchors / 0 raw `<script>` with literal URLs/quotes/emails and distinct `a␣b` vs `a\␣b`, `x\\y`
  vs `x\\\\y` cells.
- Readiness: `npx tsx --test test/bridge.test.ts` 12/12 and 10/10 repeated runs green locally
  (pre-existing Node 24 flake addressed by #118; no production code changed).
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #120 (`47d53d4`), #121
  (`3d1a575`), #123 (`ae7d744`), #126 (`5c1af53`, CI `52934667880`), #128 (`31ec3c3`, CI
  `52943844728`) and #130 (`dac131a`, CI `52990183872`); `dev` pushes `56f5d65` (CI `52921378892`,
  CodeQL `52921378880`), `45786ce` (CI `52924851404`, CodeQL `52924851433`), `dec837e` (CI
  `52927055414`, CodeQL `52927055433`), `f5fa722` (CI `52936116031`, CodeQL `52936116027`) and
  `eb573f7` (CI `52948999537`, CodeQL `52948999530`) green. PR #130 merge-commit checks and release
  PR #124 final head/main push CI + CodeQL are recorded on PR #124 before tagging; CodeQL analyses
  0 results.
- **Capy availability:** paired-device doctor OK (API/device/linked `/tmp`), but review delegations
  for PR #117 (round 3), #120, #121, #126, #128 and #130 timed out — no Capy verdict is claimed for
  v0.7.0 PRs.
- **Pi / Codex availability:** Pi provider auth failed twice (401) and Codex hit its per-user daily
  cap (`$0.50`); no Pi/Codex verdict is claimed. v0.7.0 verification is lead-run with hosted CI.

## [0.6.0] — 2026-12-31

Sixth preview: supply-chain and release-gate hardening. Adds a workflow action-pin/trigger audit to
`verify:release`, deterministic fuzz tests for saved-report JSON parsing and diff invariants,
example-config validation tests, and a threat-model extension covering v0.3.0–v0.5.0. No
CLI/runtime behavior changes; defaults, JSON schema, and Freebuff guardrails are unchanged.

### Added

- **Workflow pin audit in `verify:release`** (`#103`): new static checks `ci.action_pins` (every
  external `uses:` in `.github/workflows/*.yml|*.yaml` must be pinned to a full 40-hex lowercase
  commit SHA with a `# vX.Y.Z` version comment — three numeric components plus token boundary; local
  `./` actions allowed; digest-pinned `docker://...@sha256:<64 lowercase hex>` accepted) and
  `ci.workflow_triggers` (`pull_request_target` forbidden in top-level `on` scalar, flow/block
  sequence, flow/block mapping, quoted-key, multiline-flow and zero-indented block-sequence forms).
  The context-aware YAML subset scanner in `src/workflow-audit.ts` ignores comments and block-scalar
  script bodies using the scalar's actual content boundary, audits `uses` only in step and
  reusable-workflow job mappings (ignoring `env`/`with` data keys), resolves continued scalar
  values, keeps version comments attached to their own action entry, handles quoted keys plus
  single/multi-line flow mappings, resolves same-indent step sequences and next-line flow
  collections for `jobs:`, job values and `steps:` (unscanned flow adds a pin issue), and uses YAML
  scalar-boundary quote detection so apostrophes in plain scalars (Don't) do not hide fields.
  `ci.workflow_triggers` also covers `on:` scalar/sequence values starting on the line below `on:`.
  Real repo: 5 action uses pinned across `ci.yml` and `codeql.yml`; regression tests cover unpinned
  tags, short SHAs, incomplete/extra version comments, quoted pins, flow mappings, digest-pinned/
  malformed docker actions, local actions, block-scalar decoys/sibling keys, brace-in-plain-scalar
  and apostrophe decoys, continued values, env/with false positives, per-action comment
  attribution, same-indent steps, second-job continuation, next-line flow collections and all
  forbidden/allowed trigger forms (release-check suite 5 → 6). Static checks 18 → 20; full gate
  29 → 31.
- **Deterministic report-fuzz tests** (`#104`): `test/report-fuzz.test.ts` uses seeded PRNGs and
  runs in ~0.09–0.15 s of test-body time depending on load (under the `<300 ms` budget): 140 mutated
  saved-report objects
  (missing/wrong fields, limits, buildInfo deep/obfuscated keys, raw sizes, controls/bidi) must
  return a bounded sanitized report or `BridgeError('invalid_input')` (never raw exceptions), with
  no prototype keys or raw control leakage and accepted reports self-diffing unchanged; 120 random
  malformed JSON strings only throw generic `invalid_input` with no control chars echoed; 24 pairs
  of varied schema-valid reports (10 generated with hostile identity/desktop/buildInfo, resource
  paths and warnings) keep diff schema/sorting/expected/changed invariants and contain no raw
  controls/bidi or secret-shaped values in text/JSON, with explicit coverage assertions for
  resource, warning, buildInfo and identity/desktop changes. 3 tests.
- **Example config validation tests** (`#105`): `test/examples.test.ts` parses and checks
  `claude-mcp.json`, `zed-agent-servers.json`, `opencode-mcp.jsonc` (JSONC comment/trailing-comma
  handling) and a dependency-free TOML subset parser for `codex-config.toml` (tables, keys, basic
  strings with validated TOML escapes, arrays, booleans, decimal ints without leading zeros; rejects
  invalid syntax, duplicate tables/keys, key/table and ancestor-key conflicts; asserts
  `command`/`args` stay under `mcp_servers.freebuff-bridge` and env values under its `.env` table),
  plus placeholder-path/no-secret checks and README references across example docs. 2 → 3 tests.
- **Threat-model extension** (`#106`): `docs/security/threat-model-addendum-appimage.md` §7 covers
  `appimage diff` policy gating, saved-report JSON baseline threats/controls (T10–T19: bounded
  read, prototype-key collisions, sensitive-key redaction, parse-error non-disclosure, report
  spoofing, control-character sanitization, CI supply chain/pinned actions/push-only CodeQL,
  release-script misuse, parser exception/depth limits) and review register additions (R1–R12) with
  honest residuals; references renumbered §8. Capy active review: **approve**, four doc nits applied.
  CodeRabbit reviews of release PR #113 (round 1: 10 minor + 1 nitpick + #104 runtime warning;
  round 2: 7 minor + 1 doc minor; round 3: 5 code + 2 doc minor) triaged and fixed in #114/PR #115,
  PR #116 and PR #117: context-aware workflow scanner (YAML scalar-boundary quotes, next-line
  triggers/flow collections, same-indent steps), hardened TOML parser, varied diff fuzz inputs,
  T11/T12/T16/T17/T18/T19/scoping and recorded-run doc corrections; OpenGrep `.exec` finding was a
  false positive (`RegExp.exec`, not `child_process`).

### Verification

- **118 automated tests** at release (111 + 3 fuzz + 2 original examples + 1 structured TOML test +
  1 workflow edge-case test; AppImage suite 20, release-check 6, fuzz 3, examples 3); typecheck/build
  clean. `npm run verify:release -- --appimage <0.0.213>` → exit 0, **31/31 checks** (20 static,
  3 commands, 4 pack, 4 AppImage); 38 markdown files link-checked; pack
  `freebuff-bridge-0.6.0.tgz` 62 files (123,281 B packed, 550,679 B unpacked); real 0.0.213
  inspect/diff clean, SHA-256 unchanged, no temp leftovers; real baseline roundtrip
  report-vs-AppImage exit 0 `ok:true`/`changed:false`.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #108 (`10f7341`), #109
  (`f35016e`), #110 (`5e850b3`), #111 (`9f2f351`), release-prep PR #112 (`92de381`), PR #115
  (`083875d`), PR #116 (`ff651c5`; final head `6c587af` CI `52910797128` green after a transient
  Node 24 `bridge.test.ts:92` timing failure passed on rerun) and PR #117 (final head checks
  recorded on PR #113); release PR #113's final head and post-merge `main` push CI + CodeQL must
  be green before tagging (recorded on PR #113). `dev` pushes `55385ae` (CI `52886427618`, CodeQL
  `52886427590`), `44488ae` (CI `52887133121`, CodeQL `52887133138`), `ee4719d` (CI `52887872784`,
  CodeQL `52887872732`), `0bb6938` (CI `52888703569`, CodeQL `52888703563`), `a3961ec` (CI
  `52891739384`, CodeQL `52891739360`), `02dc7e3` (CI `52900315315`, CodeQL `52900315394`), and
  PR #116 merge commit `64c3eed` (CI `52910979625`, CodeQL `52910979699`) are green; CodeQL
  analyses 0 results.
- **Capy active reviews (workspace `/tmp/fb-capy-v050`):** v0.5.0 re-check at `8674564` — approve,
  no remaining findings; threat-model PR #111 (`9f2f351`) — **approve**, no overclaims/missing
  threats/wrong citations, four non-blocking nits applied; release-prep PR #112 (`85d71ee`) —
  **approve** after two doc nits applied; PR #115 (`083875d`) — **approve** after all round-1
  CodeRabbit findings fixed; round-2 PR #116 — **approve**, no blocking findings; round-3 PR #117
  review timed out twice on the paired device, so no Capy verdict is claimed for round 3. Capy did
  not independently review #103–#105 code.
- **Pi / Codex availability:** Pi provider auth failed twice (401, no Nous Portal token); Codex hit
  its per-user daily cap (`$0.50`, resets UTC midnight). No Pi verdict is claimed; release
  verification record is lead-run with Capy active review notes.

## [0.5.0] — 2026-12-31

Fifth preview: `appimage diff` can compare artifacts against saved inspection-report JSON baselines
(no need to keep old ~250 MB AppImages), with a maintainer release runbook and report-parser
hardening. Default artifact diff behavior/JSON schema and Freebuff guardrails are unchanged.

### Added

- **Saved-report baselines for `appimage diff`** (`#87`): a positional path ending in `.json` is
  parsed as a saved `appimage inspect --json` report (max 1 MiB, strict schema/type validation,
  all 9 markers, 64-hex hashes, integer sizes, resources ≤ 500, warnings ≤ 200, bounded/sanitized
  `buildInfo`; unknown fields and `extractedDir` dropped; every string ANSI/control/bidi-stripped
  and redacted). Report inputs are never executed; report/artifact and report/report comparisons
  support `--json`, mixed-kind notes and `--fail-on-change`/`--fail-on-signal`; malformed/missing/
  oversized reports exit 1 (`invalid_input`, no stdout report). 5 report-baseline test suites
  (111 tests total).
- **Release runbook + baseline docs** (`#88`): `docs/runbooks/release.md` documents the end-to-end
  issue → PR → required checks → `verify:release` → release PR → tag/Release → `dev` sync →
  Dependabot/CodeQL/CodeRabbit handling procedure; `docs/research/appimage-change-tracking.md` v4
  documents `.json` report-baseline inputs, validation/trust and unchanged gating semantics
  (lead-authored while Codex hit its provider daily cap).
- **Verification record** (`#89`): `docs/verification/v0.5.0-baseline-diff.md` records the
  lead-run verification, Pi/Capy/Codex availability, Capy's later active red-team run in
  `/tmp/fb-capy-v050`, and the follow-up fixes.

### Security

- **Report-input hardening + parse-error fix** (`#92`, `#99`): strict bounded validation,
  buildInfo keys sanitized before the prototype-name check (zero-width/obfuscated keys that collapse
  to `__proto__`/`constructor`/`prototype` are skipped) with null-prototype maps, length caps and
  `sanitizeField` redaction for all report strings; malformed JSON now returns fixed `Invalid
  inspection report JSON` instead of `JSON.parse` input snippets that could echo bytes from
  arbitrary files. Tests assert token-shaped secrets and private paths in malformed reports are
  not echoed, and obfuscated buildInfo keys cannot collide with prototype names.
- **Red-team + bot review fixes** (`#101`): saved-report `buildInfo` sensitive key names
  (`password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `fingerprint`, …) are masked
  to `[redacted]` before recursing; objects/arrays at depth 3 become fixed `[depth-limit]` (no
  untrusted traversal/stringify); collapsed duplicate keys keep the first value; raw report strings
  >4096 chars and raw buildInfo keys >512 chars are rejected before redaction; report reads use a
  bounded open/read loop (≤1 MiB) instead of stat→unbounded readFile; `desktop.exec` uses the
  inspector's 300-char cap and buildInfo strings keep `…[truncated]`, so unchanged artifacts
  round-trip SAME; `ok` is forced `false` when any warning is level `error`. Runbook fixes: fetch
  latest `origin/dev` before the release-prep branch, sync `main` into `dev` before a recovery PR,
  fail-fast tag creation + commit verification before push/release, explicit
  `refs/heads/main:refs/heads/dev` sync refspec, pending post-merge wording in TEAM.

### Verification

- 111 automated tests at release (AppImage suite 20 tests including 5 report-baseline suites);
  `npm run verify:release -- --appimage <0.0.213>` → exit 0, **29/29 checks** (18 static, 3
  commands, 4 pack, 4 AppImage); pack `freebuff-bridge-0.5.0.tgz` 59 files (108,878 B packed,
  471,012 B unpacked); real 0.0.213 inspect exit 0, diff-vs-self clean, SHA-256 unchanged, no temp
  leftovers. Real baseline roundtrip after fixes: `inspect --json` → 2,525-byte report → `diff
  report.json Freebuff-0.0.213.AppImage --json` → exit 0 in 4.42 s, `ok:true`, `changed:false`;
  report-vs-itself SAME with no execution.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #91 (`828e3a7`), #93
  (`0b7112c`), #94 (`cd60f2b`), #95 (`20cb720`), #100 (`d7fad6f`), #102, and `dev` pushes `519d669`
  (CI `52840735794`, CodeQL `52840735817`), `6fcb4bc` (CI `52842695181`, CodeQL `52842695348`),
  `01e4524` (CI `52844604710`), `734cfee` (CI `52845345317`, CodeQL `52845345329`), `33a1df9` (CI
  `52846840460`, CodeQL `52846840424`), `999357d`; CodeQL analyses 0 results.
- **Team availability (honest):** Pi failed twice with upstream auth 401 (`No access token found
  for Nous Portal login`) and Codex hit its per-user daily cap (`$0.50`, resets UTC midnight), so
  #88 docs are lead-authored. **Capy became active** via paired-device workspace
  `/tmp/fb-capy-v050` and red-teamed v0.5.0 (#90): verdict "ship-ready with one Medium redaction
  gap" plus three Low findings and docs notes — all fixed in #101/PR #102; Capy re-check requested.
  No Pi verdict is claimed.

## [0.4.0] — 2026-12-31

Fourth preview: CI-friendly gating for `appimage diff`, a read-only release verification script, and
push-only CodeQL code scanning. Default `appimage diff` behavior and JSON schema are unchanged.

### Added

- **Diff policy flags** (`#68`): `appimage diff --fail-on-change` exits 3 when both inspections
  are ok and any change exists; `--fail-on-signal` exits 3 when any change has `expected: false`
  (unexpected/signal change) while expected-only build noise or no changes exits 0. The report is
  still printed (text/JSON schema unchanged) with a one-line stderr diagnostic; failure (`ok:false`,
  exit 1) takes precedence; both flags together is a usage error (exit 2). Mixed AppImage/AppDir
  comparisons report a signal `kind` change, so `--fail-on-signal` exits 3 on them. See
  `docs/appimage.md`.
- **Gating guidance + upstream watch** (`#73`): `docs/research/appimage-change-tracking.md` §7
  documents exit 0/1/2/3 precedence, CI examples, mixed-kind behavior and `expected`-tag caveats;
  a dated 2026-12-31 upstream watch records `freebuff` npm still `0.2.39`, Desktop not on npm, and
  no primary source naming an AppImage newer than `0.0.213`.
- **Release verification script** (`#69`): `npm run verify:release -- [--appimage <path>]`
  (`src/release-check.ts`, `scripts/verify-release.ts`) checks version consistency across
  `package.json`/`package-lock.json`/`src/version.ts`/tests, CHANGELOG + release-notes + README/docs
  version mentions, stale prior versions in `src/`/`test/`, relative markdown links, gate commands
  (typecheck/test/build/pack content), and optional real-AppImage `inspect` + `diff` smoke with
  SHA-256 and temp-cleanup assertions. Static checks are read-only; gate commands may refresh
  ignored `dist/` output (`--skip-commands` avoids running them); no network, git, tag, or push
  operations. Exits 0/1/2.
- **CodeQL code scanning** (`#70`): `.github/workflows/codeql.yml` runs CodeQL for
  JavaScript/TypeScript on pushes to `main`/`dev`, a weekly schedule, and `workflow_dispatch` (no
  `pull_request` trigger, avoiding Dependabot/fork SARIF upload noise). `github/codeql-action` init
  and analyze are pinned to `v4.39.7` commit `536ab0cf61cdc964bbc218ac93b5274e7c297b2c`; job
  permissions are least-privilege (`actions: read`, `contents: read`, `security-events: write`).
  Not a required check; alerts live under Security → Code scanning. Its first dev analysis caught
  **2 high `js/incomplete-sanitization` alerts** in #69's release-check code; fixed in #81/#82 via
  the complete `escapeRegex` helper, after which the release PR `CodeQL` check-run passed.

### Verification

- 106 automated tests at release (101 + 5 release-check suites). `npm run verify:release --
  --appimage <0.0.213>` → exit 0, **29/29 checks** (18 static, 3 commands, 4 pack, 4 AppImage);
  pack `freebuff-bridge-0.4.0.tgz` 59 files (100,177 B packed, 428,529 B unpacked, includes
  `dist/release-check.*`); real 0.0.213 AppImage inspect + diff-vs-self clean, SHA-256 unchanged,
  no temp leftovers.
- CodeRabbit review of release PR #80 led to verified fixes in #85: gating examples use
  `node dist/cli.js` + `mkdir -p out` + a fallback exit arm, the expected-tag example uses an
  expected field, the link parser handles angle-bracket/balanced-parenthesis destinations, and
  `test/cli.test.ts` pins are checked independently for `--version` and doctor report (new static
  check). Re-run gate: **29/29**.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #74/#75/#76/#77/#82 and `dev`
  pushes `50b4147` (run `52820339531`), `88cd89b` (`52824857552`), `ddb228c` (`52826110497`),
  `40ef30c` (`52827214130`), `9da56cb` (`52829712074`), `fe5f0ce` (`52832082976`).
- **CodeQL story:** initial dev pushes `40ef30c`/`9da56cb` uploaded analyses with **2 results**;
  PR #80's `CodeQL` check-run failed with "2 new alerts including 2 high severity security
  vulnerabilities" (`js/incomplete-sanitization` at `src/release-check.ts:197` and
  `test/release-check.test.ts:47`; alerts were open on `refs/heads/dev`). Fix #81/#82 (`escapeRegex`)
  landed; dev push `fe5f0ce` CodeQL run `52832082955` (analysis `2517482372`) has **0 results**,
  both alerts are `fixed`, and PR #80's `CodeQL` check-run is now success. CodeQL runs:
  `52827214280` (40ef30c), `52829712143` (9da56cb), `52832082955` (fe5f0ce).
- Pi independently verified #74 (101/101, flag/exit matrix) and #76 (106/106, `verify:release`
  28/28, negative fixtures). Pi's final combined session failed with an upstream auth 401, so the
  combined release gate + CodeQL check are lead-run and recorded in
  `docs/verification/v0.4.0-release-tooling.md`. Capy paired-device review remained inactive; lead
  adversarial review is recorded in #72 (no Capy verdict claimed).

## [0.3.1] — 2026-12-30

Patch release refreshing dependencies from Dependabot's first batch and fixing Dependabot to target
`dev`. No CLI or runtime behavior changes are intended.

### Changed

- **Dependencies:** `node-pty 1.2.0-beta.15 → 1.2.0-beta.19` (runtime PTY fixes);
  `typescript 5.9.3 → 7.1.2` and `@types/node 24.19.5 → 26.6.12` (dev-only; strict typecheck, build,
  and 100 tests pass on Node 22/24/26); GitHub Actions SHA pins refreshed to `actions/checkout`
  `v7.0.1` (`3d3c42e5aac5ba805825da76410c181273ba90b1`) and `actions/setup-node` `v7.2.0`
  (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`), both verified against upstream tags.
- **Dependabot:** `.github/dependabot.yml` now sets `target-branch: dev` for both `github-actions`
  and `npm`, and restricts the `github-actions` group to minor/patch updates so action majors open
  individually. The first four Dependabot PRs (#59–#62) had targeted `main`; they were retargeted to
  `dev` manually. Dependabot reads config from the default branch, so `target-branch: dev` applies to
  new PRs once this release lands on `main`.

### Verification

- Hosted required checks `Node 22`/`Node 24`/`Node 26` and the Dependabot config check passed on
  PRs #59–#64 before merge to `dev`; the `dev` push after #61 and the release prep/release PR runs
  are green.
- Local gate on `dev` `1564139` (Node v26.12.0 / npm 12.2.1): `npm ci` → 25 packages;
  `npm audit --omit=dev` → 0 vulnerabilities; typecheck clean; **100/100 tests** (`duration_ms
  30270.72`); build clean; pack 56 files (89,108 B packed, 382,237 B unpacked, no `src/`/`test/`);
  real 0.0.213 AppImage inspect exit 0 in 5.36 s and diff vs itself exit 0 in 6.26 s (`ok: true`,
  no warnings, no temp leftovers); original SHA-256 `2cc970a4…455884` unchanged.

## [0.3.0] — 2026-12-30

Third preview: offline change tracking between Desktop AppImages (`appimage diff`), a
supply-chain-hardened hosted CI with Node 26, and test timeouts that survive CPU load. Freebuff
guardrails are unchanged.

### Added

- **Offline AppImage diff** (`#43`): `freebuff-bridge appimage diff <before> <after> [--json]`
  compares two AppImages or extracted AppDirs offline with the `inspect` safety model. Reports sorted
  `{ path, before, after, expected }` changes (kind, identity, desktop, appimage metadata for
  same-kind file inputs, hashes/sizes, all 9 markers, top-level build-info keys,
  `resources[<path>]` compact signatures, warnings). Build-noise fields carry `expected: true`;
  mixed `appdir`/`appimage` inputs emit one note and suppress `appimage.*`; untrusted values and
  paths are sanitized/capped in JSON and text. Exit 0 = both inspections ok (same or changed),
  1 = invalid input/extraction failure or either side `ok: false` (report still printed with
  `result: FAILED`), 2 = usage error. See `docs/appimage.md`.
- **AppImage change-tracking guidance** (`#47`, aligned in `#52`):
  `docs/research/appimage-change-tracking.md` explains expected build churn vs meaningful signal,
  marker asymmetry (`true → false` strong, `false → true` weak, renames read as removals),
  AppImage/AppDir/mixed comparisons, and source-path redaction.
- **Independent verification** (`#45`): `docs/verification/v0.3.0-appimage-diff.md` records Pi's
  clean-room verification of `appimage diff` at PR #51 head `334560b`.

### Changed

- **CI supply-chain hardening** (`#44`): `actions/checkout` and `actions/setup-node` are pinned to
  full commit SHAs (`v4.4.0`); `.github/dependabot.yml` opens weekly grouped updates for
  `github-actions` and `npm` (minor/patch grouped, majors separate); Node 26 joins the test matrix
  and required status checks are `Node 22`, `Node 24`, and `Node 26` on `main` (strict) and `dev`
  (non-strict). CodeQL was evaluated and deferred with rationale in `docs/ci.md` (SARIF upload needs
  `security-events: write` and can fail on Dependabot/fork PRs; revisit with default setup or a
  push-only workflow).
- **Test reliability** (`#49`): test-only harness timeouts were raised (boot 10 s, turn 15 s,
  waitFor 5-10 s, ACP probe/exit 10 s, CLI exec 60 s, AppImage cleanup bound 5 s). Five consecutive
  failing full runs under host load average ~8-10 (91-95/96 false boot timeouts) became three
  consecutive 96/96 runs, and 100/100 with the new diff tests. Production defaults unchanged.

### Verification

- 100 automated tests at release (up from 96; 14 AppImage tests including 4 diff suites),
  typecheck clean, build clean, package contents checked.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green: PR #51 (`545e1bb`, run `52802647681`,
  also Dependabot config check), PR #55 (`4dffbf1`, run `52801634236`), and post-merge `dev` pushes
  `44b82e1` (`52802451724`) and `c7e94a1` (`52804216146`).
- Real `Freebuff-0.0.213-linux-x86_64.AppImage` (SHA-256 `2cc970a4…455884`): `inspect` exit 0 in
  5.16 s; `diff` vs itself exit 0 in 5.02 s (`ok: true`, `changed: false`, no warnings, no temp
  leftovers). Lead smoke: real AppImage vs its extracted AppDir diff reports only
  `kind: appimage → appdir` plus the mixed-kind note.
- Adversarial review: Codex wrote the change-tracking semantics and schema-alignment docs; Pi
  independently verified the diff; lead review probed untrusted fields, failure modes, bounds, and
  CI pins. Capy's paired-device delegation timed out twice with empty transcripts (#46), so no
  independent Capy verdict is claimed for v0.3.0; lead review is recorded in #46.

## [0.2.1] — 2026-12-30

Patch release with no CLI or runtime behavior changes. Hosted CI is live and enforced now that the
repository is public.

### Changed

- **Required hosted CI:** `main` and `dev` branch protection now requires the `Node 22` and
  `Node 24` checks from `.github/workflows/ci.yml`. `main` also requires being up to date with
  `main` (`strict: true`); `dev` does not (`strict: false`).
- **CI triggers:** workflow runs on pull requests, pushes to `main` and `dev`, and manual
  `workflow_dispatch`; the package-content check also requires `dist/appimage.js`.
- **Docs:** `docs/ci.md`, `README.md`, and `TEAM.md` describe live/green hosted Actions and the
  required checks; stale billing-blocked guidance was removed from current docs. The v0.2.0 release
  and verification notes keep their release-window text with post-release update addenda.

### Verification

- Hosted: PR #39 (`0a40007`, run `52774370301`) passed required `Node 22` + `Node 24` checks; the
  post-merge `dev` push (`d4ae840`, run `52774631704`) passed both jobs; earlier PR #37 (`384fc5f`,
  run `52752601754`) and `main` (`73f2aa1`, run `52752922684`) runs were green too.
- Local: 24 packages, 0 vulnerabilities; typecheck clean; **96/96 tests**; build clean; `--version`
  0.2.1; pack 56 files (81,989 B packed, 352,026 B unpacked); real 0.0.213 AppImage inspect exit 0
  in 6.48 s, `ok: true`, no warnings, no temp leftovers, original SHA-256 unchanged.

## [0.2.0] — 2026-12-30

Second preview. Focused on understanding Freebuff Desktop 0.0.213 and inspecting its AppImage
offline; no Desktop backend, no launch-token access, and no Desktop `/api/*` calls.

### Added

- **Offline AppImage inspector** (`#29`): `freebuff-bridge appimage inspect <AppImage|AppDir> [--json] [--keep-extracted] [--app-dir <dir>]` reports
  version/identity, SHA-256 hashes, runtime version, bundled resources, and static API-guard/MCP/ACP
  markers without running the Electron app or orchestrator; reads `package.json` from `app.asar`
  with a bounded, traversal-safe header parser; extracts file inputs in a private temp dir via the
  AppImage runtime and cleans up on success/failure/timeout. See `docs/appimage.md`.
- **Independent verification and safe runbook** (`#27`): Pi verified the inspector in a clean room
  (96/96 tests, real 0.0.213 AppImage, AppDir mode, malformed input, cleanup) in
  `docs/verification/v0.2.0-appimage.md`, with `docs/runbooks/appimage-inspect.md`.
- **Freebuff Desktop 0.0.213 research** (`#26`): `docs/research/appimage-0.0.213.md` teardown of the
  Electron main → Bun orchestrator architecture, stdin-only launch secrets, the all-`/api/*`
  launch-token guard, the three inward-facing MCP surfaces, and client-only ACP.
- **Branch workflow and public repo** (`#25`, `#31`): public repository; protected `main`
  (production releases only) and `dev` (integration) branches; feature/docs PRs target `dev`; release
  PRs merge `dev → main` after verification.

### Security

- **Threat-model addendum and adversarial review** (`#28`): T1–T9 threat analysis in
  `docs/security/threat-model-addendum-appimage.md` plus Capy's independent review of the inspector
  and verification PR. Findings F1–F5 were fixed before merge in `e26cfd7`/`bcaa8bb` and re-verified
  at merged `dev` `0e644b0`; V1–V4 were fixed in #34.
- **Inspector hardening**: extraction helpers run with a minimal environment (never the caller's
  secrets), in their own process group with SIGTERM → SIGKILL and grandchild reaping; extracted
  trees are capped at 100,000 entries / 4 GiB; AppDir reads use realpath containment and pre-hash
  size caps; untrusted fields and text output strip ANSI/control/bidi characters.

### Verification

- 96 automated tests at release (10 AppImage tests including hostile regressions), typecheck clean,
  build clean, package contents checked.
- Real `Freebuff-0.0.213-linux-x86_64.AppImage` (SHA-256 `2cc970a4…455884`) inspected with exit 0,
  `ok: true`, no warnings, no leftover temp dirs, original untouched.
- Hosted GitHub Actions still fails before starting due to the account billing/spending limit; the
  local gate in `docs/ci.md` is the release gate. No live signed-in Freebuff or Desktop run is
  recorded.

## [0.1.0] — 2026-12-28

First private preview. Drives the official Freebuff CLI (`freebuff@0.2.39`, which has no `--acp` or
headless mode) through a PTY and exposes it to MCP and ACP hosts without reading credentials,
calling Freebuff's backend, or bypassing login/ads/quota/approvals.

### Added

- **Shared core** (`#14`): PTY-backed `FreebuffSession` with visible-pane VT readiness, safe prompt
  normalization and bracketed-paste submission, disk-first completion from `chat-messages.json`,
  confirmation handling, cancel/timeout, crash classification, graceful `/exit` → SIGTERM → SIGKILL
  shutdown, secret redaction for diagnostics, read-only chat-store reader, binary locator, optional
  workspace allowlist, bounded turn/event retention, and a hard `maxSessions` cap.
- **MCP server** (`#17`): `freebuff-bridge mcp` over stdio with `freebuff_status`, `freebuff_run`,
  `freebuff_start`, `freebuff_turn`, `freebuff_cancel`, `freebuff_sessions`; progress notifications,
  MCP cancellation, ephemeral vs reused sessions, explicit `confirmAdmission`, structured errors.
- **ACP agent** (`#19`): `freebuff-bridge acp` over stdio (ACP v1) with `initialize`,
  `session/new`, `session/prompt`, `session/cancel`, `session/close`; streamed
  `agent_message_chunk` updates; admission/retry surfaced as `session/request_permission`;
  v2-preview probes receive `protocolVersion: 1` for host fallback; JSON-RPC errors carry classified
  `data.code`.
- **CLI and doctor** (`#20`): strict commands and exit codes, `doctor [--json] [--probe]` checking
  Node, `node-pty`, CLI resolution, optional bounded version probe, config-dir presence, workspace,
  and bridge version without printing secrets.
- **Tests**: deterministic fake Freebuff PTY fixture; PTY/session, bridge, doctor/CLI, official MCP
  client e2e, and official ACP client e2e suites. 86 tests at release.
- **Research** (`#11`, `#12`, `#13`, `#16`): upstream protocol/ACP history/trust boundary, host
  integration map and examples, landscape survey across GitHub/GitLab/npm/web, and a maintainer live
  smoke runbook.
- **Security** (`#18`): threat model, trust boundaries, abuse-case refusals, and adversarial review
  register with fixes.
- **CI** (`#21`): GitHub Actions workflow for Node 22/24 running install, typecheck, tests, build,
  pack dry-run, and package-content checks; local equivalent verified.
- **Independent verification** (`#22`): clean-room verification report for the release candidate.

### Changed

- `--trust-agents` is never passed unless `FREEBUFF_BRIDGE_TRUST_AGENTS=1` or the caller opts in.
- Model/reasoning pickers are intentionally not automated; Freebuff uses the user's saved model.

### Fixed

- Adversarial review findings: modal-only confirmation detection with prompt-echo stripping and
  pre-Enter re-check; confirmation waits bounded by the turn deadline; pre-aborted signals never
  submit prompts; screen error gates disabled once assistant text streams; bounded turns/events;
  shared boot promise; atomic hard concurrent-session cap (pending-slot reservation); redacted
  MCP/ACP error text.

### Security

- No credential reads, no backend impersonation, no device-signing reuse, no binary patching.
- Local stdio only; no telemetry; diagnostics on stderr only, redacted.

### Known limits

- Tested against a deterministic fake CLI and SDK clients; a live signed-in Freebuff turn is not yet
  recorded on this machine — see `docs/runbooks/live-smoke.md`.
- Hosted GitHub Actions runs were blocked at release time by the repository owner's account billing
  limit; the same steps pass locally and the workflow is committed for when billing is restored.
- ACP v1 only (no native `freebuff --acp` upstream yet); no model picker, tool-call cards, host MCP
  forwarding, image/audio prompts, Desktop backend, or session history replay.
- Not affiliated with or endorsed by CodebuffAI. Freebuff is a trademark of its owners.
