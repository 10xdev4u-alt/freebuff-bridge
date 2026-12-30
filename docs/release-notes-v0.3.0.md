# Freebuff Bridge v0.3.0 — AppImage diff + CI hardening

Released 2026-12-30 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The third preview adds **offline change tracking between Freebuff Desktop AppImages** while
hardening the now-live hosted CI: SHA-pinned Actions, Dependabot, Node 26 in the required matrix,
and test timeouts that no longer flake under CPU load. Freebuff guardrails are unchanged — no
credential reads, no backend impersonation, no launch-token extraction, no Desktop `/api/*` calls.

## What's new

### 1. `freebuff-bridge appimage diff <before> <after> [--json]`

Compare two Freebuff Desktop AppImages or extracted AppDirs offline:

```sh
freebuff-bridge appimage diff ~/Downloads/Freebuff-0.0.212.AppImage ~/Downloads/Freebuff-0.0.213.AppImage
freebuff-bridge appimage diff ./old-squashfs-root ./new-squashfs-root --json
```

- Reuses the `appimage inspect` safety model: sequential offline inspection, private temp dirs,
  minimal-env extraction with process-group cleanup, 100k-entry/4 GiB caps, no Electron/orchestrator
  launch, no Desktop userData/token reads, no `/api/*` calls. Same resolved path is inspected once.
- JSON shape: `{ ok, kind: 'appimage_diff', before, after, changed, changes, notes, warnings }`,
  where each change is `{ path, before, after, expected }` sorted by `path`.
- Compared paths: `kind`; `identity.*`; `desktop.*`; `appimage.*` (same-kind AppImage inputs only);
  `hashes.*`, `sizes.*`; all 9 `markers.<name>`; top-level `buildInfo.<key>`;
  `resources[<path>]` compact signatures (`file (N bytes)` / `dir (N entries)` / `(absent)`);
  and a sorted `warnings` summary.
- `expected: true` tags build-noise fields that commonly change on every build: `identity.version`,
  `desktop.appImageVersion`, `hashes.*`, `sizes.*`, `appimage.size`, `appimage.sha256`,
  `buildInfo.builtAt`, `buildInfo.commitSha`.
- `changed` ignores `source`, `extractedDir`, and warning order; those paths are never diffed.
- Mixed `appdir`/`appimage` inputs emit one note and suppress `appimage.*` instead of five phantom
  removals.
- Untrusted values and paths are sanitized/capped for both JSON and text (ANSI/control/bidi
  stripped, token/email-shaped values redacted); failed sides keep `ok: false` with warnings
  prefixed `before:`/`after:`.
- Exit codes: `0` = both inspections ok (whether `SAME` or `CHANGED`); `1` = invalid input,
  extraction failure, or either side `ok: false` (report still printed with `result: FAILED`);
  `2` = usage error.

Details: [docs/appimage.md](../docs/appimage.md) ·
[change-tracking guide](../docs/research/appimage-change-tracking.md).

### 2. How to read a diff (research)

Codex's [docs/research/appimage-change-tracking.md](../docs/research/appimage-change-tracking.md)
explains expected churn vs meaningful signal, the marker asymmetry (`true → false` is strong
evidence something changed; `false → true` can come from a dependency or rename; renames read as
removals), AppImage/AppDir/mixed comparison rules, and source-path redaction. The field table is
keyed to the shipped `{ path, before, after, expected }` schema.

### 3. CI supply-chain hardening

- **SHA-pinned Actions:** `actions/checkout@v4.4.0`
  (`11d5960a326750d5838078e36cf38b85af677262`) and `actions/setup-node@v4.4.0`
  (`49933ea5288caeca8642d1e84afbd3f7d6820020`); no mutable tags.
- **Dependabot** (`.github/dependabot.yml`): weekly `github-actions` (grouped) and `npm`
  (minor/patch grouped, majors separate) updates, open PR limit 5, gated by required checks.
- **Node 26** added to the matrix and to the required checks: `Node 22`, `Node 24`, `Node 26`
  (GitHub Actions app `15368`) on `main` (`strict: true`) and `dev` (`strict: false`).
- **CodeQL** evaluated and deferred: workflow-based CodeQL needs `security-events: write` and SARIF
  upload can fail noisily on Dependabot/fork PRs; revisit with GitHub default setup or a validated
  push-only workflow. Strict `tsc --noEmit` + tests remain the static gate.
- Workflow permissions stay read-only (`contents: read`); no repository secrets are used.

### 4. Test reliability under load

Five consecutive full `npm test` runs at host load average ~8-10 failed 1-5 tests each (91-95/96)
because test harness boot/turn deadlines (1.5-2 s) were far tighter than production defaults
(45 s boot / 300 s turn) and PTY spawn took >1.5 s under contention. PR #50 raised **test-only**
timeouts (boot 10 s, turn 15 s, waitFor 5-10 s, ACP probe/exit 10 s, CLI exec 60 s, AppImage cleanup
bound 5 s) without touching production defaults or assertions. Result: three consecutive 96/96 runs
under load before the diff tests, and 100/100 at release.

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
node dist/cli.js appimage diff ~/Downloads/Freebuff-0.0.212.AppImage ~/Downloads/Freebuff-0.0.213.AppImage --json
```

- **AppImage inspection/diff:** copy and hash the AppImage; inspect/diff the copy, never the
  original. For untrusted files, extract in a throwaway VM/container and use `--app-dir` for
  zero-execution inspection.
- **T3 Code / MCP / Zed setup:** unchanged from v0.2.x — see [README](../README.md),
  [docs/acp.md](../docs/acp.md), and [examples/](../examples/).

## Verification at release

- **100 automated tests** on Node 26.12.0 / npm 12.2.1 (up from 96 at v0.2.1; 14 AppImage tests
  including 4 diff suites), `npm ci` → 24 packages, `npm audit --omit=dev` → **0 vulnerabilities**,
  typecheck clean, build clean, `npm test` → **100 pass / 0 fail** (`duration_ms 28102.09`).
- **Package:** `npm pack --dry-run --json` → `freebuff-bridge-0.3.0.tgz`, **56 files**, 87,976 bytes
  packed (379,588 bytes unpacked), includes `dist/appimage.js`; no `src/`, `test/`, or
  `node_modules/`.
- **Real Freebuff Desktop 0.0.213 AppImage** (252,278,660 bytes, SHA-256
  `2cc970a4de87de0c9368289373132b57616b22b081b6aa2dc545264b48455884`):
  - `appimage inspect --json` → exit 0 in **5.16 s**, `ok: true`, no warnings, no temp leftovers;
    identity `@codebuff/freebuff-desktop@0.0.213`, runtime `Version: effcebc`, all markers true
    except `nativeAcpMarkers: false`.
  - `appimage diff <file> <file> --json` → exit 0 in **5.02 s**, `ok: true`, `changed: false`,
    `changes: []`, `warnings: []`; original SHA-256 unchanged.
  - Lead smoke: extracting the real AppImage to an AppDir and diffing `<AppImage>` vs
    `<squashfs-root>` → exit 0, only `kind: appimage → appdir` plus the mixed-kind note (no phantom
    changes). Pi's clean-room run recorded the same identical/mixed/failed/usage/sanitization
    outcomes in [docs/verification/v0.3.0-appimage-diff.md](../docs/verification/v0.3.0-appimage-diff.md).
- **Hosted required checks (Node 22 / Node 24 / Node 26):**
  - PR #51 (`545e1bb`, run `52802647681`): all three checks + Dependabot config check success.
  - PR #55 (`4dffbf1`, run `52801634236`): all three checks success.
  - Post-merge `dev` pushes `44b82e1` (run `52802451724`) and `c7e94a1` (run `52804216146`): all
    three checks success.
- **Team review:** Codex wrote the change-tracking semantics (PR #48) and schema-alignment (PR #53);
  Pi independently verified `appimage diff` (PR #54); lead review probed untrusted-field
  sanitization, failure modes, bounds, same-path shortcut, real AppImage/AppDir diff, and CI pins.
  **Capy did not deliver an independent verdict for v0.3.0:** two paired-device delegations timed
  out (300 s) with empty transcripts; the lead review is recorded honestly in issue #46, and a
  Capy re-review remains a follow-up.

## Known limits

- **No live signed-in Freebuff turn or Freebuff Desktop launch** is recorded (unchanged from
  v0.2.x); `appimage inspect`/`diff` are static.
- **`appimage diff` is a static comparison of inspection reports**, not proof of behavior or
  security; it inherits every inspector limit. Markers are string checks and can be spoofed/renamed;
  file extraction still executes the AppImage's native runtime (use `--app-dir`/VM for untrusted
  files). It is not a sandbox or signature verifier.
- **Capy red-team verdict pending:** the v0.3.0 review issue (#46) records the timeout and the lead's
  review; rerun Capy when its paired device responds.
- **CodeQL deferred** with rationale in [docs/ci.md](../docs/ci.md).
- Not published to npm. No Desktop backend, no launch-token extraction, no Desktop `/api/*` calls.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [Change-tracking guide](../docs/research/appimage-change-tracking.md) ·
  [0.0.213 teardown](../docs/research/appimage-0.0.213.md) ·
  [v0.3.0 verification](../docs/verification/v0.3.0-appimage-diff.md) ·
  [Safe inspection runbook](../docs/runbooks/appimage-inspect.md) ·
  [CI](../docs/ci.md) · [Threat model](../docs/security/threat-model.md) ·
  [AppImage addendum](../docs/security/threat-model-addendum-appimage.md) ·
  [Changelog](../CHANGELOG.md) · [Team](../TEAM.md)
