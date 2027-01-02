# Freebuff Bridge v0.14.0 — MCP output schemas + release-gate schema contract check

Released 2027-01-02 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The fourteenth preview advertises JSON Schema output contracts for all MCP tools and enforces
the published JSON Schema documents in the release gate, with **no CLI/tool runtime behavior
changes**. Tool inputs, annotations, emitted report fields and Freebuff guardrails are unchanged.

## What's new

### 1. MCP structured output schemas for all six tools

- `src/mcp-server.ts` now passes a zod `outputSchema` to `registerTool` for every tool:
  `freebuff_status`, `freebuff_run`, `freebuff_start`, `freebuff_turn`, `freebuff_cancel` and
  `freebuff_sessions`. The MCP SDK advertises these as JSON Schema `outputSchema` in
  `tools/list` and validates successful `structuredContent` against them on every call.
- Schemas cover status (bridge/binary/configDir?/sessions/capabilities), run payloads (status
  enum, reply, optional code/message/confirmation/conversationId, cwd, ephemeral), start
  running snapshot, turn snapshots (events with typed event/code/confirmation enums,
  nextSequence, optional finished/reply/code/message/confirmation), cancel outcomes and session
  lists (optional pid/activeTurnId). Error results (`isError: true`) keep the classified error
  envelope or failed-turn payload and are exempt from `outputSchema` validation by the SDK.
- New `tools/list` contract test asserts object output schemas, required fields and key
  property constraints for all six tools; existing scenario tests pass with SDK output validation
  active. MCP suite 6 → **7**, total tests 136 → **137**.
- Docs: `docs/mcp.md` "Output schemas" section, README MCP row, CHANGELOG Unreleased.

### 2. Published JSON Schema contracts enforced in `verify:release`

- New `docs.schemas` static check in `src/release-check.ts` requires
  `docs/verify-release.schema.json`, `docs/doctor.schema.json`,
  `docs/appimage-inspect.schema.json` and `docs/appimage-diff.schema.json` to exist, parse as
  JSON, and be draft 2020-12 object schemas with matching repo `$id`, non-empty
  `title`/`description`, `additionalProperties: false`, non-empty `properties`, and non-empty
  `required` entries declared in `properties`. Failures name the file and reason; passes report
  `4 schema contract(s) valid: ...`.
- Static checks 22 → **23**; full gate 33 → **34** (23 static + 3 commands + 4 pack + 4 AppImage).
- `test/release-check.test.ts` fixture now includes the four schemas and asserts the pass detail;
  a new test covers 10 negative cases (missing file, invalid JSON, non-object root, wrong draft,
  wrong `$id`, missing description, wrong type, non-strict `additionalProperties`, empty
  `required`/`properties`, required property missing from `properties`). Release-check suite
  11 → **12**, total tests 137 → **138**.
- Docs: `docs/ci.md` release verification section and counts, CHANGELOG Unreleased.

### 3. v0.13.0 post-release verification record

- Post-release docs (#200 / PR #201, `82d8117`, merged dev `dd8e190`) recorded the v0.13.0
  release, Pi clean-room verification of tag `v0.13.0` (**APPROVE**) and README status updated to
  released now that the tag/release existed; docs-only.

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

- **138 automated tests** (release-check 12, audit-conformance 3, audit-fuzz 2, AppImage 24,
  markdown-fuzz 2, MCP 7, bridge 12, report-fuzz 3, examples 3, plus remaining suites);
  typecheck/build clean.
- **`npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.14.0`), **34/34 checks**
  (23 static incl. `docs.schemas`, 3 commands, 4 pack, 4 AppImage); 54 markdown files
  link-checked; pack `freebuff-bridge-0.14.0.tgz`: **62 files**, 152,360 bytes packed
  (692,256 bytes unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers. (PR #207 head `5ce5349` measured 152,237 B /
  691,840 B before the #210 review-fix remeasurement.)
- **Hosted CI:** PR #204 `4d5e7c5` (CI `53258989291`) Node 22/24/26 green; merged dev `6de14b7`
  (CI `53259618589`, CodeQL `53259618590`; analysis `2529713803` **0 results**, 0 open alerts).
  PR #205 `b85debf` (CI `53260161667`) green; merged dev `b0f053b` (CI `53260673138`, CodeQL
  `53260673124`; analysis `2529742432` **0 results**, 0 open alerts). Release-prep PR #207 and
  release PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs and results are
  recorded on the release PR before tagging `v0.14.0`.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #204 (**APPROVE**:
  outputSchema definitions match emitted `structuredContent` for all six tools and scenarios, 7/7
  MCP, 137/137 tests at PR head, 22/22 static/52 md, JSON 22/22, pack 62 files
  150,056 B/681,696 B at PR #204 head, no behavior changes) and PR #205 (**APPROVE**: 12/12
  release-check, 138/138 tests, 23/23 static/52 md, JSON 23/23, pack 62 files
  151,487 B/688,343 B at PR #205 head; `docs.schemas` logic, failure messages, truncation and 10
  negative cases verified, no false positives). Independent DeepSeek
  (`freepi/deepseek-v4.1-flash`) review attempts on PR #204, PR #205, PR #207 and PR #210 failed
  HTTP 429 rate limits — **no DeepSeek verdict claimed for v0.14.0**. Pi also **APPROVE**d PR #207
  (release prep: all version surfaces 0.14.0, 19/19 targeted, 138/138 tests, 23/23 static/54 md,
  JSON 23/23, pack 62/152,237/691,840 at PR #207 head, README pending-tag honest) and PR #210
  (review fix: both CodeRabbit doc findings fixed, 12/12 release-check, 138/138 tests, 23/23
  static/54 md, JSON 23/23, pack 62/152,360/692,256 at PR #210 head). Capy paired-device
  delegation still timed out — no Capy verdict claimed. CodeRabbit approved release PR #208 with
  2 minor/low-value doc findings, both fixed in #209/PR #210; re-review on fix head `c536d06` was
  rate-limited (neutral). Verification record:
  [docs/verification/v0.14.0-mcp-output-schemas.md](../docs/verification/v0.14.0-mcp-output-schemas.md).

## Release PR #208 review resolution (2027-01-02)

CodeRabbit reviewed release PR #208 and approved with 2 minor/low-value doc findings (both valid,
fixed in #209/PR #210): the historical v0.13.0 Verification unpacked pack size in `CHANGELOG.md`
had drifted to `~692 KB` (restored to `~672 KB`, exact tagged artifact 671,939 B); and v0.14.0
gate wording claimed pending `main` push CI/CodeQL results as "(0 results)" before tagging
(reworded to record run IDs and results on the release PR before tagging `v0.14.0`). Docs-only;
no code/schema/emitted change; total tests remain 138; pack remeasured to 152,360 B packed
/ 692,256 B unpacked (PR #207 head 152,237 B / 691,840 B scoped historically).
Pi fix review requested on PR #210; verdict recorded on #210.

## Release record and post-release independent verification (2027-01-02)

- **Tag/release:** annotated tag `v0.14.0` (`e9bf6ea1ffb500079a21732a02b94272787f0a5f`) peels to
  release commit `455adee487c9c6ac2e88cab714640810a97cf1a5` (`Merge pull request #208 from
  10xdev4u-alt/dev`); GitHub Release **v0.14.0 — MCP output schemas + release-gate schema
  contract check** is latest, non-draft and non-prerelease (published 2027-01-02T07:13:35Z).
- **`main` push CI/CodeQL:** CI `53264576988` (Node 22/24/26) success; CodeQL `53264576905`
  success, analysis `2529845797` **0 results**, **0 open alerts**.
- **Sync/closeout:** `dev` fast-forwarded to `main` at `455adee`; dev push CI `53264877636`
  success, CodeQL `53264877564` success (analysis `2529853180` **0 results**); milestone #16
  closed (4 closed / 0 open); 0 open issues/PRs; release comments posted on #206 and #208.
- **Release PR #208 review resolution:** CodeRabbit's 2 minor/low-value doc findings (historical
  `[0.13.0]` unpacked size drift to `~692 KB`; premature "(0 results)" wording for pending main
  push checks) were fixed in #209/PR #210 (restored `~672 KB`; reworded to record results on the
  release PR before tagging; docs-only; total tests remain 138; pack remeasured to 152,360 B
  packed / 692,256 B unpacked). Re-review on fix head `c536d06` was rate-limited (neutral); the
  approval had no blocking findings and both findings were verified fixed. This docs-only
  post-release PR updates README status from pending-tag to released now that tag/release exist.
- **Post-release Pi clean-room verification:** a fresh Pi subagent on
  `magpie/freeai/cheaperinference/beam-contributor` verified the tagged v0.14.0 in a clean `/tmp`
  clone — **APPROVE**: tag object `e9bf6ea1ffb500079a21732a02b94272787f0a5f` peels to
  `455adee487c9c6ac2e88cab714640810a97cf1a5`, `main`/`dev` both at `455adee`, GitHub Release
  latest/non-draft/non-prerelease (published 2027-01-02T07:13:35Z); `npm ci`, build/typecheck
  clean, **138/138 tests**, **19/19 targeted**, **23/23 static** (54 markdown links,
  `docs.schemas` 4 contracts), JSON `--json --skip-commands` report `schemaVersion: 1`,
  `ok: true`, version `0.14.0`, 23 checks with no preamble; full JSON `--appimage` gate
  **34/34** (SHA-256 `2cc970a4…455884` unchanged, no temp leftovers); pack
  `freebuff-bridge-0.14.0.tgz` **62 files**, **152,360 B packed / 692,256 B unpacked** (tagged
  artifact); docs consistent and tagged artifacts unchanged. At the tag, README still read
  "release pending tag (prepared 2027-01-02)" as expected; this post-release docs-only PR updates
  README status to released now that tag/release exist. Post-release docs head remeasured pack:
  62 files, 152,433 B packed / 693,132 B unpacked.
- Details: [docs/verification/v0.14.0-mcp-output-schemas.md](../docs/verification/v0.14.0-mcp-output-schemas.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- MCP output schemas constrain successful `structuredContent`; `isError: true` results keep the
  classified error envelope or failed-turn payload and are skipped by SDK output validation.
  Output schema JSON is generated from zod at registration time and advertised via `tools/list`;
  the published `docs/*.schema.json` files cover the CLI/AppImage reports, not MCP tool outputs.
- `docs.schemas` is a metadata/strictness/presence check on the four published schema documents;
  report-vs-schema validation is done by the dependency-free tests (a documented subset
  validator: `type`/`const`/`enum`/`required`/`properties`/`additionalProperties`/`items`/
  `minimum`/`minLength`/`pattern`, not a full JSON Schema engine).
- The JSON Schema contract documents ship in the repo docs, not the npm tarball (package `files`
  unchanged). Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes
  the supplied AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific; audit fuzz/conformance tests are bounded deterministic evidence,
  not a proof. CI audits remain heuristic YAML-subset scanners (document separators, anchors,
  aliases, merge keys, explicit tags and top-level directives rejected; other unusual constructs
  outside the rejected set may go undetected; flow-style Dependabot updates rejected as
  non-block). `verify:release` is a repo-consistency gate, not a security audit; `--json` reuses
  human check detail strings on failure (may include paths), no timestamps/fixed order, validated
  against `docs/verify-release.schema.json`. CodeQL is push-only and not required on PRs; not
  published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [MCP](../docs/mcp.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.14.0 verification record](../docs/verification/v0.14.0-mcp-output-schemas.md) ·
  [v0.13.0 release notes](release-notes-v0.13.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md) · [doctor JSON Schema](../docs/doctor.schema.json) ·
  [AppImage inspect JSON Schema](../docs/appimage-inspect.schema.json) ·
  [AppImage diff JSON Schema](../docs/appimage-diff.schema.json)
