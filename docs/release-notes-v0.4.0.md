# Freebuff Bridge v0.4.0 — Diff gating + release verification + CodeQL

Released 2026-12-31 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The fourth preview makes `appimage diff` usable as a CI gate, adds a read-only repository/release
verification script, and turns CodeQL code scanning on for pushes. Default `appimage diff` behavior,
JSON schema, bridge protocols, and Freebuff guardrails are unchanged.

## What's new

### 1. `appimage diff` policy flags

```sh
freebuff-bridge appimage diff <before> <after> [--json] [--fail-on-change] [--fail-on-signal]
```

By default `appimage diff` exits 0 whenever both inspections are ok, even if changes were found. Two
mutually exclusive flags turn it into a gate:

| Flag | Exit 3 when both sides are ok and… | Exit 0 when both sides are ok and… |
| --- | --- | --- |
| `--fail-on-change` | `changed` is true (any change) | no changes |
| `--fail-on-signal` | any change has `expected: false` | only expected build-noise changes, or no changes |

- The full report is still printed to stdout (text or `--json`; JSON schema unchanged); a one-line
  diagnostic goes to stderr when a policy triggers
  (`freebuff-bridge: appimage diff policy triggered (--flag): N change(s) found.`).
- Precedence: usage errors (exit 2, including both flags together before any inspection) → exit 1
  (a **thrown** missing/invalid-input/extraction error prints an error on stderr with no stdout
  report; a completed inspection with `ok: false` still prints its report with `result: FAILED`;
  both take precedence over exit 3) → policy trigger (exit 3, report printed) → clean (exit 0).
- Mixed AppImage/AppDir inputs report a `kind` change with `expected: false` and a note, so
  `--fail-on-signal` exits 3 on them even when every shared field matches; compare like with like.
- `--fail-on-signal` is driven entirely by the `expected` tags documented in
  [docs/research/appimage-change-tracking.md](../docs/research/appimage-change-tracking.md) §7
  (including CI examples for capturing exit 3 without `set -e` swallowing the report).

### 2. `npm run verify:release`

```sh
npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage
npm run verify:release -- --skip-commands   # static checks only
```

Read-only pre-release verification (`src/release-check.ts` + `scripts/verify-release.ts`):

- **Version consistency:** `package.json` === `package-lock.json` root + `packages[""]` ===
  `src/version.ts`; semver shape; `CHANGELOG.md` has `## [<version>] — YYYY-MM-DD` and
  `[Unreleased]`; `docs/release-notes-v<version>.md` exists and mentions the version; README
  status/main lines, `docs/cli.md` doctor/JSON/packaging examples and CLI/MCP tests all use the
  current version (independent `--version` and doctor-report assertions in `test/cli.test.ts`);
  no prior release version appears in `src/` or `test/`.
- **Relative markdown links:** checks README/CHANGELOG/TEAM/AGENTS/SECURITY/docs/**/examples/**,
  ignoring `http(s)`/`mailto`/anchors and failing on missing local targets; inline destinations
  support `<angle brackets with spaces>` and balanced parentheses, plus reference definitions.
- **Gate commands** (unless `--skip-commands`): `npm run typecheck`, `npm test`, `npm run build`,
  and `npm pack --dry-run --json` content validation (required `dist/{cli,acp-server,mcp-server,doctor,appimage}.js`,
  README/LICENSE/CHANGELOG/SECURITY/package.json; no `src/`/`test/`/`node_modules/`; version match).
- **`--appimage <path>`:** runs built-CLI `appimage inspect --json` and `appimage diff <path> <path>
  --json`; asserts exit 0, `ok: true`, no inspect warnings, `changed: false`, unchanged SHA-256, and
  no new `freebuff-bridge-appimage-*` temp dirs.
- Output is `[PASS]`/`[FAIL]` per check plus a summary; exits 0/1/2. The script itself never edits
  tracked/source files, commits, tags, pushes, or calls the network; default gate commands may
  refresh ignored `dist/` output via `npm run build`/`npm pack`.
- Flags: `--skip-commands`, `--appimage <path>`, `--root <dir>`, `--help`. See
  [docs/ci.md](../docs/ci.md#release-verification-script).

### 3. Push-only CodeQL code scanning

- New `.github/workflows/codeql.yml` runs CodeQL for JavaScript/TypeScript on pushes to `main` and
  `dev`, a weekly schedule (`23 3 * * 1`), and `workflow_dispatch`. There is **no `pull_request`
  trigger**, so Dependabot/fork PRs never hit SARIF upload permission failures.
- Least-privilege permissions: top-level `contents: read`; job `actions: read`, `contents: read`,
  `security-events: write`; 15-minute timeout; concurrency cancels superseded refs.
- Pins: `github/codeql-action/init` and `analyze` @ `v4.39.7` commit
  `536ab0cf61cdc964bbc218ac93b5274e7c297b2c` (peeled from the annotated tag; tag object is
  `faf3e3d…`); `actions/checkout` reuses CI's `v7.0.1` commit
  `3d3c42e5aac5ba805825da76410c181273ba90b1`.
- Live on `dev`: push `40ef30c` run `52827214280` **success**; analysis `2517313335` reported
  `rules_count: 87`, `results_count: 2`. Those two results were real **high-severity
  `js/incomplete-sanitization` alerts** in the new release-check code (`.replace(/\./g, '\\.')` at
  `src/release-check.ts:197` and `test/release-check.test.ts:47`). On release PR #80, GitHub's
  `CodeQL` check-run surfaced them as "2 new alerts including 2 high severity security
  vulnerabilities" and failed; they were open on `refs/heads/dev` (the default-branch alerts query
  showed 0 because `dev` is not the default branch).
  - **Fixed in #81/#82:** export and reuse the complete `escapeRegex` helper (escapes backslash and
    all regex metacharacters) in both places. Dev push `fe5f0ce` CodeQL run `52832082955` completed
    successfully; analysis `2517482372` has `results_count: 0`, both alerts are `fixed`, and PR
    #80's `CodeQL` check-run is now **success**.
- CodeQL is not a required check; strict `tsc --noEmit` + 106 tests remain the required static gate.

### 4. Gating guidance + upstream watch

[docs/research/appimage-change-tracking.md](../docs/research/appimage-change-tracking.md) v3 adds
§7 "Using diff as a gate" (exit table, precedence, exact stderr strings, CI examples, mixed-kind
and `expected`-tag caveats) and a dated 2026-12-31 upstream watch: `freebuff` npm remains `0.2.39`
(modified 2026-12-11), `@codebuff/freebuff-desktop` is not on npm (`E404`), upstream tags
(`v1.0.679`) belong to a different line than Desktop `0.0.x`, and no primary source checked names an
AppImage newer than `0.0.213`.

## Install (from source)

Requires Node.js 22+ and the official Freebuff CLI, signed in (`freebuff login`).

```sh
git clone https://github.com/10xdev4u-alt/freebuff-bridge.git
cd freebuff-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js doctor
```

Optional: `npm link` exposes `freebuff-bridge` on `PATH` (bin → `dist/cli.js`).

## Quick start

```sh
node dist/cli.js doctor [--json] [--probe]
node dist/cli.js mcp     # MCP over stdio: Codex CLI, Claude Code, OpenCode, ...
node dist/cli.js acp     # ACP v1 over stdio: T3 Code, Zed, ...
node dist/cli.js appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json
node dist/cli.js appimage diff old.AppImage new.AppImage --fail-on-signal --json
```

Maintainers: `npm run verify:release -- --appimage <path>` before a release PR (see
[docs/ci.md](../docs/ci.md)).

## Verification at release

- **106 automated tests** (101 + 5 release-check suites); `npm run verify:release -- --appimage
  ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`: exit 0, **29 pass / 0 fail** — 18 static
  checks, typecheck/test/build, 4 pack checks, 4 real-AppImage checks. Pack
  `freebuff-bridge-0.4.0.tgz`: **59 files**, 100,177 bytes packed (428,529 bytes unpacked), includes
  `dist/release-check.*`; no `src/`, `test/`, or `node_modules/`.
- **Real 0.0.213 AppImage** (SHA-256 `2cc970a4…455884`): `appimage inspect --json` exit 0, `ok: true`,
  no warnings; `appimage diff <path> <path> --json` exit 0, `ok: true`, `changed: false`, no temp
  leftovers; original SHA-256 unchanged.
- **Hosted CI:** required `Node 22`/`Node 24`/`Node 26` checks green on PRs #74, #75, #76, #77,
  #82 and `dev` pushes `50b4147` (run `52820339531`), `88cd89b` (`52824857552`), `ddb228c`
  (`52826110497`), `40ef30c` (`52827214130`), `9da56cb` (`52829712074`), `fe5f0ce` (`52832082976`).
  CodeQL runs: `52827214280` (40ef30c), `52829712143` (9da56cb), `52832082955` (fe5f0ce, 0 results
  after fix); alerts fixed; PR #80 `CodeQL` check-run success.
- **Team verification:** Pi independently verified PR #74 (101/101 tests, full flag/exit matrix
  including real 0.0.213 vs itself, broken asar precedence, both-flag usage error) and PR #76
  (106/106 tests, `verify:release` 28/28 at that head, four negative fixtures exit 1,
  read-only/network check; its wording nit was fixed in `f4a7238`). Pi's final combined session hit
  an upstream auth 401 (`No access token found for Nous Portal login`), so the combined release
  gate and CodeQL check were run by the lead and recorded in
  [docs/verification/v0.4.0-release-tooling.md](../docs/verification/v0.4.0-release-tooling.md).
  CodeRabbit's review of release PR #80 also found real doc/parser/assertion issues, fixed in #85
  (29/29 gate after fixes). Capy's paired-device review remained inactive; lead adversarial review
  is recorded in #72 and no Capy verdict is claimed.

## Known limits

- **No live signed-in Freebuff turn or Freebuff Desktop launch** is recorded (unchanged).
- **`appimage inspect`/`diff` are static** and not a sandbox or signature verifier; file extraction
  executes the AppImage's native runtime (use `--app-dir`/VM for untrusted files), and markers can be
  spoofed or renamed.
- **`verify:release` is a repo-consistency gate, not a security audit or independent verification**;
  it shells out to local npm scripts, needs `tsx`/dev dependencies installed, and `--appimage`
  expects a built `dist/cli.js`.
- **CodeQL is push-only and not a required PR check:** its first run did its job — 2 high alerts
  were found and fixed before release (#81/#82), and PR #80's CodeQL check-run now passes. Fork/
  Dependabot CodeQL PR runs are intentionally not used; manual `workflow_dispatch` runs only from
  the default branch.
- **Capy verdict pending** (paired-device inactive for #46/#72); **Pi final combined report
  unavailable** due to upstream auth failure — both are stated rather than papered over.
- Not published to npm; no Desktop backend, no launch-token extraction, no Desktop `/api/*` calls.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [Change-tracking guide (gating §7)](../docs/research/appimage-change-tracking.md) ·
  [CI + release verification script](../docs/ci.md) ·
  [v0.4.0 verification record](../docs/verification/v0.4.0-release-tooling.md) ·
  [v0.3.0 release notes](release-notes-v0.3.0.md) · [Changelog](../CHANGELOG.md) ·
  [Threat model](../docs/security/threat-model.md) · [Team](../TEAM.md)
