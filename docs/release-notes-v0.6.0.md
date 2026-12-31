# Freebuff Bridge v0.6.0 — CI pin audit + fuzz tests + threat-model extension

Released 2026-12-31 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The sixth preview is a hardening release with **no CLI/runtime behavior changes**: `verify:release`
now audits workflow action pins and triggers, the saved-report parser/diff have deterministic fuzz
tests, example MCP/ACP configs are validated in CI, and the AppImage threat-model addendum is
extended through v0.5.0. Defaults, JSON schema, and Freebuff guardrails are unchanged.

## What's new

### 1. Workflow pin/trigger audit in `npm run verify:release`

Two new static checks in `src/release-check.ts`:

- **`ci.action_pins`** — audits `.github/workflows/*.yml|*.yaml` `uses:` entries with a
  context-aware YAML subset scanner (`src/workflow-audit.ts`): comments and block-scalar script
  bodies are ignored using the scalar's actual content boundary; `uses` keys are audited only in
  step and reusable-workflow job mappings (data keys in `env`/`with` are ignored); quoted keys and
  single/multi-line flow mappings are parsed with YAML scalar-boundary quote detection (apostrophes
  in plain scalars such as `Don't` do not hide later fields); continued scalar values,
  same-indent step sequences and next-line flow collections for `jobs:`, job values and `steps:`
  are resolved (unscanned flow collections add a pin issue); version comments stay attached to
  their own action entry.
  - External actions must be pinned to a **full 40-hex lowercase commit SHA** with a version
    comment matching `# vX.Y.Z` (three numeric components + token boundary; `# v7` / `# v7.0` /
    `# v7.0.1x` fail). Local `./` actions are allowed.
  - `docker://` actions must be digest-pinned as `@sha256:<64 lowercase hex>`; valid digest pins
    are accepted and counted, missing/invalid digests fail.
  - Flags unpinned tags/branches, short SHAs, missing/incomplete version comments, malformed refs,
    and missing workflow/uses entries.
- **`ci.workflow_triggers`** — rejects `pull_request_target` in the top-level `on` value forms:
  scalar or quoted scalar (same line or starting on the next line), flow/block sequence (including
  multiline flow sequences and zero-indented block sequences), flow/block mapping, and quoted
  trigger keys.

Current repo result: **5 action uses pinned to SHAs in 2 workflows** (`ci.yml`: checkout v7.0.1 +
setup-node v7.2.0; `codeql.yml`: checkout v7.0.1 + codeql-action init/analyze v4.39.7), no
`pull_request_target`. Static checks go from 18 to 20; the full `verify:release` gate goes from 29
to **31 checks**. Regression tests cover pinned tags, short SHAs, incomplete version comments,
quoted pins, flow mappings, digest-pinned/malformed docker actions, block-scalar decoys/sibling
keys, brace/apostrophe plain-scalar decoys, continued values, env/with false positives, per-action
comment attribution, same-indent steps, second-job continuation, next-line flow collections,
zero-indented/multiline/next-line triggers, local actions, and forbidden/allowed trigger forms
(release-check suite 5 → 6 tests).

### 2. Deterministic report-parser/diff fuzz tests

`test/report-fuzz.test.ts` (seeded mulberry32 PRNGs, no new dependencies, **~0.09–0.15 s**
test-body runtime depending on load — under #104's `<300 ms` budget):

- **140 mutated saved reports** (missing/wrong-typed fields, bad markers/hashes/sizes,
  resources/warnings near/over limits, buildInfo deep/arrays/sensitive/obfuscated prototype/raw
  strings, controls/bidi/unicode): `parseInspectReportJson` must either return a validated bounded
  sanitized report (`ok` boolean, `kind`, 9 boolean markers, arrays within limits, finite
  non-negative sizes, lowercase 64-hex hashes, null-proto buildInfo, no raw controls/prototype
  keys, `ok:true` never with error warnings) or throw `BridgeError('invalid_input')` — any raw
  TypeError/RangeError fails the test. Accepted reports self-diff to unchanged.
- **120 random malformed JSON strings**: only `BridgeError('invalid_input')`; no raw control chars
  echoed in the message (generic parse error).
- **24 varied schema-valid report pairs** generated directly from 10 hostile reports (identity,
  desktop, buildInfo, resource paths, warnings; controls/bidi/zero-width/sensitive/secret-shaped
  values): `diffAppImageReports` keeps `kind: 'appimage_diff'`, `ok = a.ok && b.ok`,
  `changed === changes.length > 0`, sorted paths, boolean `expected`, `before !== after`, and no
  raw control/bidi or secret-shaped values in diff text/JSON. Coverage assertions require
  resource, warning, buildInfo and identity/desktop changes to be exercised.

### 3. Example config validation tests

`test/examples.test.ts` (3 tests, ~0.01 s test-body runtime, no new deps):

- Parses `claude-mcp.json` and `zed-agent-servers.json` and checks `freebuff-bridge` entries
  (`mcp` / `acp` args, command/env placeholders); parses `opencode-mcp.jsonc` (full-line comments
  + trailing commas handled) and checks the local mcp entry.
- Parses `codex-config.toml` with a dependency-free TOML subset parser (tables, keys, basic
  strings with validated TOML escapes, arrays, booleans, decimal ints without leading zeros;
  rejects invalid syntax, duplicate tables/keys, key/table and ancestor-key conflicts), then
  asserts `command`/`args`/timeouts stay under `[mcp_servers.freebuff-bridge]` and env values
  under `[mcp_servers.freebuff-bridge.env]` (no `trust-agents`); parser negative cases are covered
  by a dedicated test.
- Ensures all example configs/docs exist, use `/absolute/path/to/` placeholders (no `/home/` or
  `/Users/`), contain no secret-shaped values (`ghp_`, `github_pat_`, `sk-`, Bearer, JWT-like),
  and `examples/README.md` references every config file.

### 4. Threat-model addendum extension

[docs/security/threat-model-addendum-appimage.md](../docs/security/threat-model-addendum-appimage.md)
adds **§7** (v0.3.0–v0.6.0; references renumbered §8):

- Assets/trust boundaries for saved-report JSON, diff output, CI gate semantics, CI/release config
  and maintainer checkout.
- Threats **T10–T19** with controls/residuals: report-file DoS/TOCTOU (1 MiB bounded open/read, raw
  4096/512 limits, array/depth caps), prototype pollution/key collision (sanitize-first, zero-width
  keys, distinct sanitized collisions first-wins, exact JSON duplicates last-wins per `JSON.parse`,
  null-proto), sensitive buildInfo key `[redacted]` + parse-error non-disclosure, report
  spoofing/overclaim, `.json` routing side effects, exit-code precedence 2→1→3→0,
  control/ANSI/bidi sanitization, CI supply chain (action pins/triggers, push-only CodeQL v4.39.7,
  read-only perms, Dependabot dev), release-script limits (script itself makes no direct network
  or git calls; `--appimage` executes the unrestricted AppImage runtime), parser exception/depth
  limits + deterministic fuzz evidence.
- Review register **R1–R12** (lead #90/#92/#99, Capy active red-team in `/tmp/fb-capy-v050` #90,
  CodeRabbit #80/#98/#113) and review history/residuals/update trigger. R10–R12 record the three
  rounds of #113 release-PR triage fixed in #114/PR #115, PR #116 and PR #117.
- **Capy active review**: approve — accurate against code/docs, no overclaims/missing threats/wrong
  citations; four non-blocking documentation nits applied on PR #111; release-prep PR #112 reviewed
  with two doc nits applied and re-checked approve; PR #115 approved after round-1 CodeRabbit fixes;
  PR #116 round-2 review **approve**, no blocking findings; PR #117 round-3 review timed out twice
  on the paired device, so no Capy verdict is claimed for round 3 (Capy did not independently review
  #103–#105 code).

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

- **118 automated tests** (111 + 3 fuzz + 2 original examples + 1 structured TOML test + 1 workflow
  edge-case test; AppImage suite 20, release-check 6, fuzz 3, examples 3); typecheck/build clean.
  `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` →
  exit 0, **31 pass / 0 fail** (20 static, 3 commands, 4 pack, 4 AppImage), 38 markdown files
  link-checked. Pack `freebuff-bridge-0.6.0.tgz`: **62 files**, 123,281 bytes packed (550,679 bytes unpacked), includes
  `dist/release-check.*` and `dist/workflow-audit.*`; no `src/`, `test/`, or `node_modules/`.
- **Fuzz runtime (#104 budget `<300 ms`):** test bodies total **~0.09–0.15 s** locally (Node 26,
  isolated vs full-suite load) counting 140 mutated reports, 120 malformed strings and 24 varied
  report pairs; deterministic seeds unchanged.
- **Workflow pin audit:** `ci.action_pins` — 5 action uses pinned to SHAs in 2 workflows;
  `ci.workflow_triggers` — no `pull_request_target`.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self clean, SHA-256 `2cc970a4…455884` unchanged,
  no temp leftovers; baseline roundtrip report-vs-AppImage exit 0 (`ok:true`, `changed:false`,
  single extraction).
- **Hosted CI:** required `Node 22`/`Node 24`/`Node 26` green on PRs #108 (`10f7341`), #109
  (`f35016e`), #110 (`5e850b3`), #111 (`9f2f351`), release-prep PR #112 (`92de381`), PR #115
  (`083875d`), PR #116 (final head `6c587af` CI `52910797128`; a transient Node 24
  `bridge.test.ts:92` timing failure passed on rerun) and PR #117 (head checks recorded on PR #113);
  `dev` pushes `55385ae` (CI `52886427618`, CodeQL `52886427590`), `44488ae` (CI `52887133121`,
  CodeQL `52887133138`), `ee4719d` (CI `52887872784`, CodeQL `52887872732`), `0bb6938` (CI
  `52888703569`, CodeQL `52888703563`), `a3961ec` (CI `52891739384`, CodeQL `52891739360`),
  `02dc7e3` (CI `52900315315`, CodeQL `52900315394`) and PR #116 merge commit `64c3eed` (CI
  `52910979625`, CodeQL `52910979699`) are green. Release PR #113's final head checks and the
  post-merge `main` push CI + CodeQL run IDs are recorded on PR #113 before tagging; CodeQL
  analyses 0 results.
- **CodeRabbit release-PR review (#113), three rounds:** round 1 (10 minor inline + 1 nitpick + #104
  runtime warning) fixed in #114/PR #115; round 2 (7 minor inline + 1 doc minor: action-mapping
  context, per-action comments, continued scalars, block-scalar boundary, brace-in-plain-scalar,
  TOML malformed cases, pending-check wording, trigger-audit scope) fixed in PR #116; round 3
  (same-indent steps, next-line trigger values, YAML scalar-boundary quotes/apostrophes, next-line
  flow collections, recorded merge-commit run IDs) fixed in PR #117. OpenGrep `.exec` finding was a
  false positive (`RegExp.exec`, not `child_process`).
- **Capy active reviews (workspace `/tmp/fb-capy-v050`):** v0.5.0 re-check `8674564` — approve, no
  remaining findings; threat-model PR #111 `9f2f351` — **approve**, four doc nits applied;
  release-prep PR #112 `85d71ee` — **approve** after two doc nits applied; PR #115 `083875d` —
  **approve** after round-1 fixes; PR #116 round-2 review **approve**, no blocking findings; PR #117
  round-3 review timed out twice on the paired device — **no Capy verdict claimed for round 3**
  (Capy did not independently review #103–#105 code).
- **Pi / Codex availability (honest):** Pi provider auth failed twice (`401`, no Nous Portal
  access token); Codex hit its per-user daily cap (`$0.50`, resets UTC midnight). No Pi verdict is
  claimed; lead-run verification record:
  [docs/verification/v0.6.0-ci-fuzz-threat-model.md](../docs/verification/v0.6.0-ci-fuzz-threat-model.md).

## Known limits

- **No live signed-in Freebuff turn or Freebuff Desktop launch** is recorded (unchanged).
- **Static inspect/diff** remain not a sandbox or signature verifier; extraction executes the
  AppImage runtime (`--app-dir`/VM for hostile files); saved reports are untrusted static data that
  can fake values but never execute code; markers can be spoofed/renamed.
- **Fuzz tests are bounded deterministic evidence**, not a proof; workflow pin audit is a heuristic
  YAML subset scanner (not a full YAML/CI security parser; anchors, aliases, merge keys and unusual
  YAML constructs are not modeled) and not a complete CI security audit; CodeQL is push-only and not
  required on PRs.
- **Pi verdict unavailable** (auth 401 twice); Codex daily cap; Capy active reviews cover v0.5.0
  fixes, the threat-model extension, release-prep docs and PRs #115–#116 — round-3 PR #117 review
  timed out, and Capy did not review #103–#105 code.
- Not published to npm; no Desktop backend, no launch-token extraction, no Desktop `/api/*` calls.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [Release runbook](../docs/runbooks/release.md) · [CI + verify:release](../docs/ci.md) ·
  [Threat-model addendum §7](../docs/security/threat-model-addendum-appimage.md) ·
  [v0.6.0 verification record](../docs/verification/v0.6.0-ci-fuzz-threat-model.md) ·
  [v0.5.0 release notes](release-notes-v0.5.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md)
