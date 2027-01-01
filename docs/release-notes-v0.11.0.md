# Freebuff Bridge v0.11.0 — Machine-readable release gate + YAML audit conformance

Released 2027-01-01 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The eleventh preview makes the release gate machine-readable and locks the CI audit rules into a
conformance corpus, with **no CLI/runtime behavior changes**. Core bridge/MCP/ACP behavior,
defaults, JSON schema and Freebuff guardrails are unchanged.

## What's new

### 1. Machine-readable `verify:release --json`

`npm run --silent verify:release -- --json` (scripts/verify-release.ts, src/release-check.ts) emits
a single deterministic JSON document on stdout instead of human lines (use `--silent` when piping
so npm's own run-script banner cannot precede the JSON on older npm versions such as npm 10.9.x):

```json
{
  "schemaVersion": 1,
  "ok": true,
  "version": "0.11.0",
  "summary": { "total": 33, "passed": 33, "failed": 0 },
  "checks": [{ "name": "version.package", "ok": true, "detail": "0.11.0" }]
}
```

- Fixed key/check order, no timestamps; byte-identical repeated runs for a given checkout.
- In JSON mode, gate-command stdio and progress lines are redirected to stderr (`stdio:
  ['ignore', 2, 2]` / `print` to stderr), so stdout stays one valid JSON document even without
  `--skip-commands`.
- Exit codes unchanged (0 all pass, 1 failures, 2 usage); default human `[PASS]`/`[FAIL]` output
  unchanged when `--json` is absent; `--help` documents `--json`; usage errors remain stderr exit 2.
- Tests: release-check suite 9 → 10 (JSON pass/fail/schema/determinism/usage/human parity);
  total tests 129 → 130.

### 2. YAML audit conformance corpus

New `test/audit-conformance.test.ts` (3 table-driven tests) directly exercises
`auditWorkflowPermissions`, `auditWorkflowText` and `auditDependabotConfig`:

- **Permissions:** accepted block/`read-all` (plain/quoted)/`{}`/flow/multiline-flow/next-line-flow
  reads, narrow job writes (block and flow jobs), ignored nested `env`/`with` `permissions` keys;
  rejected missing top-level, top-level write, `write-all` anywhere (quoted/block/flow/`jobs: {...}`),
  duplicate/empty blocks, malformed/missing access, invalid scope/scalar/entries.
- **Unsupported YAML + pins/triggers:** accepted quoted globs/comments, shell-quoted decoys,
  plain-scalar punctuation and continuation lines, multi-line quoted scalars with comment-like
  closing lines, block-scalar `|+2`/`|2+`/`>+2`/`>2+` bodies, quoted `"<<"` keys and quoted flow
  items; rejected document separators, block/flow anchors/aliases/merge keys, explicit-key `?`
  anchors, implicit flow-sequence mapping anchors/aliases, and comment-like closing quote hiding an
  anchored job. Pin/trigger cases cover tag vs SHA, missing version comment, unpinned docker action,
  `pull_request_target` forms and block-scalar decoys.
- **Dependabot:** accepted standard/same-indent/dash-alone/quoted/comment/nested-group variants and
  missing directory; rejected version 1/missing, inline/empty/nested updates, missing
  ecosystems/field, target main/missing, invalid ecosystem and unsupported YAML constructs.
- Total tests 130 → **133** (conformance suite 3).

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

- **133 automated tests** (release-check 10, audit-conformance 3, audit-fuzz 2, AppImage 23,
  markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites); typecheck/build
  clean.
- **`npm run verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, stdout pure JSON `ok: true`, **33/33 checks** (22 static, 3 commands, 4 pack, 4 AppImage);
  48 markdown files link-checked; pack `freebuff-bridge-0.11.0.tgz`: **62 files**, 144,832 bytes
  packed (656,244 bytes unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self exit 0 (`changed:false`), no temp leftovers.
- **Hosted CI:** PR #171 head `50d3f47` (CI `53095061737`) Node 22/24/26 green; merged dev
  `fbebf54` (CI `53095782928`, CodeQL `53095782823`; analysis `2525380444` **0 results**, 0 open
  alerts). PR #172 head `a3afff6` (CI `53096228414`) green; merged dev `f5bd470` (CI `53098252345`,
  CodeQL `53098252405`; analysis `2525447492` 0 results). Release-prep PR and release PR `dev → main`
  gate the final head; `main` push CI + CodeQL run IDs (0 results) recorded on the release PR
  before tagging.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #171 (**APPROVE**:
  typecheck, 130/130 tests, release-check 10/10, JSON schema/order/determinism, version null on
  missing/invalid package.json, exit codes 0/1/2, adversarial probes) and PR #172 (**APPROVE**:
  conformance corpus meaningful/not vacuous, 13/13 targeted, 133/133 tests, docs accurate).
  Capy paired-device delegation still timed out and Codex hit daily cap — no Capy/Codex verdict
  claimed. CodeRabbit skips PRs to `dev` by config; release PR review/triage is recorded on the
  release PR. Verification record:
  [docs/verification/v0.11.0-release-json-conformance.md](../docs/verification/v0.11.0-release-json-conformance.md).

## Release record and post-release independent verification (2027-01-01)

- **Tag/release:** annotated tag `v0.11.0` (`9ebe371…`) peels to release commit
  `4a034820b34b965a256d68296806f86e9eea2071` (`Merge pull request #175 from 10xdev4u-alt/dev`);
  GitHub Release **v0.11.0 — Machine-readable release gate + YAML audit conformance** is latest,
  non-draft and non-prerelease (published 2027-01-01T07:05:19Z).
- **`main` push CI/CodeQL:** CI `53104237290` (Node 22/24/26) success; CodeQL `53104237428`
  success, analysis `2525613919` **0 results**, **0 open alerts**.
- **Sync/closeout:** `dev` fast-forwarded to `main` at `4a03482`; milestone #13 closed (4 closed,
  0 open); 0 open issues/PRs; release comments posted on #173 and #175.
- **Post-release Pi clean-room verification:** a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` verified the tagged v0.11.0 in a clean `/tmp`
  clone — **APPROVE**: tag/heads/release PASS; typecheck clean, **133/133 tests**, **22/22 static**
  (48 markdown files); JSON `--json --skip-commands` report `schemaVersion: 1`, `ok: true`, version
  `0.11.0`, 22/22 checks; full JSON `--appimage` gate **33/33** (SHA-256 `2cc970a4…455884`
  unchanged, no temp leftovers); audit-conformance + release-check **13/13**; pack 62 files
  **144,832 B packed / 656,244 B unpacked** match; docs verified no stale sizes. Tagged release
  artifacts are unchanged by this post-release record.
- Details: [docs/verification/v0.11.0-release-json-conformance.md](../docs/verification/v0.11.0-release-json-conformance.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the supplied
  AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific; audit fuzz/conformance tests are bounded deterministic evidence,
  not a proof.
- CI audits remain heuristic YAML-subset scanners: document separators, anchors, aliases and merge
  keys are rejected explicitly, while explicit YAML tags/directives or other unusual constructs
  outside the rejected set are not modeled and may go undetected; flow-style Dependabot `updates:`
  entries are rejected as non-block. `verify:release` is a repo-consistency gate, not a security
  audit; JSON `--json` report has no timestamps and fixed check order, but failure details reuse the
  human check detail strings (which may include paths on failure). CodeQL is push-only and not
  required on PRs; not published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.11.0 verification record](../docs/verification/v0.11.0-release-json-conformance.md) ·
  [v0.10.0 release notes](release-notes-v0.10.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md)
