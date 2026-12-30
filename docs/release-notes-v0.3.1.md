# Freebuff Bridge v0.3.1 — Dependency refresh + Dependabot targets dev

Released 2026-12-30 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

Patch release carrying Dependabot's first dependency batch and fixing Dependabot to target `dev`.
No CLI, protocol, or runtime behavior changes are intended; the v0.3.0 feature set (`appimage diff`,
`appimage inspect`, Desktop 0.0.213 research, MCP/ACP bridge, hardened required CI) is unchanged.

## What changed

### Dependencies

| Dependency | From → To | Why / evidence |
| --- | --- | --- |
| `node-pty` (runtime) | `1.2.0-beta.15 → 1.2.0-beta.19` | Upstream PTY fixes (e.g. `/proc/self/fd` walk fallback). All PTY/session/bridge/MCP/ACP suites passed on Node 22/24/26 in hosted CI and locally (100/100). |
| `typescript` (dev) | `5.9.3 → 7.1.2` | Major compiler update; strict `tsc --noEmit`, build, 100 tests, pack/content check green on Node 22/24/26 and locally. Dev-only; shipped `dist/` validated by the full suite. |
| `@types/node` (dev) | `24.19.5 → 26.6.12` | Types aligned with the Node 26 matrix; strict typecheck passed on Node 22/24/26. Dev-only. |
| `actions/checkout` | `v4.4.0 → v7.0.1` (`3d3c42e5aac5ba805825da76410c181273ba90b1`) | SHA pin refreshed by Dependabot; tag verified against upstream `git ls-remote`. |
| `actions/setup-node` | `v4.4.0 → v7.2.0` (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`) | SHA pin refreshed by Dependabot; tag verified against upstream `git ls-remote`. |

### Dependabot configuration

- `.github/dependabot.yml` now sets **`target-branch: dev`** for both `github-actions` and `npm` so
  update PRs follow the dev → release workflow.
- The `github-actions` group is restricted to **minor/patch** updates so major action bumps open
  individually for review (matching the npm grouping).
- The first four Dependabot PRs (#59–#62) had targeted `main`; they were retargeted to `dev`
  manually and merged after required checks passed. Dependabot reads config from the default branch,
  so `target-branch: dev` applies to new PRs once this release lands the config on `main`.
- `docs/ci.md` supply-chain section updated for the new action pin versions and Dependabot behavior.

## Verification at release

- **Hosted required checks (`Node 22`, `Node 24`, `Node 26`) + Dependabot config check:**
  - PR #59 (`3562743`, run `52806735149`): success.
  - PR #60 (`34a55c7`, run `52806788180`): success.
  - PR #61 (`bb669e9`, run `52806799046`): success.
  - PR #62 (`57946f9`, run `52806806240`): success.
  - PR #64 (`bea1450`, run `52808483391`): success (Dependabot config + docs).
  - Post-merge `dev` pushes: `f43cbf0` (`52808850867`) success; `1564139` (`52809506189`) success
    (intermediate push `1e76050` was cancelled by concurrency as designed).
- **Local gate on `dev` `1564139`** (Node v26.12.0 / npm 12.2.1, Linux):
  - `npm ci --ignore-scripts --no-audit --no-fund` → 25 packages; `npm audit --omit=dev` → **0
    vulnerabilities**.
  - `npm run typecheck` → clean; `npm test` → **100 pass / 0 fail** (`duration_ms 30270.72`);
    `npm run build` → clean.
  - `npm pack --dry-run --json` → `freebuff-bridge-0.3.1.tgz`, **56 files**, 89,108 bytes packed
    (382,237 bytes unpacked), includes `dist/appimage.js`; no `src/`, `test/`, or `node_modules/`.
  - Real `Freebuff-0.0.213-linux-x86_64.AppImage`: `inspect` exit 0 in 5.36 s (`ok:true`, no
    warnings, no temp leftovers); `diff` vs itself exit 0 in 6.26 s (`ok:true`, `changed:false`);
    original SHA-256 `2cc970a4…455884` unchanged.
- Release prep PR #66 and release PR #67 (this release) must pass required checks and `main` push CI
  before tagging.

## Known limits

Unchanged from v0.3.0:

- No live signed-in Freebuff turn or Freebuff Desktop launch is recorded.
- `appimage inspect`/`diff` are static and not a sandbox or signature verifier; file extraction
  executes the AppImage runtime (use `--app-dir`/VM for untrusted files); markers can be
  spoofed/renamed.
- Capy did not deliver an independent v0.3.0 verdict (paired-device delegation timed out; lead
  adversarial review recorded in #46); a Capy re-review remains a follow-up. This patch's dependency
  and CI changes were reviewed by the lead with hosted + local evidence.
- CodeQL remains deferred with rationale in [docs/ci.md](ci.md).
- Not published to npm; no Desktop backend, no launch-token extraction, no Desktop `/api/*` calls.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [CI](../docs/ci.md) · [v0.3.0 release notes](release-notes-v0.3.0.md) ·
  [AppImage inspector & diff](../docs/appimage.md) ·
  [Change-tracking guide](../docs/research/appimage-change-tracking.md) ·
  [Changelog](../CHANGELOG.md) · [Team](../TEAM.md)
