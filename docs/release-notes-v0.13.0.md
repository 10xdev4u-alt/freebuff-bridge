# Freebuff Bridge v0.13.0 — JSON Schema contracts for doctor and AppImage reports

Released 2027-01-02 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The thirteenth preview publishes checked JSON Schema contracts for the remaining
machine-readable CLI reports (`doctor --json`, `appimage inspect --json`, `appimage diff --json`)
and reuses one shared dependency-free contract validator in tests, with **no CLI/runtime behavior
changes**. Core bridge/MCP/ACP behavior, defaults, emitted JSON fields and Freebuff guardrails
are unchanged.

## What's new

### 1. Checked JSON Schema contract for `doctor --json`

- New `docs/doctor.schema.json` (JSON Schema draft 2020-12, strict `additionalProperties: false`)
  documents the emitted report: required `ok`, `bridge {name, version}`, `node`, `platform`,
  `workspace`, `flags {trustAgents, debug, allowedRoots?}` (non-negative root count), deterministic
  `checks` (`name` enum of all 7 doctor checks, `status` enum pass/warn/fail/skip, non-empty
  `detail`, optional `hint`), and non-negative `summary {pass, warn, fail, skip}` counts.
- The dependency-free schema validator is extracted from `test/release-check.test.ts` into shared
  `test/schema-validator.ts` (gaining `enum` support; the verify-release contract test now imports
  it).
- `test/doctor.test.ts` validates emitted healthy (+ `allowedRoots`), failing (fail/warn),
  `--probe` pass and `--probe` warn reports plus malformed negative samples (extra fields, bad
  enums, empty detail, negative counts, missing required); `test/cli.test.ts` validates actual
  `doctor --json` CLI output for healthy exit 0 and failing exit 1. Total tests 134 → **135**.
- Linked from `docs/cli.md` (`doctor --json` section), `docs/ci.md` (JSON report contracts) and
  README.

### 2. Checked JSON Schema contracts for `appimage inspect` and `appimage diff` reports

- New `docs/appimage-inspect.schema.json` (draft 2020-12, strict) documents the inspect report:
  required `ok`, `kind` (`appimage`|`appdir`), `source`, `identity`, `hashes` (64-hex SHA-256
  pattern), `sizes`, `markers` (all 9 booleans required), `resources` (non-empty `path`,
  `file`|`dir`, optional non-negative `size`/`entries`), `warnings` (`warn`|`error`), optional
  `desktop`, `buildInfo` (arbitrary sanitized JSON object), `appimage` metadata (size, SHA-256
  pattern, ELF/magic booleans, optional `runtimeVersion`) and `extractedDir`.
- New `docs/appimage-diff.schema.json` (draft 2020-12, strict) documents the diff report:
  required `ok`, `kind` const `appimage_diff`, `before`/`after` sides (`source`, `kind`, `ok`,
  `identity`), `changed`, `changes` (`path`, scalar-or-null `before`/`after`, `expected`), `notes`
  and `warnings`.
- `test/schema-validator.ts` gains `pattern` support for SHA-256 fields.
- `test/appimage.test.ts` validates live AppDir inspect, failed inspect with warnings, synthetic
  AppImage metadata report, saved-report parser output (drops `extractedDir`), unchanged
  saved-baseline diff, changed diff, mixed-kind/fail-warning diff and 15 negative samples (extra
  fields, bad kind, uppercase/short hash, non-boolean marker, empty resource path, invalid warning
  level, negative size, non-scalar change value, bad notes). AppImage suite 23 → **24**, total
  tests 135 → **136**.
- Linked from `docs/appimage.md`, `docs/cli.md`, `docs/ci.md` and README.

### 3. v0.12.0 post-release verification record

- Post-release docs (#189 / PR #192, `4804915` + fix `15d22a2`, merged dev `51b16c1`) recorded the
  v0.12.0 release, Pi clean-room verification of tag `v0.12.0` (**APPROVE**) and README status
  updated to released now that the tag/release existed.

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

- **136 automated tests** (release-check 11, audit-conformance 3, audit-fuzz 2, AppImage 24,
  markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites); typecheck/build
  clean.
- **`npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.13.0`), **33/33 checks**
  (22 static, 3 commands, 4 pack, 4 AppImage); 52 markdown files link-checked; pack
  `freebuff-bridge-0.13.0.tgz`: **62 files**, 148,264 bytes packed (671,939 bytes
  unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 `2cc970a4…455884` unchanged, no temp
  leftovers. (PR #196 head `a724755` measured 148,028 B packed / 671,264 B unpacked; #199 fix
  remeasured final head.)
- **Hosted CI:** PR #193 `9783499` (CI `53248675545`) Node 22/24/26 green; merged dev `3d9c8ca`
  (CI `53249213093`, CodeQL `53249212964`; analysis `2529436088` **0 results**, 0 open alerts).
  PR #194 `5ad2f94` (CI `53249820775`) green; merged dev `b3a33d6` (CI `53250756286`, CodeQL
  `53250756219`; analysis `2529475460` **0 results**, 0 open alerts). Release-prep PR #196 and
  release PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs (0 results)
  recorded on the release PR before tagging.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #193 (**APPROVE**:
  schema matches `DoctorReport`, validator handles enum/type/const/required/additionalProperties/
  items/minimum/minLength, 21/21 targeted, 135/135 tests, 22/22 static/50 md, JSON 22/22, pack
  62 files 147,025 B/666,720 B at PR #193 head, no `src` behavior change) and PR #194
  (**APPROVE**: inspect/diff schemas match TS interfaces, `pattern` support correct, 45/45
  targeted, 136/136 tests, 22/22 static/50 md, JSON 22/22, pack 62 files 147,284 B/667,772 B at
  PR #194 head, no findings). Independent DeepSeek (`freepi/deepseek-v4.1-flash`) reviews also
  **APPROVE** both PRs (PR #193: schema field-for-field match, faithful validator extraction +
  enum, 9/9 mutation probes rejected, live CLI `doctor --json` validated; PR #194: inspect/diff
  schemas match report types, pattern guard additive, 15 negative samples, saved-report
  round-trip validated). Capy paired-device delegation still timed out — no Capy verdict claimed.
  CodeRabbit skips PRs to `dev` by config. Release PR #197 CodeRabbit review requested changes with
  1 valid test-only finding (schema validator inherited-property lookup let extra own
  `constructor`/`toString`/`__proto__` fields bypass `additionalProperties: false`); fixed in
  #198/PR #199 with an `Object.hasOwn` guard and root/nested regression samples (valid controls
  preserved; total tests remain 136; no runtime/emitted change). Verification record:
  [docs/verification/v0.13.0-json-schema-contracts.md](../docs/verification/v0.13.0-json-schema-contracts.md).

## Release record and post-release independent verification (2027-01-02)

- **Tag/release:** annotated tag `v0.13.0` (`8299d643cb99ffd16e16c148424ac64709430856`) peels to
  release commit `43f2b72d8549b62299ec2a731cc3523d7b5dfb9c` (`Merge pull request #197 from
  10xdev4u-alt/dev`); GitHub Release **v0.13.0 — JSON Schema contracts for doctor and AppImage
  reports** is latest, non-draft and non-prerelease (published 2027-01-02T05:51:43Z).
- **`main` push CI/CodeQL:** CI `53256324993` (Node 22/24/26) success; CodeQL `53256325047`
  success, analysis `2529626847` **0 results**, **0 open alerts**.
- **Sync/closeout:** `dev` fast-forwarded to `main` at `43f2b72`; dev push CI `53256566849`
  success, CodeQL `53256566845` success (analysis `2529633108` **0 results**); milestone #15
  closed (4 closed / 0 open); 0 open issues/PRs; release comments posted on #195 and #197.
- **Release PR #197 review resolution:** CodeRabbit's single valid test-only finding (schema
  validator inherited-property lookup allowed extra own `constructor`/`toString`/`__proto__` to
  bypass `additionalProperties: false`) was fixed in #198/PR #199 (`Object.hasOwn` guard +
  root/nested regression samples; total tests remain 136; no runtime/emitted change; pack
  remeasured from PR #196 head 148,028/671,264 to 148,264 B packed / 671,939 B unpacked).
  Re-review on fix head `8b7c867` was rate-limited, so the stale `CHANGES_REQUESTED` review was
  dismissed with recorded justification after fixes, regressions, full JSON gate (33/33),
  136/136 tests and dev push CI/CodeQL were verified. This docs-only post-release PR updates
  README status from pending-tag to released now that tag/release exist.
- **Post-release Pi clean-room verification:** a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` verified the tagged v0.13.0 in a clean `/tmp`
  clone — **APPROVE**: tag object `8299d643cb99ffd16e16c148424ac64709430856` peels to
  `43f2b72d8549b62299ec2a731cc3523d7b5dfb9c`, `main`/`dev` both at `43f2b72`, GitHub Release
  latest/non-draft/non-prerelease (published 2027-01-02T05:51:43Z); `npm ci`, build/typecheck
  clean, **136/136 tests**, **41/41 targeted**, **22/22 static** (52 markdown links), JSON
  `--json --skip-commands` report `schemaVersion: 1`, `ok: true`, version `0.13.0`, 22 checks with
  no preamble; full JSON `--appimage` gate **33/33** (SHA-256 `2cc970a4…455884` unchanged, no temp
  leftovers); pack `freebuff-bridge-0.13.0.tgz` **62 files**, **148,264 B packed / 671,939 B
  unpacked** (tagged artifact); docs consistent and tagged artifacts unchanged. At the tag, README
  still read "release pending tag (prepared 2027-01-02)" as expected; this post-release docs-only
  PR updates README status to released now that tag/release exist. Post-release docs head
  remeasured pack: 62 files, 148,334 B packed / 672,787 B unpacked.
- Details: [docs/verification/v0.13.0-json-schema-contracts.md](../docs/verification/v0.13.0-json-schema-contracts.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- The JSON Schema contracts are repo-local draft 2020-12 contracts validated by a dependency-free
  subset validator in `test/schema-validator.ts` (`type`/`const`/`enum`/`required`/`properties`/
  `additionalProperties`/`items`/`minimum`/`minLength`/`pattern`); it is not a full JSON Schema
  engine, and the schema documents ship in the repo docs, not the npm tarball (package `files`
  unchanged).
- Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the supplied
  AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific; audit fuzz/conformance tests are bounded deterministic evidence,
  not a proof.
- CI audits remain heuristic YAML-subset scanners: document separators, anchors, aliases, merge
  keys, explicit tags and top-level directives are rejected explicitly, while other unusual
  constructs outside the rejected set are not modeled and may go undetected; flow-style Dependabot
  `updates:` entries are rejected as non-block. `verify:release` is a repo-consistency gate, not a
  security audit; `--json` reuses human check detail strings on failure (may include paths) with no
  timestamps/fixed check order, and is validated against `docs/verify-release.schema.json`. CodeQL
  is push-only and not required on PRs; not published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.13.0 verification record](../docs/verification/v0.13.0-json-schema-contracts.md) ·
  [v0.12.0 release notes](release-notes-v0.12.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md) · [doctor JSON Schema](../docs/doctor.schema.json) ·
  [AppImage inspect JSON Schema](../docs/appimage-inspect.schema.json) ·
  [AppImage diff JSON Schema](../docs/appimage-diff.schema.json)
