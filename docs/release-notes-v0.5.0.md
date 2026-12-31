# Freebuff Bridge v0.5.0 — Saved-report baseline diff + release runbook

Released 2026-12-31 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The fifth preview lets `appimage diff` compare a live Freebuff Desktop AppImage/AppDir against a
**saved `appimage inspect --json` report** (or two reports), so change tracking no longer requires
keeping old ~250 MB AppImages. It also adds a maintainer release runbook and hardens report-input
parsing. Default artifact diff behavior, JSON schema, bridge protocols, and Freebuff guardrails
are unchanged.

## What's new

### 1. Saved-report baselines for `appimage diff`

```sh
# Save a lightweight baseline (about 2.5 KB for 0.0.213):
node dist/cli.js appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json > baseline.json

# Later, compare a new artifact against that baseline and gate in CI:
node dist/cli.js appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage \
  --fail-on-signal --json
```

- A positional path ending in `.json` that is a regular file is parsed as a saved
  `appimage inspect --json` report. Directories named `.json` still use AppDir inspection;
  AppImage/AppDir paths behave exactly as before. Report-on-either-side, report/report, and
  report/artifact comparisons are allowed (mixed `appimage`/`appdir` kinds emit the usual note).
- **Report inputs are never executed/extracted** and create no temp dirs; the report side only reads
  and validates the JSON file. When both paths resolve to the same target, it is read/inspected
  once.
- **Strict validation and bounds** (`parseInspectReportJson`):
  - max report file **1 MiB** read via bounded open/read loop (no stat→unbounded readFile TOCTOU);
    raw field strings ≤ 4096 chars and raw `buildInfo` keys ≤ 512 chars (rejected before redaction);
    root must be a JSON object;
  - `kind` must be `appimage` or `appdir`; `ok` must be boolean and is normalized to `false` when
    any warning has level `error`;
  - required `identity`, `hashes`, `sizes`, `markers` objects; **all 9 marker keys** must be booleans;
  - SHA-256 values must be 64 hex chars (normalized lowercase); sizes non-negative safe integers;
  - optional `desktop` strings (`name` ≤ 200, `exec` ≤ 300, `appImageVersion` ≤ 80 — same caps as
    `inspectAppDir`); optional `appimage` metadata requires `size`, `sha256`, `elf`, `appImageMagic`
    (optional `runtimeVersion`) when present;
  - `resources` ≤ 500 (`file`/`dir`, non-empty path, optional non-negative integer size/entries);
  - `warnings` ≤ 200 (`warn`/`error` with message ≤ 600);
  - optional `buildInfo` bounded to depth 3 / 30 kept keys / 30 items: keys are sanitized before
    dangerous-name checks (obfuscated `__pro\u200bto__` skipped; collapsed duplicates keep the first
    value; null-prototype maps; ≤ 200-char keys), sensitive key names (`password`, `secret`,
    `token`, `apiKey`, `authorization`, `cookie`, `fingerprint`, …) become `[redacted]` before
    recursing, objects/arrays at depth 3 become fixed `[depth-limit]` (no untrusted traversal), and
    strings > 200 chars keep `…[truncated]` then strip controls/redact so live reports round-trip
    `SAME` (#99, #101).
- **Sanitization/trust:** every string passes `sanitizeField` (ANSI/control/bidi stripped, redaction,
  length caps); unknown fields and `extractedDir` are dropped; report `source` is replaced with the
  report path for display and never diffed. Saved reports are untrusted static data — a crafted
  report can describe fake inspection data, but it cannot execute code or write files. Malformed,
  missing, or oversized reports exit **1** (`invalid_input`, stderr only, no stdout report).
- **Semantics unchanged:** sorted `{path,before,after,expected}` changes, mixed-kind note,
  `ok:false` preservation (report printed with `result: FAILED`, exit 1, taking precedence over
  policy exit 3), and `--fail-on-change` / `--fail-on-signal` exit-3 gating all apply exactly as for
  artifact inputs. A saved report can come from any AppImage/AppDir; compare report↔artifact with
  the same kind or use `--fail-on-signal` expecting the mixed-kind `kind` row to be a signal.
- **Parse-error disclosure fix (#92):** malformed JSON returns the fixed message
  `Invalid inspection report JSON` with no `JSON.parse` snippet (Node's parse errors include a
  snippet of input, which could echo bytes from an arbitrary file a `.json` path/symlink points at).
  Tests assert token-shaped secrets and private paths in malformed reports are not echoed.

Details: [docs/appimage.md](../docs/appimage.md) ·
[gating guide v4](../docs/research/appimage-change-tracking.md) ·
[verification record](../docs/verification/v0.5.0-baseline-diff.md).

### 2. Release runbook + updated gating guide

- New [docs/runbooks/release.md](../docs/runbooks/release.md): end-to-end maintainer procedure —
  issue/branch/PR to `dev`, required `Node 22`/`Node 24`/`Node 26` checks, Dependabot target-`dev`
  triage, CodeRabbit/CodeQL review handling, release prep (version bumps, CHANGELOG, release notes,
  verification record, README/docs updates), `npm run verify:release -- --appimage <path>`, release
  PR `dev → main` (keep `dev`, strict up-to-date), tag + GitHub Release, `main` push CI/CodeQL
  verification, `dev` fast-forward sync, milestone/issue closeout, honest-limits checklist, and
  recovery guidance.
- [docs/research/appimage-change-tracking.md](../docs/research/appimage-change-tracking.md) v4 adds
  the verified "Saved-report baseline inputs (`.json`)" section and replaces the stale
  "both positionals must be artifacts" paragraph. Lead-authored while Codex hit its provider daily
  cap; noted in TEAM.md.

### 3. Security / verification notes

- **Lead adversarial review (#90):** checked bounds/DoS, type confusion, prototype pollution,
  sanitization/redaction across every string field, buildInfo depth/array caps, `ok:false` and
  policy precedence, `.json` directory/missing/oversized handling, and parse-error disclosure.
  Found the parse-error snippet issue; fixed in #92/PR #93 with API + CLI tests. No other defects.
- **No live signed-in Freebuff or Desktop run** (unchanged); `inspect`/`diff` remain static and are
  not a sandbox or signature verifier; file extraction still executes the AppImage runtime (use
  `--app-dir`/VM for untrusted files).
- **CodeQL** stays push-only (not a required PR check); all dev/main analyses remain at **0 results**
  after the fix and no new alerts were introduced.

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
node dist/cli.js appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json > baseline.json
node dist/cli.js appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage --fail-on-signal --json
```

Maintainers: follow [docs/runbooks/release.md](../docs/runbooks/release.md) and run
`npm run verify:release -- --appimage <path>` before a release PR.

## Verification at release

- **110 → 111 automated tests** (AppImage suite 20 tests incl. 5 report-baseline suites);
  typecheck/build clean. `npm run verify:release -- --appimage
  ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit 0, **29 pass / 0 fail** (18 static, 3
  commands, 4 pack, 4 AppImage), 36 markdown files link-checked. Pack `freebuff-bridge-0.5.0.tgz`:
  **59 files**, 108,878 bytes packed (471,012 bytes unpacked), includes `dist/release-check.*`; no
  `src/`, `test/`, or `node_modules/`.
- **Real 0.0.213 baseline roundtrip (re-run after #101 fixes):** `inspect --json` → exit 0,
  2,525-byte report → `diff baseline-0.0.213.json Freebuff-0.0.213.AppImage --json` → exit 0 in
  **4.42 s**, `ok:true`, `changed:false`, `changes:[]`, `warnings:[]` (one extraction; report
  `source`/`old path` ignored); report vs itself → SAME with no execution/temp dirs; original
  SHA-256 unchanged (`2cc970a4…455884`).
- **Hosted CI:** required `Node 22`/`Node 24`/`Node 26` checks green on PRs #91 (`828e3a7`), #93
  (`0b7112c`), #94 (`cd60f2b`), #95 (`20cb720`), #100 (`d7fad6f`), #102, release prep PR #97, and
  release PR #98; `dev` pushes `519d669` (CI `52840735794`, CodeQL `52840735817`), `6fcb4bc` (CI
  `52842695181`, CodeQL `52842695348`), `01e4524` (CI `52844604710`), `734cfee` (CI `52845345317`,
  CodeQL `52845345329`), `33a1df9` (CI `52846840460`, CodeQL `52846840424`), `999357d` and later
  release-prep/main push runs green. CodeQL analyses on dev/main remain at **0 results**.
- **Red-team / bot reviews (honest):**
  - **Capy became active** via paired-device workspace `/tmp/fb-capy-v050` and red-teamed v0.5.0
    (#90): verdict "ship-ready with one Medium redaction gap" plus Low findings (ok:true with error
    warnings, stat→read TOCTOU, duplicate collapsed keys) and docs notes. All fixed in #101/PR #102
    (sensitive-key `[redacted]`, error-warning-derived `ok:false`, bounded open/read, first-wins
    duplicates, `[depth-limit]` no traversal, desktop.exec 300 cap, `…[truncated]` roundtrip, raw
    bounds, runbook fixes); Capy re-check requested.
  - **CodeRabbit** reviewed PR #98 (10 minor findings): depth-limit traversal, desktop.exec cap,
    buildInfo truncation-marker roundtrip, sensitive-key redaction, raw-string work, runbook
    fetch/recovery/tag/sync steps, TEAM pending wording — all verified and fixed in #101 too.
  - **Pi failed twice** with upstream provider auth `401` (no Nous Portal access token) and **Codex
    hit its per-user daily cap** (`$0.50`, resets UTC midnight), so #88 docs are lead-authored.
    **No Pi verdict is claimed for v0.5.0**; Capy's review and fixes are recorded separately from
    the lead-run verification record
    ([docs/verification/v0.5.0-baseline-diff.md](../docs/verification/v0.5.0-baseline-diff.md)).

## Known limits

- **No live signed-in Freebuff turn or Freebuff Desktop launch** is recorded (unchanged).
- **Saved reports are untrusted static data:** bounded/validated/sanitized and never executed, but a
  malicious `.json` report can claim fake values — a diff proves only what the inputs say, not
  runtime behavior or authenticity. Not a sandbox or signature verifier.
- **Artifact extraction** still runs the AppImage runtime (`--appimage-extract`); use `--app-dir` or
  an isolated VM for hostile files; markers are string checks that can be spoofed or renamed.
- **Pi/Codex availability** limited independent review for v0.5.0; Capy's active red-team run
  found and helped close one Medium + Low issues, and the lead review/verification record covers
  the rest. Pi verdict unavailable.
- CodeQL is push-only and not required on PRs; Code scanning alerts API on `refs/heads/dev`/`main`
  is 0 open; no exhaustive CodeQL triage beyond prior fixes.
- Not published to npm; no Desktop backend, no launch-token extraction, no Desktop `/api/*` calls.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [Change-tracking guide v4](../docs/research/appimage-change-tracking.md) ·
  [Release runbook](../docs/runbooks/release.md) · [CI](../docs/ci.md) ·
  [v0.5.0 verification record](../docs/verification/v0.5.0-baseline-diff.md) ·
  [v0.4.0 release notes](release-notes-v0.4.0.md) · [Changelog](../CHANGELOG.md) ·
  [Threat model](../docs/security/threat-model.md) · [Team](../TEAM.md)
