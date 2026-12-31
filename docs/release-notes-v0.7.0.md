# Freebuff Bridge v0.7.0 — Markdown diff summaries + cancel reliability

Released 2026-12-31 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The seventh preview adds a safe, CI-friendly Markdown output mode for `appimage diff` and
stabilizes the timing-sensitive cancellation test with deterministic grace-expiry coverage. Core
bridge/MCP/ACP runtime behavior, diff JSON schema, defaults and Freebuff guardrails are unchanged.

## What's new

### 1. `appimage diff --markdown` for CI summaries

`freebuff-bridge appimage diff <before> <after> --markdown` prints a GitHub-flavored Markdown
summary for job summaries, release checks, or pasted reports:

- **Result summary:** `CHANGED` / `SAME` / `FAILED`, total changes, expected count, and unexpected
  signal count.
- **Before/after table:** sanitized source, kind, identity, and `OK`/`FAILED` result for each side.
- **Notes:** for example, mixed `appdir`/`appimage` inputs.
- **Changes table:** sorted `Field | Before | After | Expected` rows (or `No changes: …`).
- **Warnings table:** level + message when either inspection reports warnings.
- **Disclaimer:** static inspection only; `expected` marks fields that commonly change per build.

Safety and behavior:

- **Markdown/HTML escaping:** every untrusted value, path, note and warning (and enum-like
  `kind`/`level` cells) goes through the existing diff sanitizers (ANSI/control/bidi stripping,
  redaction, caps), newlines/tabs collapse to spaces, and Markdown/HTML metacharacters are emitted
  as HTML entities (`|` → `&#124;`, `_` → `&#95;`, `<` → `&lt;`, backtick → `&#96;`, `&` → `&amp;`,
  etc.). Raw Markdown source can look entity-encoded for file names containing `_`/`|`, while
  rendered Markdown shows the literal characters and table/HTML injection is prevented.
- **Bare URLs render literally:** the colon in `scheme://` becomes `&#58;` and the dot in `www.`
  becomes `&#46;` with original case preserved (`WWW.` → `WWW&#46;`), so `https://…`/`www.…` in
  artifact or saved-report values cannot become autolinks in GFM.
- **No mailto autolinks:** every `@` becomes `&#64;<wbr>` (entity + static word-break element), so
  prerelease identity cells like `@codebuff/freebuff-desktop@0.7.0-beta` and email-like values such
  as `foo@1.2.3-beta` render literal `@` text and never `mailto:` links.
- **String values are quoted:** `true` prints `yes` while string `"yes"` prints `"yes"`; `null`
  prints `(absent)` while string `"(absent)"` prints `"(absent)"`; empty string prints `""`;
  numbers vs numeric strings stay distinct.
- **Whitespace/escapes are visible and injective in strings:** space renders as open-box `␣`
  (`&#9251;`), a literal `␣` as `\␣`, and a literal backslash as `\\`, so `"a  b"` vs `"a b"`,
  `"a b"` vs literal `"a␣b"`, and `x\y` vs `x\\y` remain distinguishable through Markdown/HTML
  rendering.
- **Long differences preserved:** change values keep the sanitized diff-value limits (up to 600
  characters) instead of an earlier 180-character Markdown cutoff, so differences near the end of
  valid values remain visible; side sources use the 500-character sanitized limit and identity
  fields use their sanitized limits.
- **Mutual exclusion:** `--json` and `--markdown` together are a usage error (exit 2, empty stdout,
  clear stderr).
- **Policy flags unchanged:** `--fail-on-change` / `--fail-on-signal` still print the selected
  report (text, JSON, or Markdown) and exit 3 when both sides are ok and policy triggers; failures
  or `ok: false` still exit 1 and take precedence; usage errors exit 2.
- **Inputs:** works with saved inspection-report JSON baselines, AppImages and extracted AppDirs;
  ordering matches the JSON `changes[]` array.

```sh
# Keep a lightweight baseline, then post a Markdown summary to the GitHub Actions job summary:
freebuff-bridge appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json > baseline.json
freebuff-bridge appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage --markdown >> "$GITHUB_STEP_SUMMARY"
# Gate CI and still print the Markdown report before exit 3:
freebuff-bridge appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage --markdown --fail-on-signal
```

Example excerpt:

```markdown
## Freebuff AppImage diff

**Result:** CHANGED · **Changes:** 4 total (3 expected, 1 unexpected signal)

| Side | Source | Kind | Identity | Result |
| --- | --- | --- | --- | --- |
| Before | /home/me/Downloads/Freebuff-0.0.212.AppImage | appimage | &#64;<wbr>codebuff/freebuff-desktop&#64;<wbr>0.0.212 (main: electron/main.cjs) | OK |
| After | /home/me/Downloads/Freebuff-0.0.213.AppImage | appimage | &#64;<wbr>codebuff/freebuff-desktop&#64;<wbr>0.0.213 (main: electron/main.cjs) | OK |

### Changes (4)

| Field | Before | After | Expected |
| --- | --- | --- | --- |
| appimage.sha256 | "…" | "…" | yes |
| desktop.appImageVersion | "0.0.212" | "0.0.213" | yes |
| identity.version | "0.0.212" | "0.0.213" | yes |
| markers.nativeAcpMarkers | no | yes | no |
```

Tests (AppImage suite 20 → 22; total 121): GFM table validation, hostile values (`<script>`,
`<img>`, pipes, backticks, emphasis/brackets, backslash/newline, bidi/ANSI, email, bare URLs/www,
prerelease identity `0.7.0-beta`), table column parity including injected `kind`/warning levels, no
raw controls/HTML/links/`@` leakage, boolean/null/number/string collisions, visible whitespace
runs (`a␣␣b` vs `a␣b`), spaces vs literal `␣` (`a␣b` vs `a\␣b`), single vs double backslash,
case-only `WWW.`/`www.` changes, email-like value neutralization, long differing suffix
preservation, no-change/SAME, failed inspection exit 1 with FAILED Markdown, saved-report baseline
with policy exit 3, and `--json --markdown` usage error. GitHub GFM render check: **0 anchors, 0 raw
`<script>`**, literal URLs/quotes/emails/prerelease versions, distinct whitespace/marker/backslash
cells, 14 rows across 4 tables. Release-PR #124 review findings (three rounds: CodeRabbit +
reviewer comments on enum escaping, type collisions, truncation, bare URLs, visible whitespace,
`WWW.` case, `@` mailto autolinks, literal `␣` collision) were all fixed in #125/PR #126,
#127/PR #128 and #129/PR #130.

### 2. Cancellation test stabilization and grace-expiry coverage (#118)

- The pre-existing `cancelTurn` bridge test overrode `cancelGraceMs` to 250 ms, which flaked once on
  hosted Node 24 (PR #117 run `52913578383`: `'exited' !== 'ready'`) when CI scheduling delayed the
  fake CLI's ready screen past 250 ms and the bridge fell back to terminating the PTY (session
  `exited` by design).
- The ready-path test grace is now 1 s; a new fake `ignore-cancel` scenario plus deterministic test
  covers grace expiry: `cancelled` result/code, session status `exited` after terminate fallback,
  `cancelSession(..., { close: true })` succeeds/removes the session, and subsequent calls reject
  `session_not_found`. Bridge suite 11 → 12 tests; no production code changed.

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
node dist/cli.js appimage diff baseline.json ~/Downloads/Freebuff-0.0.214.AppImage --markdown --fail-on-signal
```

Maintainers: follow [docs/runbooks/release.md](../docs/runbooks/release.md) and run
`npm run verify:release -- --appimage <path>` before a release PR.

## Verification at release

- **121 automated tests** (118 + 1 grace-expiry bridge test + 2 Markdown formatter tests; AppImage
  suite 22, bridge 12, release-check 6, fuzz 3, examples 3); typecheck/build clean.
  `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` →
  exit 0, **31 pass / 0 fail** (20 static, 3 commands, 4 pack, 4 AppImage); 40 markdown files
  link-checked. Pack `freebuff-bridge-0.7.0.tgz`: **62 files**, 128,116 bytes packed (567,073 bytes unpacked); no `src/`,
  `test/`, or `node_modules/`.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self exit 0 (`changed:false`), SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers; real `appimage diff <same> --markdown` prints
  `## Freebuff AppImage diff`, `Result: SAME`, `No changes…`; `--json --markdown` exits 2 with the
  mutual-exclusion error and empty stdout.
- **Cancellation readiness:** `npx tsx --test test/bridge.test.ts` 12/12 and 10/10 repeated runs
  green locally; grace-expiry fallback covered deterministically.
- **Hosted CI:** required `Node 22`/`Node 24`/`Node 26` green on PRs #120 (`47d53d4`), #121
  (`3d1a575`), #123 (`ae7d744`), #126 (`5c1af53`, CI `52934667880`), #128 (`31ec3c3`, CI
  `52943844728`) and #130 (`dac131a`, CI `52990183872`); `dev` pushes `56f5d65` (CI
  `52921378892`, CodeQL `52921378880`), `45786ce` (CI `52924851404`, CodeQL `52924851433`),
  `dec837e` (CI `52927055414`, CodeQL `52927055433`), `f5fa722` (CI `52936116031`, CodeQL
  `52936116027`) and `eb573f7` (CI `52948999537`, CodeQL `52948999530`) green. PR #130
  merge-commit checks and release PR #124 final head/main push run IDs are recorded on PR #124
  before tagging; CodeQL analyses 0 results.
- **Review follow-up (PR #124):** round 1 — CodeRabbit (3 minor: string/primitive collision,
  180-char truncation of differing values, bare URL autolinks) and reviewer comments (escape
  `side.kind` and `warning.level`) fixed in #125/PR #126; round 2 — CodeRabbit (3 minor: visible
  whitespace differences, preserve `www.` case, identity `@` mailto autolinks with prerelease
  versions) fixed in #127/PR #128; round 3 — CodeRabbit (1 minor: literal `␣` vs space collision)
  fixed in #129/PR #130 with injective encoding (space→`␣`, literal `␣`→`\␣`, backslash→`\\`).
  Tests/AppImage suite remain 22; GitHub GFM renderer check produced 0 anchors / 0 raw `<script>`
  with literal URLs/quotes/emails and distinct whitespace/marker/backslash cells. No Capy verdict
  for follow-ups (delegations timed out).
- **Capy availability (honest):** paired-device doctor reported API/device/linked folders OK, but
  Capy review delegations for PR #117 (round 3), #120, #121, #126, #128 and #130 timed out — **no
  Capy verdict is claimed for v0.7.0 PRs**.
- **Pi / Codex availability (honest):** Pi provider auth failed twice (`401`, no Nous Portal
  access token); Codex hit its per-user daily cap (`$0.50`). No Pi/Codex verdict is claimed;
  verification is lead-run with hosted CI:
  [docs/verification/v0.7.0-markdown-diff-cancel.md](../docs/verification/v0.7.0-markdown-diff-cancel.md).

## Known limits

- **No live signed-in Freebuff turn or Freebuff Desktop launch** is recorded (unchanged).
- **Static inspect/diff** are not a sandbox or signature verifier; extraction executes the
  AppImage runtime (`--app-dir`/VM for hostile files); saved reports are untrusted static data that
  can fake values but never execute code; markers can be spoofed/renamed.
- **Markdown output is GFM-specific and entity-escaped**; raw Markdown source may contain numeric/
  named entities for Markdown/HTML metacharacters (rendered output shows literal text). Custom
  Markdown renderers may display entities differently; values are length-capped substrings of
  sanitized diff values.
- **Workflow pin audit** remains a heuristic YAML subset scanner (anchors, aliases, merge keys and
  unusual YAML constructs not modeled), not a complete CI security audit; CodeQL is push-only and
  not a required PR check; fuzz tests are bounded deterministic evidence (~284 generated cases).
- **No Capy/Pi/Codex verdict for v0.7.0 PRs:** Capy delegations timed out, Pi auth failed twice,
  Codex hit its daily cap; records are labeled lead-run + hosted CI.
- Not published to npm; no Desktop backend, no launch-token extraction, no Desktop `/api/*` calls.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [CI + verify:release](../docs/ci.md) · [Threat-model addendum §7](../docs/security/threat-model-addendum-appimage.md) ·
  [v0.7.0 verification record](../docs/verification/v0.7.0-markdown-diff-cancel.md) ·
  [v0.6.0 release notes](release-notes-v0.6.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md)
