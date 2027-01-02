# Freebuff Bridge v0.16.0 — Versioned JSON report contracts

Released 2027-01-02 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The sixteenth preview publishes explicit `schemaVersion: 1` fields on the remaining CLI JSON
reports and makes the release gate enforce `schemaVersion` const 1 in every published JSON Schema
contract, with **no other CLI/runtime behavior changes**. Saved legacy inspection reports without
`schemaVersion` still parse and normalize to 1. Core bridge/MCP/ACP behavior, emitted fields
beyond `schemaVersion`, and Freebuff guardrails are unchanged.

## What's new

### 1. `schemaVersion: 1` on doctor and AppImage JSON reports

- `doctor --json` (`src/doctor.ts`), `appimage inspect --json` and `appimage diff --json`
  (`src/appimage.ts`) reports now start with `schemaVersion: 1`.
- `docs/doctor.schema.json`, `docs/appimage-inspect.schema.json` and
  `docs/appimage-diff.schema.json` require `schemaVersion` with `const: 1` (and `type: number`,
  see below); `docs/cli.md` JSON example and `docs/appimage.md` report notes/table updated.
- `parseInspectReportJson` accepts saved reports with or without `schemaVersion`: present values
  must be `1` (other values reject with `invalid_input` / `schemaVersion must be 1`), and legacy
  reports missing the field normalize to `schemaVersion: 1`, preserving saved-report round-trips.
- Tests assert `schemaVersion === 1` on doctor/CLI/live inspect/failed/saved/diff/mixed reports,
  cover legacy normalization and missing/wrong schemaVersion negative samples for all three
  schemas, and reject saved reports with `schemaVersion: 2` or `"1"`. Total tests remain **140**.

### 2. `docs.schemas` requires `schemaVersion` const 1

- `src/release-check.ts` `docs.schemas` now requires every published schema to list
  `schemaVersion` in `required` and declare `properties.schemaVersion` with `type: "number"` and
  `const: 1`; failures name the file and reason (`schemaVersion must be required with const 1` /
  `schemaVersion property must have type number and const 1`).
- All four schemas (`verify-release`, `doctor`, `appimage-inspect`, `appimage-diff`) gained
  `"type": "number"` on `schemaVersion`; fixture schemas updated and 4 negative cases added (not
  required, property missing, wrong const 2, wrong type string). Static checks remain **25** and
  full gate **36**; release-check suite 14/14, total tests remain **140**.
- Docs: `docs/ci.md` release verification item 2; CHANGELOG Unreleased.

### 3. v0.15.0 post-release verification record

- Post-release docs (#222 / PR #223, `19ef3bb`, merged dev `bd96c60`) recorded the v0.15.0
  release, Pi clean-room verification of tag `v0.15.0` (**APPROVE**) and README status updated to
  released now that the tag/release existed; docs-only. DeepSeek unavailable (daily cap).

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
  exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.16.0`), **36/36 checks**
  (25 static incl. `docs.verification`, `docs.gate_counts` = 25 static / 36 full, `docs.schemas`
  = 4 contracts valid with `schemaVersion` const 1, 3 commands, 4 pack, 4 AppImage); 58 markdown
  files link-checked; pack `freebuff-bridge-0.16.0.tgz`: **62 files**, 156,612 bytes
  packed (713,568 bytes unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers.
- **Hosted CI:** PR #226 `82324b5` (CI `53282620582`) Node 22/24/26 green; merged dev `a246cfe`
  (CI `53283086746`, CodeQL `53283086774`; analysis `2530338529` **0 results**, 0 open alerts).
  PR #227 `df2ed11` (CI `53283690724`) green; merged dev `e793fe0` (CI `53284133775`, CodeQL
  `53284133763`; analysis `2530363915` **0 results**, 0 open alerts). Release-prep PR and release
  PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs and results are recorded on
  the release PR before tagging.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #226 (**APPROVE**:
  schemaVersion first field on all three emitted reports, legacy saved reports normalize to 1,
  invalid 2/'1' rejected, schemas required+const 1, +12 appimage assertions; 48/48 targeted,
  140/140 tests, 25/25 static/56 md, JSON 25/25, pack 62 files 155,635/708,333 at PR #226 head)
  and PR #227 (**APPROVE**: `docs.schemas` schemaVersion required/type/const checks minimal, all
  four schemas gained `type: number`, fixture + 4 negatives, 14/14 release-check, 140/140 tests,
  25/25 static/56 md, JSON 25/25, pack 62 files 155,979/709,950 at PR #227 head; no runtime/emitted
  change). Independent DeepSeek (`freepi/deepseek-v4.1-flash`) review attempts were unavailable
  for the rest of the UTC day after the provider per-user daily cap ($0.50, HTTP 429 `daily_cap`)
  was reached following earlier rate limits — **no DeepSeek verdict claimed for v0.16.0**. Capy
  paired-device delegation still timed out — no Capy verdict claimed. CodeRabbit skips PRs to
  `dev` by config; release-PR review/triage is recorded on the release PR. Verification record:
  [docs/verification/v0.16.0-versioned-json-reports.md](../docs/verification/v0.16.0-versioned-json-reports.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- `schemaVersion` is a repo-local report-format version (`1`); it is not a SemVer API guarantee.
  Legacy saved inspection reports without `schemaVersion` normalize to `1`; unsupported values are
  rejected with `invalid_input`. Only CLI JSON reports (`verify:release`, `doctor`, AppImage
  inspect/diff) carry `schemaVersion`; MCP `structuredContent` contracts are advertised via MCP
  `outputSchema` instead.
- `docs.schemas` checks presence/draft/strict metadata/`schemaVersion` const 1 of the four schema
  documents; report-vs-schema validation is done by dependency-free tests (documented subset
  validator, not a full JSON Schema engine). Schemas ship in repo docs, not the npm tarball.
- `verify:release` is a repo-consistency gate, not a security audit or independent verification;
  `--json` reuses human check detail strings on failure (may include paths), no timestamps, fixed
  order. Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the
  supplied runtime for extraction; saved-report inputs are bounded, validated and sanitized, never
  executed.
- Markdown output is GFM-specific; audit fuzz/conformance tests are bounded deterministic evidence,
  not a proof. CI audits remain heuristic YAML-subset scanners (document separators, anchors,
  aliases, merge keys, explicit tags and top-level directives rejected; other unusual constructs
  outside the rejected set may go undetected; flow-style Dependabot updates rejected as non-block).
  CodeQL is push-only and not required on PRs; not published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [MCP](../docs/mcp.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.16.0 verification record](../docs/verification/v0.16.0-versioned-json-reports.md) ·
  [v0.15.0 release notes](release-notes-v0.15.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md) · [doctor JSON Schema](../docs/doctor.schema.json) ·
  [AppImage inspect JSON Schema](../docs/appimage-inspect.schema.json) ·
  [AppImage diff JSON Schema](../docs/appimage-diff.schema.json)
