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

## Branch protection

The repo is private on a plan where classic branch protection / rulesets may be unavailable. If the
API rejects enabling required checks, the merge rule remains procedural (documented in
[AGENTS.md](../AGENTS.md)):

- Every change lands through a PR with a linked issue.
- CI must be green on the PR's head commit (or a documented infra failure).
- A review comment / approval and a merge commit are required; no direct pushes after bootstrap.
- Branches are deleted after merge.

If plan features allow, enable a ruleset requiring the `Node 22` and `Node 24` checks, pull
requests, and linear history disabled (merge commits are preserved).

## Local equivalent

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm run build
npm pack --dry-run
```
