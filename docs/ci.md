# Continuous integration

Workflow: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)

## Triggers

- Every pull request (including stacked PRs whose base is a feature branch).
- Pushes to `main`.

Concurrency cancels superseded runs on the same ref. Permissions are read-only (`contents: read`).

## Jobs

`test` runs a matrix on **Node 22** and **Node 24** (ubuntu-latest, 15-minute timeout):

1. `npm ci --ignore-scripts --no-audit --no-fund` — lockfile install. `node-pty` ships Linux x64
   prebuilds and `tsx`/`esbuild` work without lifecycle scripts, so npm 12's script gating is
   avoided deterministically.
2. `npm run typecheck` — `tsc --noEmit`.
3. `npm test` — builds `dist/` then runs all `test/*.test.ts` suites, including the PTY fake-CLI
   tests, MCP e2e with the official client, and ACP e2e with the official client. No live Freebuff
   calls, no credentials, no network access required beyond installed packages.
4. `npm run build` — explicit clean build check.
5. `npm pack --dry-run` — packaging sanity.
6. Package-content check — `npm pack --dry-run --json` must include `dist/{cli,acp-server,mcp-server,doctor}.js`,
   `README.md`, `LICENSE`, and must exclude `src/`, `test/`, and `node_modules/`.

No repository secrets are used. `npm audit` is not in CI because it depends on the registry's live
advisory database; run it manually when changing dependencies.

## Branch protection and the release gate

Classic branch protection is enabled on **`main`** and **`dev`** (2026-12-29):

- Pull request required before merging; required approving-review count is `0` because the same
  maintainer account authors and merges (a review comment with findings/approval is still required
  by workflow).
- Force pushes disabled; branch deletions disabled; linear history not required (merge commits are
  preserved). Administrators may bypass only for an emergency.
- Required status checks are **not** enabled while hosted Actions are billing-blocked; the required
  checks are the local equivalent below, pasted into every PR.

Flow:

```text
feature/docs branch ──PR + review──▶ dev ──(batch verified locally)──▶ release PR dev → main ──▶ tag vX.Y.Z + Release
```

After a release, `dev` is fast-forwarded to `main` while both point at the same verified commit.

## Hosted Actions status

Workflow runs on this account currently fail before starting with
`The job was not started because recent account payments have failed or your spending limit needs to be increased`.
That is a GitHub billing limit, not a workflow failure. When billing is restored, enable required
checks for `Node 22` and `Node 24` on `main` and `dev` and let the workflow provide the gate.

## Local equivalent

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

### v0.2.0 release gate (2026-12-30, local)

Run on the release candidate (Node v26.12.0, npm 12.2.1, Linux):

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
- Hosted Actions remains blocked before starting by the account billing/spending limit.
