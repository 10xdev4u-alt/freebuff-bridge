# Freebuff Bridge v0.12.0 — Explicit YAML tags/directives + JSON schema contract

Released 2027-01-01 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The twelfth preview closes the last documented YAML-audit residual and publishes a checked JSON
Schema contract for the machine-readable release gate, with **no CLI/runtime behavior changes**.
Core bridge/MCP/ACP behavior, defaults, JSON schema for existing commands and Freebuff guardrails
are unchanged.

## What's new

### 1. Explicit YAML tags and directives rejected in CI audits

The workflow audits (`ci.action_pins`, `ci.workflow_triggers`, `ci.workflow_permissions`) and
`ci.dependabot` now fail closed on the remaining unmodeled YAML constructs:

- top-level YAML directives (`%YAML`, `%TAG`, etc.);
- explicit tag tokens (`!tag`, `!!str`, `!<...>`) at block key/value/sequence-item node boundaries
  and flow map/seq key/value/item boundaries.

Decoys remain valid: plain-scalar tag-like text (`echo ! important`), quoted tags
(`"!!str value"`), comments and block-scalar bodies (`!!str decoy`, `%YAML 1.2`). Regression cases
cover workflow block/flow tag values, tag-on-key, directives, dependabot tags/directives, and the
decoys above. Static checks remain **22**; the real repo passes 22/22.

### 2. Checked JSON Schema contract for `verify:release --json`

- New `docs/verify-release.schema.json` (JSON Schema draft 2020-12) describes the schemaVersion 1
  report: required `schemaVersion`/`ok`/`version`/`summary`/`checks`, strict
  `additionalProperties: false` at root/summary/check objects, `schemaVersion: const 1`, `version`
  string-or-null, non-negative integer summary counts, non-empty `name` strings, boolean `ok` and
  string `detail`.
- `docs/ci.md` links the schema from the JSON section.
- `test/release-check.test.ts` adds a dependency-free schema-shape validator that reads the checked-in
  schema and validates actual CLI `--json` reports (passing fixture, broken fixture, missing
  `package.json` → `version: null`), asserts summary invariants and rejects malformed samples
  (`schemaVersion: 2`, extra property, missing summary field, empty check name). Release-check
  suite 10 → 11; total tests 133 → **134**.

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

- **134 automated tests** (release-check 11, audit-conformance 3, audit-fuzz 2, AppImage 23,
  markdown-fuzz 2, bridge 12, report-fuzz 3, examples 3, plus remaining suites); typecheck/build
  clean.
- **`npm run --silent verify:release -- --json --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage`:**
  exit 0, stdout pure JSON (`schemaVersion: 1`, `ok: true`, version `0.12.0`), **33/33 checks**
  (22 static, 3 commands, 4 pack, 4 AppImage); 50 markdown files link-checked; pack
  `freebuff-bridge-0.12.0.tgz`: **62 files**, 146,586 bytes packed (664,992 bytes
  unpacked); real 0.0.213 inspect/diff-vs-self clean, SHA-256 `2cc970a4…455884` unchanged, no temp
  leftovers.
- **Hosted CI:** PR #182 `746dbe2` (CI `53129067506`) Node 22/24/26 green; merged dev `6a65142`
  (CI `53150682003`, CodeQL `53150682064`; analysis `2526839582` **0 results**, 0 open alerts).
  PR #183 `5458836` (CI `53150807927`) green; merged dev `0a776c0` (CI `53152878113`, CodeQL
  `53152878171`; analysis `2526896143` **0 results**, 0 open alerts). Release-prep PR and release
  PR `dev → main` gate the final head; `main` push CI + CodeQL run IDs (0 results) recorded on the
  release PR before tagging.
- **Reviews (honest):** fresh Pi subagents on
  `magpie/freeai/cheaperinference/beam-contributor` actively reviewed PR #182 (**APPROVE**:
  typecheck, 13/13 targeted, 133/133 tests, 22/22 static, tag/directive detection wired at
  block+flow boundaries, decoys handled, T17 updated, no issues) and PR #183 (**APPROVE**: schema
  constraints match report, validator meaningful with negative samples, 14/14 targeted, 134/134
  tests, docs/counts accurate). Capy paired-device delegation still timed out and Codex hit daily
  cap — no Capy/Codex verdict claimed. Release PR #186 CodeRabbit review requested changes with 2
  minor findings (implicit flow-sequence plain scalar `[foo:!bar]` misread as tag; README said
  "released" before the tag existed); both fixed in #187/PR #188 with regression tests, Pi
  reviewed the fix, and DeepSeek (`freepi/deepseek-v4.1-flash`) independently reproduced PR #185
  gates with **APPROVE**; Codex beam provider attempt failed HTTP 400 `request_rejected` (no
  Codex verdict claimed). Verification record:
  [docs/verification/v0.12.0-yaml-tags-json-schema.md](../docs/verification/v0.12.0-yaml-tags-json-schema.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the supplied
  AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific; audit fuzz/conformance tests are bounded deterministic evidence,
  not a proof.
- CI audits remain heuristic YAML-subset scanners: document separators, anchors, aliases, merge
  keys, explicit tags and top-level directives are rejected explicitly, while other unusual
  constructs outside the rejected set are not modeled and may go undetected; flow-style Dependabot
  `updates:` entries are rejected as non-block. `verify:release` is a repo-consistency gate, not a
  security audit; `--json` reuses human check detail strings on failure (may include paths) with no
  timestamps/fixed check order, and is validated against `docs/verify-release.schema.json`. CodeQL
  is push-only and not required on PRs; not published to npm.
- No Desktop backend, launch-token extraction, or Desktop `/api/*`; model/reasoning selection,
  host MCP forwarding, images/audio, tool-call cards, and session history replay remain out of
  scope; ACP v1 only.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.12.0 verification record](../docs/verification/v0.12.0-yaml-tags-json-schema.md) ·
  [v0.11.0 release notes](release-notes-v0.11.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md) · [verify:release JSON Schema](../docs/verify-release.schema.json)
