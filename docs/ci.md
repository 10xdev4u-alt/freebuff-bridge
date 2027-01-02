# Continuous integration

Workflow: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) · Code scanning:
[`.github/workflows/codeql.yml`](../.github/workflows/codeql.yml) (push-only, weekly, manual) ·
Step-by-step release procedure: [runbooks/release.md](runbooks/release.md)

## Triggers

- Every pull request (including stacked PRs whose base is a feature branch).
- Pushes to `main` and `dev` (post-merge verification on release and integration branches).
- Manual `workflow_dispatch` runs from the Actions tab.

Concurrency cancels superseded runs on the same ref. Permissions are read-only (`contents: read`).

## Jobs

`test` runs a matrix on **Node 22**, **Node 24**, and **Node 26** (ubuntu-latest, 15-minute
timeout). The job names `Node 22`, `Node 24`, and `Node 26` are the required status check contexts.

1. `npm ci --ignore-scripts --no-audit --no-fund` — lockfile install. `node-pty` ships Linux x64
   prebuilds and `tsx`/`esbuild` work without lifecycle scripts, so npm 12's script gating is
   avoided deterministically.
2. `npm run typecheck` — `tsc --noEmit`.
3. `npm test` — builds `dist/` then runs all `test/*.test.ts` suites, including the PTY fake-CLI
   tests, MCP e2e with the official client, and ACP e2e with the official client. No live Freebuff
   calls, no credentials, no network access required beyond installed packages.
4. `npm run build` — explicit clean build check.
5. `npm pack --dry-run` — packaging sanity.
6. Package-content check — `npm pack --dry-run --json` must include `dist/{cli,acp-server,mcp-server,doctor,appimage}.js`,
   `README.md`, and `LICENSE`, and must exclude `src/`, `test/`, and `node_modules/`.

No repository secrets are used. `npm audit` is not in CI because it depends on the registry's live
advisory database; run it manually when changing dependencies.

## Supply-chain hardening (2026-12-30)

- **Actions are pinned to full commit SHAs** with version comments: `actions/checkout@v7.0.1`
  (`3d3c42e5aac5ba805825da76410c181273ba90b1`) and `actions/setup-node@v7.2.0`
  (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`). Mutable tags are not used; Dependabot updates the
  pins by PR.
- **Dependabot** (`.github/dependabot.yml`) opens weekly version-update PRs **targeting `dev`** for
  the `github-actions` and `npm` ecosystems (open PR limit 5; minor/patch grouped, majors separate
  for both). Dependabot PRs go through the same required checks and review. (Dependabot reads its
  config from the default branch, so `target-branch: dev` applies to new PRs after a release lands
  the config on `main`; the first four PRs were retargeted manually.)
- **Node 26** is part of the matrix (matches the local Node 26.12.0) and is a required check on
  `main` and `dev`.
- **CodeQL / code scanning — push-only workflow.** `.github/workflows/codeql.yml` analyzes
  JavaScript/TypeScript on pushes to `main` and `dev`, a weekly schedule, and `workflow_dispatch`
  (no `pull_request` trigger, so Dependabot/fork PRs never hit SARIF upload permission issues).
  `github/codeql-action/init` and `analyze` are pinned to `v4.39.7` commit
  `536ab0cf61cdc964bbc218ac93b5274e7c297b2c`; job permissions are least-privilege (`actions: read`,
  `contents: read`, `security-events: write`); `actions/checkout` reuses the `v7.0.1` pin above.
  Code scanning is not a required check; alerts appear under Security → Code scanning.
  `tsc --noEmit` (strict) plus the test suite remain the required static gate.

## Branch protection and the release gate

Classic branch protection is enabled on **`main`** and **`dev`** (updated 2026-12-30):

- Pull request required before merging; required approving-review count is `0` because the same
  maintainer account authors and merges (a review comment with findings/approval is still required
  by workflow).
- **Required status checks:** `Node 22`, `Node 24`, and `Node 26` from the GitHub Actions app
  (`15368`).
  - **`main`**: `strict: true` — the release branch must be up to date with `main` before merging.
  - **`dev`**: `strict: false` — all checks must pass on the PR head; parallel PRs do not need to
    rebase onto each other first.
- Force pushes disabled; branch deletions disabled; linear history not required (merge commits are
  preserved). Administrators may bypass only to sync `dev → main` after a release or for an
  emergency.
- Workflow permissions stay read-only (`contents: read`); no repository secrets are used.

Flow:

```text
feature/docs branch ──PR + required checks + review──▶ dev ──(push CI green)──▶ release PR dev → main ──▶ tag vX.Y.Z + Release
```

After a release, `dev` is fast-forwarded to `main` while both point at the same verified commit.

## Hosted Actions status

Hosted Actions is **live and green** on the public repository (2026-12-30):

- Public repositories use free standard GitHub-hosted runners. Earlier runs failed before starting
  with `The job was not started because recent account payments have failed or your spending limit needs to be increased`
  while the repo was private; that billing/spending-limit blocker cleared once the repository was
  made public.
- Evidence for the required-check gate: PR #37 (`dev` `384fc5f`, run `52752601754`) and `main` `73f2aa1`
  (run `52752922684`) both passed `Node 22` and `Node 24` with every workflow step green. The first
  green run `52564812378` on `docs/25-branch-model` (`cd86a67`, 2026-12-29T16:33Z) is historical
  evidence that public-repo Actions worked, not a required-check run on `dev` or `main`.
- Required checks `Node 22`, `Node 24`, and `Node 26` are enforced on `main` and `dev` since
  2026-12-30.
- Historical note: v0.2.0 was verified while hosted runs were still blocked and used the local gate
  below; that limitation is recorded in the v0.2.0 release notes.

## Release verification script

`npm run verify:release -- [--skip-commands] [--appimage <path>] [--root <dir>] [--json]` (via
`scripts/verify-release.ts`, `src/release-check.ts`) is a read-only pre-release gate that catches
version/doc drift and package problems before a release PR:

1. **Version consistency** — `package.json` === `package-lock.json` root + `packages[""]` ===
   `src/version.ts` `VERSION`; semver shape; `CHANGELOG.md` has `## [<version>] — YYYY-MM-DD` and
   `[Unreleased]`; `docs/release-notes-v<version>.md` exists and mentions the version;
   `README.md` status/main lines and `docs/cli.md` doctor/JSON/packaging examples use the current
   version; CLI/MCP tests pin the current version (independent `--version` and doctor-report
   assertions in `test/cli.test.ts`); no prior release version (from `docs/release-notes-v*.md`)
   appears in `src/` or `test/`.
2. **Published JSON Schema contracts** — `docs.schemas` requires
   `docs/verify-release.schema.json`, `docs/doctor.schema.json`, `docs/appimage-inspect.schema.json`
   and `docs/appimage-diff.schema.json` to exist, parse as JSON, and be draft 2020-12 object
   schemas with matching repo `$id`, non-empty `title`/`description`, `additionalProperties: false`,
   non-empty `properties`, non-empty `required` entries declared in `properties`, and a required
   `schemaVersion` property with `type: "number"` and `const: 1`; failures name the file and reason.
3. **Verification record** — `docs.verification` requires exactly one file matching
   `docs/verification/v<version>-*.md`; it must be non-empty, start with a `#` Markdown heading
   containing the complete `v<version>` token (longer versions and prerelease suffixes do not
   match), and have a Markdown link destination in `README.md` resolving to that file (plain text
   paths and external URLs do not count); missing/empty/wrong-heading/multiple/unlinked records
   fail with file + reason; pass detail names the record and README link).
4. **Documented gate counts** — `docs.gate_counts` checks that `docs/ci.md` matches the actual
   static check count (`Static checks now total **N**`) and full gate count (`full gate is **M**
   checks.`, static + 3 commands + 4 pack + 4 AppImage); missing sentences or stale numbers fail
   with documented vs actual counts.
5. **Relative markdown links** — checks `README.md`, `CHANGELOG.md`, `TEAM.md`, `AGENTS.md`,
   `SECURITY.md`, `docs/**/*.md`, and `examples/**/*.md`; ignores `http(s)`/`mailto`/anchors and
   fails on missing local targets; inline destinations support `<angle brackets with spaces>` and
   balanced parentheses, plus reference definitions.
6. **Gate commands** (skipped with `--skip-commands`) — `npm run typecheck`, `npm test`,
   `npm run build`, then `npm pack --dry-run --json` content checks (required `dist/{cli,acp-server,mcp-server,doctor,appimage}.js`,
   `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`, `package.json`; no `src/`/`test/`/`node_modules`;
   pack version matches).
7. **Optional real artifact** (`--appimage <path>`) — runs built-CLI `appimage inspect --json` and
   `appimage diff <path> <path> --json`; asserts exit 0, `ok: true`, no warnings, `changed: false`,
   unchanged SHA-256, and no leftover `freebuff-bridge-appimage-*` temp dirs.
8. **Workflow hygiene** — scans `.github/workflows/*.(yml|yaml)`:
   - `ci.action_pins` — every external `uses:` action must be pinned to a full 40-hex lowercase
     commit SHA with a version comment (`# vX.Y.Z`; local `./` actions allowed; `docker://`
     actions must be digest-pinned); `ci.workflow_triggers` rejects `pull_request_target` in
     top-level `on` triggers. Current workflows have 5 pinned action uses across `ci.yml` and
     `codeql.yml`.
   - `ci.workflow_permissions` — every workflow must declare explicit top-level `permissions:`;
     top-level scopes must be read-only (`read`/`none`, `read-all`, or `{}`), `write-all` is
     forbidden anywhere, and job-level writes are allowed only as narrow mappings (e.g. CodeQL
     `security-events: write`). Malformed scopes/access values, invalid shapes, duplicate or empty
     top-level blocks fail; comments and block-scalar script bodies are ignored.
   - `ci.dependabot` — `.github/dependabot.yml` (or `.yaml`) must declare `version: 2` and
     `updates:` block entries for both `npm` and `github-actions`, each with
     `target-branch: dev`; missing/wrong version, missing ecosystems, missing/non-`dev` target
     branches and malformed entries fail; comments and quoted scalars are handled.

All three workflow checks and `ci.dependabot` also fail closed on YAML constructs the heuristic
scanner does not model: document separators (`---`/`...`), anchors (`&name`), aliases (`*name`),
merge keys (`<<:`), explicit tags (`!tag`/`!!str`/`!<...>`) and top-level directives
(`%YAML`/`%TAG`), detected outside comments, block-scalar bodies and quoted strings/globs. This
closes the gap where merge keys/anchors could hide `write-all` permissions or extra documents. Deterministic fuzz tests (`test/audit-fuzz.test.ts`) exercise mutated/hostile workflows
and Dependabot configs, asserting no throws, deterministic results and fail-closed injections;
`test/audit-conformance.test.ts` is a table-driven corpus of accepted/rejected YAML cases for the
permission, unsupported-construct, pin/trigger and Dependabot rules.

Static checks now total **25**; with default gate commands, pack checks and AppImage checks the
full gate is **36** checks.

Output is `[PASS]`/`[FAIL]` per check plus a summary; exits 0 (all pass), 1 (failures), 2 (usage).
With `--json`, stdout is a single deterministic JSON document instead of the human lines:
`{ "schemaVersion": 1, "ok": true, "version": "…", "summary": { "total": N, "passed": N, "failed": 0 }, "checks": [ { "name": "…", "ok": true, "detail": "…" } ] }` (no timestamps; check order fixed). The report contract is published as [verify-release.schema.json](verify-release.schema.json) (JSON Schema draft 2020-12, `additionalProperties: false`); `test/release-check.test.ts` validates emitted pass/fail/`version: null` reports against it. Gate-command stdio and progress lines go to stderr so stdout remains parseable; exit codes and the default human output are unchanged. Use `npm run --silent` when piping the report to `jq`/parsers on npm versions that print a run-script banner to stdout (e.g. npm 10.9.x).

JSON report contracts are published as JSON Schema draft 2020-12 documents with
`additionalProperties: false`: [verify-release.schema.json](verify-release.schema.json) for
`verify:release --json`, [doctor.schema.json](doctor.schema.json) for `doctor --json`,
[appimage-inspect.schema.json](appimage-inspect.schema.json) for `appimage inspect --json`, and
[appimage-diff.schema.json](appimage-diff.schema.json) for `appimage diff --json`. All four
reports emit `schemaVersion: 1` (`const 1` in each schema). Dependency-free
tests validate emitted pass/fail/warn/skip/probe, inspect, and diff reports (including saved-report
round-trips) and reject malformed negative samples (`test/release-check.test.ts`,
`test/doctor.test.ts`, `test/cli.test.ts`, `test/appimage.test.ts`). The `docs.schemas` static check
in `verify:release` enforces the files' presence and strict draft 2020-12 metadata on every release
gate.

```sh
npm run --silent verify:release -- --json --skip-commands | jq '.ok, .summary'
```

The script itself never edits tracked/source files, commits, tags, pushes, or calls the network;
the default gate commands may refresh ignored build output (`dist/`, pack cache) via
`npm run build` / `npm pack` (`--skip-commands` avoids running them). Run it before every
release PR, e.g.:

```sh
npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage
```

## Local equivalent

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

### v0.2.0 release gate (2026-12-30, local; historical)

Run on the release candidate (Node v26.12.0, npm 12.2.1, Linux) while hosted runs were still
blocked:

- `npm ci --ignore-scripts --no-audit --no-fund` → 24 packages; `npm audit --omit=dev` → 0
  vulnerabilities.
- `npm run typecheck` → clean.
- `npm test` → **96 pass, 0 fail** (`duration_ms 24261.93`), including 10 AppImage tests.
- `npm run build` → clean; `node dist/cli.js --version` → `0.2.0`.
- `npm pack --dry-run --json` → `freebuff-bridge-0.2.0.tgz`, 56 files, 82,018 bytes packed:
  `dist/` + `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`, `package.json`; no
  `src/`, `test/`, or `node_modules/`.
- `node dist/cli.js appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json` →
  exit 0 in 4.31 s, `ok: true`, no warnings, no leftover temp dirs, original SHA-256 unchanged,
  runtime `Version: effcebc`, all markers `true` except `nativeAcpMarkers: false`.
- The local gate above stays the reproducible offline check; merge gating for current changes is
  the hosted required checks (`Node 22`, `Node 24`) on the public repo.

### v0.2.1 release gate (2026-12-30, hosted + local)

- Hosted required checks: PR #39 (`0a40007`, run `52774370301`) passed `Node 22` and `Node 24`;
  post-merge `dev` push (`d4ae840`, run `52774631704`) passed both jobs, proving the new `dev` push
  trigger. First green run `52564812378` (`docs/25-branch-model`) is historical evidence only;
  PR #37 (`384fc5f`, run `52752601754`) and `main` (`73f2aa1`, run `52752922684`) evidence the
  public-repo gate before checks were made required.
- Local: 24 packages, 0 vulnerabilities; typecheck clean; **96/96 tests**; build clean; `--version`
  0.2.1; pack 56 files (81,989 B packed, 352,026 B unpacked, includes `dist/appimage.js`); real
  0.0.213 AppImage inspect exit 0 in 6.48 s, `ok: true`, no warnings, no temp leftovers, original
  SHA-256 unchanged.

### v0.3.0 release gate (2026-12-30, hosted + local)

- Hosted required checks (**Node 22**, **Node 24**, **Node 26**): PR #51 (`545e1bb`, run
  `52802647681`) all three + Dependabot config check success; PR #55 (`4dffbf1`, run
  `52801634236`) all three success; post-merge `dev` pushes `44b82e1` (`52802451724`) and `c7e94a1`
  (`52804216146`) green on all three. PR #51 merged `dev` (#55) into its branch so its PR run used
  the 3-node SHA-pinned workflow.
- Local: 24 packages, 0 vulnerabilities; typecheck clean; **100/100 tests** (`duration_ms 28102.09`);
  build clean; `--version`/doctor 0.3.0; pack 56 files (87,976 B packed, 379,588 B unpacked, includes
  `dist/appimage.js`); real 0.0.213 AppImage inspect exit 0 in 5.16 s; `appimage diff` vs itself
  exit 0 in 5.02 s (`ok: true`, `changed: false`, no warnings); no temp leftovers; original SHA-256
  unchanged.
- Capy's paired-device review delegation timed out twice (empty transcripts); the lead adversarial
  review is recorded in issue #46 and in the v0.3.0 release notes. No independent Capy verdict is
  claimed for v0.3.0.

### v0.3.1 release gate (2026-12-30, hosted + local)

- Dependabot PRs retargeted to `dev`: PR #59 (`3562743`, run `52806735149`), PR #60 (`34a55c7`, run
  `52806788180`), PR #61 (`bb669e9`, run `52806799046`), PR #62 (`57946f9`, run `52806806240`), and
  config/docs PR #64 (`bea1450`, run `52808483391`) — all green on `Node 22`/`Node 24`/`Node 26`
  (plus Dependabot config check on #64).
- Post-merge `dev` pushes: `f43cbf0` (run `52808850867`) success; `1564139` (run `52809506189`)
  success; intermediate `1e76050` was cancelled by concurrency as designed.
- Local on `dev` `1564139`: 25 packages, 0 vulnerabilities; typecheck clean; **100/100 tests**
  (`duration_ms 30270.72`); build clean; pack 56 files (89,108 B packed, 382,237 B unpacked, includes
  `dist/appimage.js`); real 0.0.213 AppImage inspect exit 0 in 5.36 s and diff vs itself exit 0 in
  6.26 s (`ok:true`, no warnings, no temp leftovers); original SHA-256 unchanged.
- Release prep PR #66 and release PR #67 (this release) gate the change on the same required checks;
  `main` push CI must be green before tagging `v0.3.1`.

### v0.4.0 release gate (2026-12-31, `npm run verify:release`)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit
  0, **29 pass / 0 fail** (18 static, 3 commands, 4 pack, 4 AppImage); tests **106/106**; pack
  `freebuff-bridge-0.4.0.tgz` 59 files (100,177 B packed, 428,529 B unpacked, includes
  `dist/release-check.*`); real 0.0.213 inspect exit 0 (`ok:true`, no warnings), diff-vs-self exit 0
  (`changed:false`), original SHA-256 `2cc970a4…455884` unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #74/#75/#76/#77/#82 and `dev`
  pushes `50b4147` (`52820339531`), `88cd89b` (`52824857552`), `ddb228c` (`52826110497`), `40ef30c`
  (`52827214130`), `9da56cb` (`52829712074`), `fe5f0ce` (`52832082976`).
- **CodeQL:** dev push `40ef30c` run `52827214280` success; analysis `2517313335` had 2 results =
  2 open high `js/incomplete-sanitization` alerts on `refs/heads/dev`, which GitHub's PR #80
  `CodeQL` check-run surfaced ("2 new alerts including 2 high severity security vulnerabilities").
  Fixed in #81/#82 (`escapeRegex`, merged `fe5f0ce`); dev push CodeQL run `52832082955` success,
  analysis `2517482372` has **0 results**, both alerts `fixed`, and PR #80 `CodeQL` check-run is
  success. (Initial default-branch alerts query showed 0 because `dev` is not the default branch.)
- Release prep PR #79 and release PR #80 gate this version on the same required checks; `main`
  push CI (and CodeQL on `main` push) must be green before tagging `v0.4.0`.
- Pi independently verified #74/#76; Pi's final combined session failed upstream auth 401, so the
  combined gate/CodeQL evidence above is lead-run. Capy paired-device review inactive; lead review
  in #72. Full record: [verification/v0.4.0-release-tooling.md](verification/v0.4.0-release-tooling.md).

### v0.5.0 release gate (2026-12-31, saved-report baselines)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` on the
  final fix branch → exit 0, **29 pass / 0 fail** (18 static, 3 commands, 4 pack, 4 AppImage); tests
  **111/111**; 36 markdown files link-checked; pack `freebuff-bridge-0.5.0.tgz` 59 files (108,878 B
  packed, 471,012 B unpacked, includes `dist/release-check.*`); real 0.0.213 inspect exit 0 +
  diff-vs-self exit 0 (`changed:false`), SHA-256 `2cc970a4…455884` unchanged, no temp leftovers.
  Real baseline roundtrip after fixes: `inspect --json` → 2,525-byte report → `diff
  report.json Freebuff-0.0.213.AppImage --json` exit 0 in **4.42 s** (`ok:true`, `changed:false`);
  report-vs-itself SAME with no execution.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #91 (`828e3a7`), #93
  (`0b7112c`), #94 (`cd60f2b`), #95 (`20cb720`), #100 (`d7fad6f`), #102 and `dev` pushes `519d669`
  (CI `52840735794`, CodeQL `52840735817`), `6fcb4bc` (CI `52842695181`, CodeQL `52842695348`),
  `01e4524` (CI `52844604710`), `734cfee` (CI `52845345317`, CodeQL `52845345329`), `33a1df9` (CI
  `52846840460`, CodeQL `52846840424`), `999357d`; CodeQL analyses 0 results. Release prep PR #97
  and release PR #98 gate this version; `main` push CI + CodeQL must be green before tagging
  `v0.5.0`.
- Review/team availability recorded honestly: Pi provider auth failed twice (401) and Codex hit the
  daily cap `$0.50`; #88 docs are lead-authored. **Capy became active** via paired-device workspace
  `/tmp/fb-capy-v050` (#90) and reviewed v0.5.0 ("ship-ready with one Medium redaction gap" + Low
  findings); CodeRabbit also reviewed PR #98 (10 minor findings). All verified findings fixed in
  #101/PR #102 (sensitive-key `[redacted]`, error-warning-derived `ok:false`, bounded open/read,
  first-wins duplicate keys, `[depth-limit]` no traversal, desktop.exec 300 cap, `…[truncated]`
  roundtrip, raw size limits, runbook fixes). No Pi verdict claimed; full record:
  [verification/v0.5.0-baseline-diff.md](verification/v0.5.0-baseline-diff.md).

### v0.6.0 release gate (2026-12-31, CI pin audit + fuzz tests + threat model)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit
  0, **31 pass / 0 fail** (20 static incl. `ci.action_pins` 5 uses / 2 workflows +
  `ci.workflow_triggers`, 3 commands, 4 pack, 4 AppImage); tests **118/118** (release-check 6, fuzz 3,
  examples 3); fuzz test-body runtime **~0.09–0.15 s** depending on load (under #104's `<300 ms`
  budget; 140 mutated reports, 120 malformed strings, 24 varied schema-valid report pairs); 38
  markdown files link-checked; pack `freebuff-bridge-0.6.0.tgz` 62 files (123,281 B packed, 550,679 B unpacked);
  real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers; baseline
  report-vs-AppImage roundtrip `ok:true`/`changed:false`.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #108 (`10f7341`), #109
  (`f35016e`), #110 (`5e850b3`), #111 (`9f2f351`), release-prep PR #112 (`92de381`), PR #115
  (`083875d`), PR #116 (final head `6c587af` CI `52910797128`; first Node 24 run hit the flaky
  `bridge.test.ts:92` timing assertion and passed on rerun) and PR #117 (head CI `52913578383`;
  Node 24 rerun green; final head checks recorded on PR #113); `dev` pushes `55385ae` (CI
  `52886427618`, CodeQL `52886427590`), `44488ae` (CI `52887133121`, CodeQL `52887133138`),
  `ee4719d` (CI `52887872784`, CodeQL `52887872732`), `0bb6938` (CI `52888703569`, CodeQL
  `52888703563`), `a3961ec` (CI `52891739384`, CodeQL `52891739360`), `02dc7e3` (CI `52900315315`,
  CodeQL `52900315394`) and PR #116 merge commit `64c3eed` (CI `52910979625`, CodeQL `52910979699`)
  are green. Release PR #113 final head and post-merge `main` push CI/CodeQL evidence is recorded on
  PR #113 before tagging; CodeQL analyses 0 results.
- **CodeRabbit release-PR #113 review, three rounds:** round 1 (10 minor inline + 1 nitpick + #104
  runtime warning) fixed in #114/PR #115; round 2 (7 minor inline + 1 doc minor: env/with action
  context, per-entry comments, continued scalars, block-scalar content boundary, brace-in-plain-
  scalar, TOML malformed cases, pending-check wording, trigger-audit coverage) fixed in PR #116;
  round 3 (5 code + 2 docs minor: same-indent steps, next-line `on:` values, YAML scalar-boundary
  quotes/apostrophes, next-line flow collections, recorded merge-commit run IDs) fixed in PR #117;
  OpenGrep `.exec` reported false positive (`RegExp.exec`).
- **Capy active reviews** in `/tmp/fb-capy-v050`: v0.5.0 re-check at `8674564` approve (no
  remaining findings); threat-model extension PR #111 (`9f2f351`) **approve**, four doc nits
  applied; release-prep PR #112 (`85d71ee`) **approve** after two doc nits; PR #115 (`083875d`)
  **approve** after round-1 fixes; PR #116 round-2 review **approve**, no blocking findings; PR #117
  round-3 review timed out twice on the paired device — **no verdict claimed for round 3** (Capy did
  not independently review #103–#105 code).
- **Pi / Codex unavailable:** Pi auth failed twice (401), Codex daily cap; no Pi verdict claimed.
  Lead verification record:
  [verification/v0.6.0-ci-fuzz-threat-model.md](verification/v0.6.0-ci-fuzz-threat-model.md).

### v0.7.0 release gate (2026-12-31, Markdown diff summaries + cancel reliability)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit
  0, **31 pass / 0 fail** (20 static incl. `ci.action_pins` 5 uses / 2 workflows +
  `ci.workflow_triggers`, 3 commands, 4 pack, 4 AppImage); tests **121/121** (AppImage 22, bridge 12,
  release-check 6, fuzz 3, examples 3); 40 markdown files link-checked; pack
  `freebuff-bridge-0.7.0.tgz` 62 files (128,116 B packed, 567,073 B unpacked); real 0.0.213 inspect/diff-vs-self
  clean, SHA-256 unchanged, no temp leftovers; real `appimage diff <same> --markdown` prints SAME
  summary and `--json --markdown` exits 2; GitHub GFM render of hostile Markdown sample
  (prerelease identity, URLs/www, spaces, space-vs-literal `␣`, single/double backslash, email-like
  values, `<script>`/pipes/backticks) produced 0 anchors / 0 raw `<script>` with literal
  URLs/quotes/emails and distinct whitespace/marker/backslash cells (14 rows, 4 tables).
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PRs #120 (`47d53d4`), #121
  (`3d1a575`), release-prep PR #123 (`ae7d744`), PR #126 (`5c1af53`, CI `52934667880`), PR #128
  (`31ec3c3`, CI `52943844728`), follow-up PR #130 (`dac131a`, CI `52990183872`) and release PR
  `dev → main`; `dev` pushes `56f5d65` (CI `52921378892`, CodeQL `52921378880`), `45786ce` (CI
  `52924851404`, CodeQL `52924851433`), `dec837e` (CI `52927055414`, CodeQL `52927055433`),
  `f5fa722` (CI `52936116031`, CodeQL `52936116027`) and `eb573f7` (CI `52948999537`, CodeQL
  `52948999530`) are green; PR #130 merge-commit checks and `main` push CI + CodeQL evidence are
  recorded on the release PR before tagging; CodeQL analyses 0 results.
- **Cancellation flake:** pre-existing Node 24 race on PR #117 (`'exited' !== 'ready'`) fixed in
  #118/PR #120 by raising ready-path test grace to 1 s and adding deterministic grace-expiry test;
  bridge suite 12/12, 10/10 local stress runs.
- **Release PR #124 review:** round 1 CodeRabbit (3 minor) + reviewer inline comments (2) fixed in
  #125/PR #126; round 2 CodeRabbit (3 minor: visible whitespace, `WWW.` case, `@` mailto autolinks)
  fixed in #127/PR #128; round 3 CodeRabbit (1 minor: literal `␣` vs space collision) fixed in
  #129/PR #130 with injective space/marker/backslash encoding (AppImage suite 22; 121 tests); GitHub
  GFM render check passed (0 anchors/0 raw script).
- **Capy/Pi/Codex unavailable:** Capy doctor OK but review delegations for
  #117/#120/#121/#126/#128/#130 timed out (no verdict claimed); Pi auth 401 twice; Codex daily cap.
  Lead verification record:
  [verification/v0.7.0-markdown-diff-cancel.md](verification/v0.7.0-markdown-diff-cancel.md).

### v0.8.0 release gate (2026-12-31, Markdown inspect summaries)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit
  0, **31 pass / 0 fail** (20 static, 3 commands, 4 pack, 4 AppImage); tests **122/122** (AppImage 23,
  bridge 12, release-check 6, fuzz 3, examples 3); 40 markdown files link-checked; pack
  `freebuff-bridge-0.8.0.tgz` 62 files (130,384 B packed, 580,059 B unpacked); real 0.0.213 inspect/diff-vs-self
  clean, SHA-256 unchanged, no temp leftovers; real `appimage inspect <0.0.213> --markdown` prints
  safe Field/Markers/Resources tables with `&#64;<wbr>` identity/URL entities and `--json --markdown`
  exits 2.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #132 (`666439e`, CI
  `52998181554`); `dev` push `f61c0f4` (CI `52998552459`, CodeQL `52998552492`) green; release-prep
  PR #134 and release PR `dev → main` gate final head; `main` push CI + CodeQL evidence recorded on
  the release PR before tagging; CodeQL analyses 0 results.
- **Capy/Pi/Codex unavailable:** Capy doctor OK but PR #132 delegation timed out (no verdict
  claimed); Pi auth 401 twice; Codex daily cap. Lead verification record:
  [verification/v0.8.0-markdown-inspect.md](verification/v0.8.0-markdown-inspect.md).
- **Post-release Pi verification:** after Pi's Nous Portal provider was fixed (refreshed model
  `magpie/freeai/cheaperinference/beam-contributor`), a fresh Pi subagent clean-room verified
  v0.8.0 in a clean `/tmp` clone — **APPROVE**: tag/heads/release PASS, `npm ci`/typecheck,
  **122/122 tests**, **20/20 static gate** (42 markdown links), AppImage 23/23, manual
  `inspect --markdown`, `--json --markdown` exit 2, pack sizes match; cosmetic README dev-status
  wording fixed in #138/PR #139. Tag/release artifacts unchanged.

### v0.9.0 release gate (2027-01-01, least-privilege CI audit + Markdown fuzz)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit
  0, **33 pass / 0 fail** (22 static incl. `ci.action_pins` 5 uses / 2 workflows,
  `ci.workflow_triggers`, `ci.workflow_permissions` least-privilege permissions in 2 workflows,
  `ci.dependabot` version 2 + npm/github-actions target dev, 3 commands, 4 pack, 4 AppImage);
  tests **126/126** (AppImage 23, markdown-fuzz 2, release-check 8, bridge 12, report-fuzz 3,
  examples 3, plus remaining suites); 44 markdown files link-checked; pack
  `freebuff-bridge-0.9.0.tgz` 62 files (137,771 B packed, 622,927 B
  unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #142 (`de5a2b3`, CI
  `53025162510`), PR #143 (`49517bd`, CI `53028022832`) and PR #147 (`d5e1e88`, CI
  `53029608180`); `dev` pushes `0c9fca0` (CI `53025587718`, CodeQL `53025587846`; analysis
  `2523405551` 0 results), `446d877` (CI `53028654621`, CodeQL `53028654555`; analysis
  `2523497073` had 1 result = high `js/bad-tag-filter` alert #3) and `46b71b5` (CI `53029873246`,
  CodeQL `53029873407`; analysis `2523532607` 0 results, alert #3 fixed, 0 open alerts) green;
  release-prep PR and release PR `dev → main` gate final head; `main` push CI + CodeQL evidence
  recorded on the release PR before tagging.
- **Release PR #149 review fixes:** CodeRabbit requested changes with 12 minor/trivial findings; all
  fixed in #150/PR #151 (`7fe845c`, merged dev `7fd8346`; PR CI `53041567956`; dev push CI
  `53042556058` + CodeQL `53042556040`, analysis `2523922208` 0 results; Pi APPROVE). Automatic
  re-review was rate-limited (Run ID `fe825014-eb81-445e-bb31-09a204ab7284`); stale review dismissed
  with recorded justification after fixes were verified.
- **Release record:** annotated tag `v0.9.0` (`d96e049…`) → `8ce5222`; GitHub Release latest
  published 2026-12-31T21:54:17Z; `main` push CI `53044058948` + CodeQL `53044059037` green,
  analysis `2523966440` 0 results, 0 open alerts; `dev` synced to `main` (`8ce5222`); milestone #11
  closed; 0 open issues/PRs. Post-release Pi clean-room verification in a fresh `/tmp` clone —
  **APPROVE**: tag/heads/release PASS, `npm ci`/typecheck, 126/126 tests, 22/22 static (44
  markdown links), release-check+markdown-fuzz 10/10, pack 62 files 137,771 B / 622,927 B match,
  full `--appimage` 33/33, review fixes verified; tagged artifacts unchanged.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` independently reviewed PR #142 (APPROVE:
  124/124 tests, 22/22 static, adversarial probes found no fail-open bypass), PR #143 (APPROVE:
  126/126 tests, 22/22 static, 3 deterministic fuzz runs) and PR #147 (APPROVE: diff scope,
  126/126 tests, minimal `/i` fix). Capy delegation still timed out and Codex hit daily cap — no
  Capy/Codex verdict claimed. Verification record:
  [verification/v0.9.0-ci-audit-markdown-fuzz.md](verification/v0.9.0-ci-audit-markdown-fuzz.md).

### v0.10.0 release gate (2027-01-01, fail-closed YAML audit + audit fuzz)

- `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit
  0, **33 pass / 0 fail** (22 static incl. fail-closed YAML construct rejection in workflows +
  Dependabot, 3 commands, 4 pack, 4 AppImage); tests **129/129** (release-check 9, audit-fuzz 2,
  AppImage 23, markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites); 46
  markdown files link-checked; pack `freebuff-bridge-0.10.0.tgz` 62 files
  (143,004 B packed, 648,316 B unpacked); real 0.0.213 inspect/diff-vs-self clean,
  SHA-256 unchanged, no temp leftovers; audit-fuzz loops asserted <300 ms (~35 ms workflow /
  ~14 ms Dependabot local; Pi runs ~57 ms / ~22 ms).
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #158 final head `e820232` (CI
  `53047087983`; first head `394611d` CI `53046421893`) and PR #159 head `14bef1e` (CI
  `53048208663`); dev pushes `303c46c` (CI `53047276898`, CodeQL `53047276887`) and `bb4a74b`
  (CI `53048713123`, CodeQL `53048713178`; analysis `2524100573` 0 results, 0 open alerts) green;
  release-prep PR and release PR `dev → main` gate final head; `main` push CI + CodeQL evidence
  recorded on the release PR before tagging.
- **Release PR #162 review fixes:** CodeRabbit round 1 (4 findings: plain-scalar quote masking
  hiding later flow anchors/aliases, multi-line quoted scalar state, plain-scalar punctuation as
  false node boundary, `\|+2`/`>+2` block-scalar header orders) fixed in #163/PR #164 via
  structural YAML node scanning + regression tests; round 2 (7 findings: explicit-key `?` anchors,
  comment-like closing quote `# "` hiding anchored jobs, plain-scalar continuation lines, implicit
  flow-sequence mappings, unescaped table pipes) fixed in #165/PR #166. Pi APPROVE both; hosted
  checks/dev push recorded on release PR #162.
- **Release record:** annotated tag `v0.10.0` (`a354fae…`) → `62b8fbb`; GitHub Release latest
  published 2027-01-01T04:25:25Z; `main` push CI `53087949205` + CodeQL `53087949204` green,
  analysis `2525166520` 0 results, 0 open alerts; `dev` synced to `main` (`62b8fbb`); milestone #12
  closed; 0 open issues/PRs. Post-release Pi clean-room verification in a fresh `/tmp` clone —
  **APPROVE**: tag/heads/release PASS, `npm ci` (25 packages)/typecheck, 129/129 tests, 22/22
  static (46 markdown links), release-check+audit-fuzz 11/11, audit-fuzz deterministic
  (224/233 ms), pack 62 files 143,004 B / 648,316 B match, full `--appimage` 33/33, review fixes
  verified; tagged artifacts unchanged.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #158 (APPROVE: detection logic and
  fail-closed checks pass, 127/127 tests, 22/22 static, no fail-open; minor false positive on
  shell-quoted decoy `run: echo '<<: *decoy'` fixed in `e820232` with regression tests) and PR
  #159 (APPROVE: 129/129 tests, 22/22 static, 5 deterministic fuzz runs ~57 ms/~22 ms, docs
  consistent). Capy delegation still timed out and Codex hit daily cap — no Capy/Codex verdict
  claimed. Verification record:
  [verification/v0.10.0-yaml-audit-fuzz.md](verification/v0.10.0-yaml-audit-fuzz.md).

### v0.11.0 release gate (2027-01-01, machine-readable release gate + YAML audit conformance)

- `npm run verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`
  → exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`), **33 pass / 0 fail** (22 static, 3
  commands, 4 pack, 4 AppImage); tests **133/133** (release-check 10, audit-conformance 3,
  audit-fuzz 2, AppImage 23, markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining
  suites); 48 markdown files link-checked; pack `freebuff-bridge-0.11.0.tgz` 62 files
  (144,832 B packed, 656,244 B unpacked); real 0.0.213 inspect/diff-vs-self clean,
  SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #171 head `50d3f47` (CI
  `53095061737`) and PR #172 head `a3afff6` (CI `53096228414`); dev pushes `fbebf54` (CI
  `53095782928`, CodeQL `53095782823`; analysis `2525380444` 0 results, 0 open alerts) and
  `f5bd470` (CI `53098252345`, CodeQL `53098252405`; analysis `2525447492` 0 results) green; release-prep
  PR and release PR `dev → main` gate final head; `main` push CI + CodeQL evidence recorded on the
  release PR before tagging.
- **Release record:** annotated tag `v0.11.0` (`9ebe371…`) → `4a03482`; GitHub Release latest
  published 2027-01-01T07:05:19Z; `main` push CI `53104237290` + CodeQL `53104237428` green,
  analysis `2525613919` 0 results, 0 open alerts; `dev` synced to `main` (`4a03482`); milestone #13
  closed; 0 open issues/PRs. Release PR #175 review minor finding fixed in #176/PR #177 (`npm run
  --silent verify:release -- --json` pipeline guidance; pack remeasured 144,832 B / 656,244 B);
  stale rate-limited review dismissed with recorded justification. Post-release Pi clean-room
  verification in a fresh `/tmp` clone — **APPROVE**: tag/heads/release PASS, 133/133 tests, 22/22
  static (48 markdown links), JSON 22/22 schemaVersion 1 ok true version 0.11.0, full JSON
  `--appimage` 33/33, targeted 13/13, pack 62 files 144,832 B / 656,244 B match, no stale sizes;
  tagged artifacts unchanged.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #171 (APPROVE: typecheck, 130/130
  tests, release-check 10/10, JSON schema/order/determinism, version null on missing/invalid
  package.json, exit codes/usage unchanged, adversarial probes pass) and PR #172 (APPROVE:
  conformance corpus meaningful/non-vacuous, 13/13 targeted, 133/133 tests, docs accurate). Capy
  delegation still timed out and Codex hit daily cap — no Capy/Codex verdict claimed. Verification
  record: [verification/v0.11.0-release-json-conformance.md](verification/v0.11.0-release-json-conformance.md).

### v0.12.0 release gate (2027-01-01, explicit YAML tags/directives + JSON schema contract)

- `npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`
  → exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.12.0`), **33 pass / 0
  fail** (22 static, 3 commands, 4 pack, 4 AppImage); tests **134/134** (release-check 11,
  audit-conformance 3, audit-fuzz 2, AppImage 23, markdown-fuzz 2, bridge 12, report-fuzz 3,
  examples 3, plus remaining suites); 50 markdown files link-checked; pack
  `freebuff-bridge-0.12.0.tgz` 62 files (146,586 B packed, 664,992 B
  unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #182 head `746dbe2` (CI
  `53129067506`), dev push `6a65142` (CI `53150682003`, CodeQL `53150682064`; analysis
  `2526839582` 0 results), PR #183 head `5458836` (CI `53150807927`) and dev push `0a776c0` (CI
  `53152878113`, CodeQL `53152878171`; analysis `2526896143` 0 results, 0 open alerts);
  release-prep PR and release PR `dev → main` gate final head; `main` push CI + CodeQL evidence
  recorded on the release PR before tagging.
- **Release PR #186 review fixes:** CodeRabbit requested changes with 2 minor findings — implicit
  flow-sequence plain scalar `[foo:!bar]` misread as tag (fixed by requiring a valid YAML mapping
  separator before implicit pairs) and README claiming released before tag (fixed to release
  pending tag + GitHub Releases pointer, preserving verify patterns); both fixed in #187/PR #188
  with regression tests; Pi reviewed; DeepSeek (`freepi/deepseek-v4.1-flash`) independently
  reproduced PR #185 gates incl. full AppImage 33/33 with APPROVE; Codex beam attempt failed HTTP
  400 `request_rejected` (no verdict). Hosted checks/dev push recorded on release PR #186.
- **Release record:** annotated tag `v0.12.0` (`c887b108…`) → `4e16ca6`; GitHub Release latest
  published 2027-01-01T16:00:41Z; `main` push CI `53162249227` + CodeQL `53162249210` green,
  analysis `2527144677` 0 results, 0 open alerts; `dev` synced to `main` (`4e16ca6`; dev push CI
  `53162804772` + CodeQL `53162804778`, analysis `2527157921` 0 results); milestone #14 closed;
  0 open issues/PRs. Release PR #186 review fixes in #187/PR #188 (mapping separator + README
  pending-tag wording; pack remeasured 146,586 B / 664,992 B); stale rate-limited CodeRabbit
  review dismissed with recorded justification. Post-release Pi clean-room verification of tagged
  v0.12.0 in a fresh `/tmp` clone — **APPROVE**: tag/heads/release PASS, typecheck clean, 134/134 tests, 14/14 targeted,
  22/22 static (50 markdown links), JSON 22/22 schemaVersion 1 ok true version 0.12.0, full JSON
  `--appimage` 33/33 (SHA-256 unchanged, no temp leftovers), pack 62 files 146,586 B / 664,992 B
  at tag v0.12.0 matching docs, tagged artifacts unchanged.
- **Pi active reviews (beam):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` reviewed PR #182 (APPROVE: typecheck, 13/13
  targeted, 133/133 tests, 22/22 static, tag/directive detection at block+flow boundaries, decoys
  handled, T17 updated, no issues) and PR #183 (APPROVE: schema constraints match report,
  validator meaningful with negative samples, 14/14 targeted, 134/134 tests, docs/counts
  accurate). Capy delegation still timed out and Codex hit daily cap — no Capy/Codex verdict
  claimed. Verification record:
  [verification/v0.12.0-yaml-tags-json-schema.md](verification/v0.12.0-yaml-tags-json-schema.md).

### v0.13.0 release gate (2027-01-02, JSON Schema contracts for doctor and AppImage reports)

- `npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`
  → exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.13.0`), **33 pass / 0
  fail** (22 static, 3 commands, 4 pack, 4 AppImage); tests **136/136** (release-check 11,
  audit-conformance 3, audit-fuzz 2, AppImage 24, markdown-fuzz 2, bridge 12, report-fuzz 3,
  examples 3, plus remaining suites); 52 markdown files link-checked; pack
  `freebuff-bridge-0.13.0.tgz` 62 files (148,264 B packed, 671,939 B
  unpacked; PR #196 head `a724755` measured 148,028 B / 671,264 B before the #199 fix
  remeasurement); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #193 head `9783499` (CI
  `53248675545`), dev push `3d9c8ca` (CI `53249213093`, CodeQL `53249212964`; analysis
  `2529436088` 0 results), PR #194 head `5ad2f94` (CI `53249820775`) and dev push `b3a33d6` (CI
  `53250756286`, CodeQL `53250756219`; analysis `2529475460` 0 results, 0 open alerts);
  release-prep PR #196 and release PR `dev → main` gate the final head; `main` push CI + CodeQL
  evidence recorded on the release PR before tagging.
- **Release record:** annotated tag `v0.13.0` (`8299d643…`) → `43f2b72`; GitHub Release latest
  published 2027-01-02T05:51:43Z; `main` push CI `53256324993` + CodeQL `53256325047` green,
  analysis `2529626847` 0 results, 0 open alerts; `dev` synced to `main` (`43f2b72`; dev push CI
  `53256566849` + CodeQL `53256566845`, analysis `2529633108` 0 results); milestone #15 closed;
  0 open issues/PRs. Release PR #197 review fix in #198/PR #199 (`Object.hasOwn` guard +
  root/nested regressions; pack remeasured 148,264 B / 671,939 B); stale rate-limited CodeRabbit
  review dismissed with recorded justification. Post-release Pi clean-room verification in a fresh `/tmp`
  clone — **APPROVE**: tag/heads/release PASS, build/typecheck clean, 136/136 tests, 41/41
  targeted, 22/22 static (52 markdown links), JSON 22/22 schemaVersion 1 ok true version 0.13.0,
  full JSON `--appimage` 33/33 (SHA-256 unchanged, no temp leftovers), pack 62 files
  148,264 B / 671,939 B at tag v0.13.0 matching docs, tagged artifacts unchanged. Post-release docs head
  remeasured pack: 62 files, 148,334 B packed / 672,787 B unpacked.
- **JSON report contracts:** `docs/doctor.schema.json`, `docs/appimage-inspect.schema.json` and
  `docs/appimage-diff.schema.json` (draft 2020-12, strict) join `docs/verify-release.schema.json`;
  shared dependency-free validator `test/schema-validator.ts` (enum + pattern support) validates
  emitted doctor (pass/warn/fail/skip/probe + real CLI), inspect (live/failed/saved-roundtrip) and
  diff (unchanged/changed/mixed-kind/failed) reports plus negative samples.
- **Release PR #197 review fix:** CodeRabbit requested changes with 1 valid test-only finding —
  `test/schema-validator.ts` used inherited-property lookup (`schema.properties?.[key]`) so extra
  own `constructor`/`toString`/`__proto__` fields bypassed `additionalProperties: false` at root
  and nested objects; fixed in #198/PR #199 with `Object.hasOwn` guard and root/nested regression
  samples in verify-release, doctor and AppImage schema tests (valid controls preserved; total
  tests remain 136; no runtime/emitted change); pack remeasured (PR #196 head `a724755` measured
  148,028 B / 671,264 B). Pi/DeepSeek fix reviews recorded on #199; stale rate-limited CodeRabbit
  review dismissed with recorded justification after fixes/gates verified.
- **Pi + DeepSeek active reviews:** Pi (beam) **APPROVE** PRs #193 and #194 (schemas match TS
  interfaces, validator correct, 21/21 & 45/45 targeted, 135/135 & 136/136 tests, 22/22 static/50
  md, JSON 22/22, no `src` changes); DeepSeek (`freepi/deepseek-v4.1-flash`) **APPROVE** PRs #193
  and #194 (field-for-field schema matches, 9/9 mutation probes rejected, 15 negative samples,
  live CLI doctor JSON validated, saved-report round-trip validated, no blockers/nits). Capy
  delegation still timed out — no Capy verdict claimed. Verification record:
  [verification/v0.13.0-json-schema-contracts.md](verification/v0.13.0-json-schema-contracts.md).

### v0.14.0 release gate (2027-01-02, MCP output schemas + schema contract check)

- `npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`
  → exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.14.0`), **34 pass / 0
  fail** (23 static incl. `docs.schemas`, 3 commands, 4 pack, 4 AppImage); tests **138/138**
  (release-check 12, audit-conformance 3, audit-fuzz 2, AppImage 24, markdown-fuzz 2, MCP 7,
  bridge 12, report-fuzz 3, examples 3, plus remaining suites); 54 markdown files link-checked;
  pack `freebuff-bridge-0.14.0.tgz` 62 files (152,360 B packed, 692,256 B
  unpacked; PR #207 head `5ce5349` measured 152,237 B / 691,840 B before the #210 fix
  remeasurement); real 0.0.213 inspect/diff-vs-self clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #204 head `4d5e7c5` (CI
  `53258989291`), dev push `6de14b7` (CI `53259618589`, CodeQL `53259618590`; analysis
  `2529713803` 0 results), PR #205 head `b85debf` (CI `53260161667`) and dev push `b0f053b` (CI
  `53260673138`, CodeQL `53260673124`; analysis `2529742432` 0 results, 0 open alerts);
  release-prep PR #207 and release PR `dev → main` gate the final head; `main` push CI + CodeQL
  evidence recorded on the release PR before tagging.
- **MCP output schemas:** all six `freebuff_*` tools advertise JSON Schema `outputSchema` in
  `tools/list`; MCP SDK validates successful `structuredContent`; tests assert required fields and
  key constraints plus existing scenario coverage with validation active (MCP 7/7).
- **`docs.schemas` gate:** new static check requires the four published schema documents to
  exist, parse, be draft 2020-12 object schemas with matching repo `$id`, non-empty
  `title`/`description`, `additionalProperties: false`, non-empty `properties`, and required
  entries declared in `properties`; 10 negative fixture cases tested. Static 23 / full 34.
- **Release PR #208 review fixes:** CodeRabbit approved with 2 minor/low-value doc findings (both
  valid) — historical v0.13.0 unpacked pack size in `CHANGELOG.md` had drifted to `~692 KB`
  (restored to `~672 KB`, exact 671,939 B) and v0.14.0 gate wording claimed pending `main` push
  CI/CodeQL "(0 results)" before tagging (reworded). Fixed in #209/PR #210; docs-only, no
  code/schema/emitted change, total tests remain 138, pack remeasured (PR #207 head 152,237 B /
  691,840 B scoped). Pi (beam) **APPROVE** PR #210 (both findings fixed, 12/12 release-check,
  138/138 tests, 23/23 static/54 md, JSON 23/23, pack 62/152,360/692,256); DeepSeek review
  attempt for #210 failed HTTP 429 (no verdict claimed). Re-review on #208 rate-limited neutral.
- **Release record:** annotated tag `v0.14.0` (`e9bf6ea1…`) → `455adee`; GitHub Release latest
  published 2027-01-02T07:13:35Z; `main` push CI `53264576988` + CodeQL `53264576905` green,
  analysis `2529845797` 0 results, 0 open alerts; `dev` synced to `main` (`455adee`; dev push CI
  `53264877636` + CodeQL `53264877564`, analysis `2529853180` 0 results); milestone #16 closed;
  0 open issues/PRs. Release PR #208 review fixes in #209/PR #210 (historical [0.13.0] ~672 KB
  restored; pending main-push "(0 results)" wording removed; pack remeasured 152,360 B / 692,256 B);
  re-review rate-limited neutral. Post-release Pi clean-room verification in a fresh `/tmp`
  clone — **APPROVE**: tag/heads/release PASS, build/typecheck clean, 138/138 tests, 19/19
  targeted, 23/23 static (54 markdown links, docs.schemas 4 contracts), JSON 23/23 schemaVersion 1
  ok true version 0.14.0, full JSON `--appimage` 34/34 (SHA unchanged, no temp leftovers), pack
  62 files 152,360 B / 692,256 B at tag v0.14.0 matching docs, tagged artifacts unchanged. Post-release docs head remeasured pack:
  62 files, 152,433 B packed / 693,132 B unpacked.
- **Pi + DeepSeek review attempts:** Pi (beam) **APPROVE** PRs #204 and #205 (output schemas match
  emitted `structuredContent` across all six tools/scenarios, no behavior change; `docs.schemas`
  failure cases/file+reason/truncation/10 negative cases verified, no false positives; 7/7 MCP &
  12/12 release-check, 137/137 & 138/138 tests at PR heads, 22/22 & 23/23 static/52 md, JSON 22/22
  & 23/23, pack 62/150,056/681,696 & 62/151,487/688,343 at PR heads). DeepSeek
  (`freepi/deepseek-v4.1-flash`) review attempts on #204 and #205 failed HTTP 429 rate limits (no
  verdict claimed). Capy delegation still timed out — no Capy verdict claimed. Verification
  record: [verification/v0.14.0-mcp-output-schemas.md](verification/v0.14.0-mcp-output-schemas.md).

### v0.15.0 release gate (2027-01-02, release documentation contract checks)

- `npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`
  → exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.15.0`), **36 pass / 0
  fail** (25 static incl. `docs.verification`, `docs.gate_counts`, `docs.schemas`, 3 commands,
  4 pack, 4 AppImage); tests **140/140** (release-check 14, audit-conformance 3, audit-fuzz 2,
  AppImage 24, markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining
  suites); 56 markdown files link-checked; pack `freebuff-bridge-0.15.0.tgz` 62 files
  (155,282 B packed, 706,097 B unpacked; PR #218 head `7cd5b7c` measured
  154,811 B / 703,397 B before the #221 fix remeasurement); real 0.0.213 inspect/diff-vs-self
  clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #215 head `2b6ee90` (CI
  `53266945322`), dev push `785e679` (CI `53267527116`, CodeQL `53267527144`; analysis
  `2529920432` 0 results), PR #216 head `c73153a` (CI `53267926683`) and dev push `73133c8` (CI
  `53268230637`, CodeQL `53268230623`; analysis `2529939741` 0 results, 0 open alerts);
  release-prep PR #218, fix PR #221 and release PR `dev → main` gate the final head; `main` push
  CI + CodeQL evidence recorded on the release PR before tagging.
- **Release record:** annotated tag `v0.15.0` (`e777112b…`) → `1f20421`; GitHub Release latest
  published 2027-01-02T09:41:43Z; `main` push CI `53279642263` + CodeQL `53279642260` green,
  analysis `2530251116` 0 results, 0 open alerts; `dev` synced to `main` (`1f20421`; dev push CI
  `53279890748` + CodeQL `53279890815`, analysis `2530256756` 0 results); milestone #17 closed;
  0 open issues/PRs. Release PR #219 review fixes in #220/PR #221 (complete version token heading,
  Markdown link destination README check, pending main-push CodeQL wording removed, TEAM pattern
  inline-coded; pack remeasured after build 155,282 B / 706,097 B); stale rate-limited CodeRabbit
  review dismissed with recorded justification. Post-release Pi clean-room verification in a fresh
  `/tmp` clone — **APPROVE**: tag/heads/release PASS, build/typecheck clean, 140/140 tests, 21/21
  targeted, 25/25 static (56 markdown links, docs.verification v0.15.0 record linked,
  docs.gate_counts 25 static/36 full, docs.schemas 4 contracts), JSON 25/25 schemaVersion 1 ok
  true version 0.15.0, full JSON `--appimage` 36/36 (SHA unchanged, no temp leftovers), pack
  62 files 155,282 B / 706,097 B at tag v0.15.0 matching docs, tagged artifacts unchanged.
  Post-release docs head
  remeasured pack: 62 files, 155,345 B packed / 707,056 B unpacked.
- **Verification-record check (`docs.verification`):** requires exactly one
  `docs/verification/v<version>-*.md`, non-empty, first heading a `#` heading mentioning the
  version, linked from README; 6 negative tests cover missing/multiple/empty/wrong-heading/
  unlinked records. Static 24 → 25 with `docs.gate_counts`.
- **Documented gate counts (`docs.gate_counts`):** compares `docs/ci.md` current count sentence
  with actual static total (including itself) and full = static + 3 commands + 4 pack + 4
  AppImage; 5 negative tests cover stale/missing counts. Static 25 / full 36.
- **Release PR #219 review fixes:** CodeRabbit requested changes with 2 actionable findings + 3
  minor docs findings (all valid) — `docs.verification` heading used substring matching (longer
  versions/prerelease suffixes passed) and README check used substring matching (plain text/external
  URL passed); pending main-push CodeQL was claimed as "(0 results)" in v0.15.0 verification,
  release notes and CHANGELOG; TEAM pattern lacked inline code. Fixed in #220/PR #221 with
  complete-version token + Markdown link destination checks, negative tests, and reworded docs;
  docs/tests only, total tests remain 140, pack remeasured (PR #218 head measured 154,811 B /
  703,397 B). Pi (beam) **APPROVE** PR #221 (both checks verified with regressions, pending
  wording removed, TEAM formatted; 25/25 static, 140/140 tests, JSON 25/25, pack
  62/155,282/706,097). DeepSeek unavailable rest of UTC day (per-user daily cap, no verdict
  claimed). Re-review on #219 rate-limited neutral; stale review dismissed with recorded
  justification.
- **Pi + DeepSeek review records:** Pi (beam) **APPROVE** PRs #215 and #216 (`docs.verification`
  edge cases/messages/6 negatives verified, no false positive; `docs.gate_counts` staticTotal
  includes itself, full +11, regex/missing/mismatch messages, placed last, no off-by-one; 13/13 &
  14/14 release-check, 139/139 & 140/140 tests at PR heads, 24/24 & 25/25 static/54 md, JSON 24/24
  & 25/25, pack 62/153,255/696,991 & 62/154,069/699,703 at PR heads; docs counts/renumbering
  accurate). DeepSeek (`freepi/deepseek-v4.1-flash`) unavailable rest of UTC day — per-user daily
  cap ($0.50, HTTP 429 `daily_cap`) after earlier rate limits (no verdict claimed). Capy
  delegation still timed out — no Capy verdict claimed. Verification record:
  [verification/v0.15.0-release-doc-contract-checks.md](verification/v0.15.0-release-doc-contract-checks.md).

### v0.16.0 release gate (2027-01-02, versioned JSON report contracts)

- `npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`
  → exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.16.0`), **36 pass / 0
  fail** (25 static incl. `docs.verification`, `docs.gate_counts`, `docs.schemas`, 3 commands,
  4 pack, 4 AppImage); tests **140/140** (release-check 14, audit-conformance 3, audit-fuzz 2,
  AppImage 24, markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining
  suites); 58 markdown files link-checked; pack `freebuff-bridge-0.16.0.tgz` 62 files
  (156,612 B packed, 713,568 B unpacked); real 0.0.213 inspect/diff-vs-self
  clean, SHA-256 unchanged, no temp leftovers.
- Hosted required checks `Node 22`/`Node 24`/`Node 26` green on PR #226 head `82324b5` (CI
  `53282620582`), dev push `a246cfe` (CI `53283086746`, CodeQL `53283086774`; analysis
  `2530338529` 0 results), PR #227 head `df2ed11` (CI `53283690724`) and dev push `e793fe0` (CI
  `53284133775`, CodeQL `53284133763`; analysis `2530363915` 0 results, 0 open alerts);
  release-prep PR #229 and release PR `dev → main` gate the final head; `main` push CI + CodeQL
  evidence recorded on the release PR before tagging.
- **Versioned JSON reports (`schemaVersion: 1`):** `doctor --json`, `appimage inspect --json` and
  `appimage diff --json` now start with `schemaVersion: 1`; `parseInspectReportJson` accepts saved
  reports with or without `schemaVersion` (present must be 1; legacy missing normalizes to 1) and
  rejects other values with `invalid_input`. Tests assert schemaVersion on doctor/CLI/live/saved/
  diff outputs, legacy normalization, and missing/wrong negative samples.
- **`docs.schemas` version-field enforcement:** requires `schemaVersion` in `required` and
  `properties.schemaVersion` with `type: "number"` and `const: 1`; all four schemas updated with
  `type: number`; fixture + 4 negative cases (not required, property missing, wrong const, wrong
  type). Static 25 / full 36.
- **Pi + DeepSeek review records:** Pi (beam) **APPROVE** PRs #226 and #227 (schemaVersion first
  field, legacy normalization/rejection, schemas required+const 1, +12 appimage assertions; 48/48
  targeted, 140/140 tests, 25/25 static/56 md, JSON 25/25, pack 62/155,635/708,333 at PR #226
  head; docs.schemas schemaVersion required/type/const minimal change, four schemas type number,
  fixture + 4 negatives, 14/14 release-check, 25/25 static/56 md, JSON 25/25, pack
  62/155,979/709,950 at PR #227 head; no runtime/emitted change). DeepSeek
  (`freepi/deepseek-v4.1-flash`) unavailable rest of UTC day — per-user daily cap ($0.50, HTTP
  429 `daily_cap`) after earlier rate limits (no verdict claimed). Capy delegation still timed
  out — no Capy verdict claimed. Verification record:
  [verification/v0.16.0-versioned-json-reports.md](verification/v0.16.0-versioned-json-reports.md).
