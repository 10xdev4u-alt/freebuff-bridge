# Release runbook

Step-by-step procedure for every tagged Freebuff Bridge release (`vX.Y.Z`). The repository is
public; `main` holds verified tagged releases only and `dev` integrates work. Both branches are
protected (PR required, required hosted checks `Node 22`, `Node 24`, `Node 26`, no force pushes or
deletions; `main` requires up-to-date with `main`; admins may bypass only for `dev → main` sync or
emergencies). Never push feature work directly to `main` or `dev`.

## 0. Preconditions

- `gh` authenticated as the maintainer (`gh auth status`), git identity set, Node.js 22+ and `npm ci`
  completed in the checkout (`/var/tmp/freebuff-bridge` in this environment; re-clone if missing).
- GitHub is the source of truth: `git fetch --prune origin` and confirm `origin/main` may be
  behind but is an ancestor of `origin/dev` for the next release.
- No open PRs except the ones intended for this release; no open issues that must ship in it.
- No credentials, launch tokens, or Desktop `/api/*` calls are ever needed or allowed.

## 1. Land the batch on `dev`

For each unit of work: issue → branch → PR to `dev` → review comment → required checks green →
merge with a merge commit (`gh pr merge N --merge --delete-branch`) → `dev` push CI + CodeQL green.

- Required checks: **Node 22**, **Node 24**, **Node 26** (GitHub Actions app `15368`). CodeQL is
  push-only (not required on PRs) but its PR check-run/alerts must be clean before release.
- Review bots (CodeRabbit / CodeQL): verify each finding against code, fix valid ones with tests,
  reply or dismiss only after addressing, and re-run the gate. Do not merge with unexplained
  `CHANGES_REQUESTED` or failing `CodeQL` checks.
- Dependabot: PRs target `dev` (weekly, minor/patch grouped; majors separate). Triage like any PR;
  required checks + local gate after merging dependency batches.
- Merge commit message stays `Merge pull request #N from ...`; feature branches are deleted.

## 2. Prepare the release

1. Create/choose milestone and open a release issue (`release: vX.Y.Z — ...`).
2. Fetch the latest remote and branch from the latest `origin/dev`:
   `git fetch --prune origin && git switch -C docs/<issue>-vX.Y.Z-release origin/dev`.
3. Bump the version everywhere:
   - `package.json` and `package-lock.json` (root `version` and `packages[""].version`);
   - `src/version.ts` (`VERSION`);
   - `test/cli.test.ts` (`--version` stdout and doctor report assertions) and
     `test/mcp-server.test.ts` regex.
4. Update docs:
   - `CHANGELOG.md`: move `Unreleased` content under `## [X.Y.Z] — YYYY-MM-DD` (Keep a Changelog
     sections, honest limits, verification); keep an empty `## [Unreleased]` section at the top.
   - `docs/release-notes-vX.Y.Z.md`: user-facing summary, commands, safety posture, verification
     evidence with run IDs, known limits, links.
   - `docs/verification/vX.Y.Z-*.md` when a verification record applies (state exactly what was
     independently verified vs lead-run, and any unavailable teammate honestly).
   - `README.md`: status line and `main` version (`vX.Y.Z`), limits, documentation links.
   - `docs/cli.md`: doctor/JSON/packaging version examples (`X.Y.Z`, `vX.Y.Z is not published`).
   - `docs/ci.md`: add a `### vX.Y.Z release gate` section with hosted run IDs + local evidence.
   - `TEAM.md`: status log rows; `docs/architecture.md` related-doc links if new docs were added.
5. Run the release gate on the release-prep head:

   ```sh
   npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage
   ```

   Expect exit 0, all checks `[PASS]` (version/changelog/notes/README/docs/tests/links, typecheck,
   tests, build, pack content, optional real-AppImage inspect + diff-vs-self with SHA-256 and
   temp-cleanup checks). Note pack file count/size if new `dist/` modules were added. Add `--json`
   to emit the same checks as one deterministic JSON document on stdout (logs on stderr) for CI
   tooling; use `npm run --silent verify:release -- --json ...` when piping to `jq`/parsers so
   npm's own run-script banner cannot precede the JSON on older npm versions (e.g. npm 10.9.x).
   `npm test` runs as part of the gate; `npm audit --omit=dev` can be run manually
   (0 vulnerabilities expected).
6. Commit (`Agent: OpenCode` trailer), push, open a PR to `dev` (`Closes #<release-issue>`), wait
   for required checks, review comment, merge `--merge --delete-branch`. Confirm the `dev` push CI
   and CodeQL workflow runs are green.

## 3. Release PR `dev → main`

1. Open PR `dev → main` titled `release: vX.Y.Z — <theme>`, body listing every `Closes #...` issue
   in the milestone, what ships since the previous tag, verification evidence (hosted run IDs,
   `verify:release` output, real-artifact checks), team-verification honesty, and post-merge steps.
2. Wait for required **Node 22/24/26** checks to pass (and `main` `strict: true` up-to-date;
   `dev` contains `main` as ancestor). Address bot reviews as in step 1; mergeStateStatus must be
   `CLEAN` (or only non-required CodeRabbit in progress -> wait/recheck).
3. Merge with a merge commit: `gh pr merge <PR> --merge` — **do not delete `dev`**.
4. On the merge commit, confirm the `main` push workflow runs:
   - `CI` push run passes Node 22/24/26;
   - `CodeQL` push run succeeds and code-scanning analysis has 0 results (check
     `gh api repos/.../code-scanning/analyses` and alerts on `refs/heads/main`).
5. If anything fails on `main` **before tagging**, do not tag. Bring the release merge commit into
   `dev` first — fast-forward `dev` to `main` (`git push origin refs/heads/main:refs/heads/dev`), or
   merge `origin/main` into a recovery branch — then open a fix PR to `dev` and a new release PR
   `dev → main` (main's merge commit is now an ancestor, so the strict up-to-date check passes).

## 4. Tag and publish

```sh
set -euo pipefail
RELEASE_SHA=<release-merge-sha>
git fetch --prune origin
git checkout main && git pull --ff-only origin main
test "$(git rev-parse HEAD)" = "$RELEASE_SHA"
if git rev-parse -q --verify "refs/tags/vX.Y.Z" >/dev/null; then echo "local tag vX.Y.Z already exists" >&2; exit 1; fi
git tag -a vX.Y.Z "$RELEASE_SHA" -m "vX.Y.Z — <theme>" -m "<short summary>"
test "$(git rev-list -n 1 vX.Y.Z)" = "$RELEASE_SHA"
git push origin "refs/tags/vX.Y.Z"
test "$(git ls-remote --tags origin 'refs/tags/vX.Y.Z*' | awk '$2 == "refs/tags/vX.Y.Z^{}" { print $1 }')" = "$RELEASE_SHA"
gh release create vX.Y.Z -R 10xdev4u-alt/freebuff-bridge \
  --title "vX.Y.Z — <theme>" --notes-file docs/release-notes-vX.Y.Z.md --latest --verify-tag
```

Every command stops on failure (`set -euo pipefail`). If a local `vX.Y.Z` tag already exists or does
not point at `$RELEASE_SHA`, nothing is pushed or published. `--verify-tag` also requires the remote
tag to exist. Confirm `gh release list` shows it as latest.

## 5. Sync `dev` and close out

1. Fast-forward `dev` to `main` (admin bypass for the protected-branch sync), using an explicit
   refspec: `git push origin refs/heads/main:refs/heads/dev`; verify `git ls-remote --heads origin`
   shows `refs/heads/main` and `refs/heads/dev` at the same release commit.
2. Close the milestone (`gh api -X PATCH repos/.../milestones/<n> -f state=closed`); confirm the
   release PR body closed every issue (`gh issue list --state open`, `gh pr list --state open`).
3. Delete any stale remote feature branches; only `main` and `dev` should remain.
4. Comment the release link/tag/commit/CI run IDs on the release issue and release PR.

## 6. Notes, limits, and recovery

- **Honest limits in every release:** no live signed-in Freebuff turn or Freebuff Desktop launch
  is recorded unless explicitly done; `appimage inspect`/`diff` are static and not a sandbox or
  signature verifier; hosted CI is free on public repos (it was billing-blocked while private);
  CodeQL is push-only and not a required PR check; not published to npm.
- **Unavailable teammates:** if Pi/Capy/Codex provider or paired-device runs fail (auth/quota/
  timeout), record that plainly in the issue/verification record; do not claim their sign-off.
  Lead-run verification + hosted checks may proceed with honest labeling.
- **Dependabot:** keep `target-branch: dev`; review majors individually (action majors included);
  if a dependency breaks, revert/pin via a PR rather than force-pushing protected branches.
- **Bad release:** prefer a patch release (`dev` fix → release PR → tag) over moving/deleting tags.
  Protected history is never force-pushed on `main`; admin bypass is only for the post-release
  `dev` fast-forward.
- **Security/guardrails:** no credential/launch-token reads, no backend impersonation, no Desktop
  `/api/*`, no patching; report vulnerabilities per [SECURITY.md](../../SECURITY.md).
