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

- **`ci.action_pins`** — scans `.github/workflows/*.yml|*.yaml` `uses:` lines. Every external action
  must be pinned to a **full 40-hex lowercase commit SHA** with a version comment (`# vX.Y.Z`);
  local `./` actions are allowed; `docker://` actions require digest pinning (none currently).
  Flags unpinned tags/branches, short SHAs, missing version comments, malformed refs, and
  missing workflow/uses entries.
- **`ci.workflow_triggers`** — rejects `pull_request_target` triggers (dangerous with write tokens
  or secrets).

Current repo result: **5 action uses pinned to SHAs in 2 workflows** (`ci.yml`: checkout v7.0.1 +
setup-node v7.2.0; `codeql.yml`: checkout v7.0.1 + codeql-action init/analyze v4.39.7), no
`pull_request_target`. Static checks go from 18 to 20; the full `verify:release` gate goes from 29
to **31 checks**. Regression tests cover pinned tags, short SHAs, missing comments, quoted pins,
local actions, and forbidden triggers.

### 2. Deterministic report-parser/diff fuzz tests

`test/report-fuzz.test.ts` (seeded mulberry32 PRNG, no new dependencies, ~0.36 s):

- **220 mutated saved reports** (missing/wrong-typed fields, bad markers/hashes/sizes,
  resources/warnings near/over limits, buildInfo deep/arrays/sensitive/obfuscated prototype/raw
  strings, controls/bidi/unicode): `parseInspectReportJson` must either return a validated bounded
  sanitized report (`ok` boolean, `kind`, 9 boolean markers, arrays within limits, finite
  non-negative sizes, lowercase 64-hex hashes, null-proto buildInfo, no raw controls/prototype
  keys, `ok:true` never with error warnings) or throw `BridgeError('invalid_input')` — any raw
  TypeError/RangeError fails the test. Accepted reports self-diff to unchanged.
- **160 random malformed JSON strings**: only `BridgeError('invalid_input')`; no raw control chars
  echoed in the message (generic parse error).
- **60 random report pairs**: `diffAppImageReports` keeps `kind: 'appimage_diff'`,
  `ok = a.ok && b.ok`, `changed === changes.length > 0`, sorted paths, boolean `expected`,
  `before !== after`, and no raw control/bidi chars in diff text/JSON.

### 3. Example config validation tests

`test/examples.test.ts` (2 tests, ~0.31 s, no new deps):

- Parses `claude-mcp.json` and `zed-agent-servers.json` and checks `freebuff-bridge` entries
  (`mcp` / `acp` args, command/env placeholders); parses `opencode-mcp.jsonc` (full-line comments
  + trailing commas handled) and checks the local mcp entry; structure-checks
  `codex-config.toml` (`[mcp_servers.freebuff-bridge]` + `.env`, command/args/cwd/env, no
  `trust-agents`).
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
  keys, duplicate first-wins, null-proto), sensitive buildInfo key `[redacted]` + parse-error
  non-disclosure, report spoofing/overclaim, `.json` routing side effects, exit-code precedence
  2→1→3→0, control/ANSI/bidi sanitization, CI supply chain (action pins/triggers, push-only CodeQL
  v4.39.7, read-only perms, Dependabot dev), release-script limits, parser exception/depth limits +
  deterministic fuzz evidence.
- Review register **R1–R9** (lead #90/#92/#99, Capy active red-team in `/tmp/fb-capy-v050` #90,
  CodeRabbit #80/#98) and review history/residuals/update trigger.
- **Capy active review**: approve — accurate against code/docs, no overclaims/missing threats/wrong
  citations; four non-blocking documentation nits applied.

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

- **116 automated tests** (111 + 3 fuzz + 2 examples; AppImage suite 20, release-check 5, fuzz 3,
  examples 2); typecheck/build clean. `npm run verify:release -- --appimage
  ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit 0, **31 pass / 0 fail** (20 static, 3
  commands, 4 pack, 4 AppImage), 38 markdown files link-checked. Pack `freebuff-bridge-0.6.0.tgz`:
  **59 files**, 112,125 bytes packed (482,967 bytes unpacked), includes `dist/release-check.*`; no
  `src/`, `test/`, or `node_modules/`.
- **Workflow pin audit:** `ci.action_pins` — 5 action uses pinned to SHAs in 2 workflows;
  `ci.workflow_triggers` — no `pull_request_target`.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self clean, SHA-256 `2cc970a4…455884` unchanged,
  no temp leftovers; baseline roundtrip report-vs-AppImage exit 0 (`ok:true`, `changed:false`,
  single extraction).
- **Hosted CI:** required `Node 22`/`Node 24`/`Node 26` green on PRs #108 (`10f7341`), #109
  (`f35016e`), #110 (`5e850b3`), #111 (`9f2f351`) and release-prep PR #112 (`92de381`); the release
  PR `dev → main` gates the final head; `dev`
  pushes `55385ae`, `44488ae`, `ee4719d` (CI `52887872784`, CodeQL `52887872732`), `0bb6938` (CI
  `52888703569`, CodeQL `52888703563`) and later runs green; CodeQL analyses 0 results.
- **Capy active reviews (workspace `/tmp/fb-capy-v050`):** v0.5.0 re-check `8674564` — approve, no
  remaining findings; threat-model PR #111 `9f2f351` — **approve**, four doc nits applied; branch
  tests 116/116.
- **Pi / Codex availability (honest):** Pi provider auth failed twice (`401`, no Nous Portal
  access token); Codex hit its per-user daily cap (`$0.50`, resets UTC midnight). No Pi verdict is
  claimed; lead-run verification record:
  [docs/verification/v0.6.0-ci-fuzz-threat-model.md](../docs/verification/v0.6.0-ci-fuzz-threat-model.md).

## Known limits

- **No live signed-in Freebuff turn or Freebuff Desktop launch** is recorded (unchanged).
- **Static inspect/diff** remain not a sandbox or signature verifier; extraction executes the
  AppImage runtime (`--app-dir`/VM for hostile files); saved reports are untrusted static data that
  can fake values but never execute code; markers can be spoofed/renamed.
- **Fuzz tests are bounded deterministic evidence**, not a proof; workflow pin audit is a static
  check, not a complete CI security audit; CodeQL is push-only and not required on PRs.
- **Pi verdict unavailable** (auth 401 twice); Codex daily cap; Capy active reviews cover v0.5.0
  fixes and the threat-model extension.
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
