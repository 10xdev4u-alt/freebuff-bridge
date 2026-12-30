# Freebuff Bridge v0.2.1 — Hosted CI live and required

Released 2026-12-30 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

Patch release with **no CLI or runtime behavior changes**. Now that the repository is public,
standard GitHub-hosted runners are free and hosted Actions runs instead of failing before start
with the old private-repo billing/spending-limit error.

The v0.2.0 feature set is unchanged: `freebuff-bridge appimage inspect`, the Freebuff Desktop
0.0.213 teardown, independent verification + runbook, the AppImage threat-model addendum, and the
protected `main`/`dev` workflow.

## What changed

- **Required hosted checks on both long-lived branches:**
  - `main`: required status checks `Node 22` and `Node 24` (GitHub Actions app `15368`),
    `strict: true` (release branch must be up to date with `main`).
  - `dev`: same required checks, `strict: false` (both checks must pass on the PR head; parallel
    PRs do not need to rebase onto each other first).
  - Both keep PR-required, force pushes disabled, deletions disabled, and read-only workflow
    permissions (`contents: read`). Admins may bypass only to sync `dev → main` after a release or
    for an emergency.
- **CI workflow** (`.github/workflows/ci.yml`): runs on every pull request, pushes to `main` **and
  `dev`**, and manual `workflow_dispatch`; the package-content check additionally requires
  `dist/appimage.js`.
- **Docs:** `docs/ci.md` records the live/green hosted status, exact run evidence, required-check
  configuration, and the v0.2.0 historical local gate. `README.md` names the required checks and
  drops the stale billing-blocked limit. `TEAM.md` records the CI unblock. v0.2.0 release and
  verification notes keep their release-window text with post-release update addenda.

## Verification at release

- **Hosted GitHub Actions (required checks on):**
  - PR #39 (`0a40007`, run `52774370301`): `Node 22` + `Node 24` success; first revision `97462ce`
    (run `52773847042`) also green. Both jobs green and merge state `CLEAN` before merge.
  - Post-merge `dev` push (`d4ae840`, run `52774631704`): `Node 22` + `Node 24` success — proves the
    new `dev` push trigger.
  - Earlier public-repo evidence: PR #37 (`dev` `384fc5f`, run `52752601754`) and `main` `73f2aa1`
    (run `52752922684`) both green; first green run `52564812378` on `docs/25-branch-model`
    (`cd86a67`) is historical evidence, not a required-check run on `dev`/`main`.
- **Local release gate:** `npm ci --ignore-scripts --no-audit --no-fund` → 24 packages;
  `npm audit --omit=dev` → 0 vulnerabilities; typecheck clean; **96/96 tests**; build clean;
  `--version` → `0.2.1`; `doctor --json` → `ok: true`.
- **Package:** `npm pack --dry-run --json` → `freebuff-bridge-0.2.1.tgz`, 56 files, 81,989 bytes
  packed (352,026 bytes unpacked), including `dist/appimage.js`; no `src/`, `test/`, or
  `node_modules/`.
- **Real artifact spot-check:** `Freebuff-0.0.213-linux-x86_64.AppImage` inspect exit 0 in 6.48 s,
  `ok: true`, no warnings, no leftover temp dirs, original SHA-256 `2cc970a4…455884` unchanged,
  runtime `Version: effcebc`, all markers true except `nativeAcpMarkers: false`.

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch is recorded (unchanged from v0.2.0).
- The AppImage inspector remains offline/static, not a sandbox or signature verifier; file
  extraction executes the AppImage runtime, so use `--app-dir`/an isolated VM for untrusted files.
- Not published to npm.
- The v0.2.0 release notes describe hosted CI as billing-blocked because that was true during the
  v0.2.0 release window; this release and [docs/ci.md](ci.md) supersede that operational note.

## Documentation

- [README](../README.md) · [CI](../docs/ci.md) · [v0.2.0 release notes](release-notes-v0.2.0.md) ·
  [Changelog](../CHANGELOG.md) · [AppImage inspector](../docs/appimage.md) ·
  [Threat-model addendum](../docs/security/threat-model-addendum-appimage.md) ·
  [v0.2.0 verification](../docs/verification/v0.2.0-appimage.md) ·
  [Team](../TEAM.md)
