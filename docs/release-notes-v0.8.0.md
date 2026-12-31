# Freebuff Bridge v0.8.0 — Markdown inspect summaries

Released 2026-12-31 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

The eighth preview adds `appimage inspect --markdown`, a safe GitHub-flavored Markdown report for CI
job summaries and release notes, as a companion to `appimage diff --markdown`. Core bridge/MCP/ACP
runtime behavior, JSON schema, defaults and Freebuff guardrails are unchanged.

## What's new

### `appimage inspect --markdown`

`freebuff-bridge appimage inspect <AppImage|AppDir> --markdown` prints:

- heading and `**Result:** OK|FAILED · **Kind:** … · **Warnings:** N · **Markers:** M/9 present`;
- a `Field | Value` table: Source, Kind, Result, Identity, Desktop, AppImage info (when present),
  `app.asar`, `orchestrator.js`, Build info JSON and Extracted path (with `--keep-extracted`);
- a 9-row **Markers** table (static substring checks, yes/no);
- a **Resources** table capped at 100 rows with a `… and N more resources (see --json)` note;
- a **Warnings** table when present and the static-inspection disclaimer.

Safety: reuses the hardened Markdown helpers from `appimage diff --markdown` — diff/input sanitizers
(ANSI/control/bidi stripping, redaction, caps), newline/tab collapse, HTML entities for Markdown/HTML
metacharacters on every untrusted field, URL/`www.` neutralization with original case preserved
(`https&#58;//`, `WWW&#46;`), `@` → `&#64;<wbr>` so identity cells and email-like values render
literal `@` without GFM `mailto:` autolinks (verified with GitHub's GFM renderer: no anchors, no
raw HTML), and capped cells. `--markdown` is mutually exclusive with `--json` (usage error exit 2,
empty stdout); `--keep-extracted` and `--app-dir` work as before, and existing text/JSON output is
unchanged.

```sh
node dist/cli.js appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --markdown >> "$GITHUB_STEP_SUMMARY"
# or after `npm link`: freebuff-bridge appimage inspect <path> --markdown >> "$GITHUB_STEP_SUMMARY"
```

Tests (AppImage suite 22 → 23; total 122): hostile inspect report (URLs/`www.`, prerelease identity,
`<script>`, pipes/backticks/newline/bidi, sensitive KV in buildInfo, hostile resource/warning)
asserting entity escapes, no raw HTML/URLs/`@`/controls/leaked secret, table column parity across
Field/Markers/Resources/Warnings; CLI `--markdown` output and `--json --markdown` exit 2.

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

- **122 automated tests** (121 + 1 inspect Markdown formatter test; AppImage 23, bridge 12,
  release-check 6, fuzz 3, examples 3); typecheck/build clean.
  `npm run verify:release -- --appimage ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage` → exit 0,
  **31 pass / 0 fail** (20 static, 3 commands, 4 pack, 4 AppImage); 40 markdown files link-checked.
  Pack `freebuff-bridge-0.8.0.tgz`: **62 files**, 130,384 bytes packed (580,059 bytes unpacked); no `src/`, `test/`, or
  `node_modules/`.
- **Real 0.0.213 checks:** inspect exit 0 + diff-vs-self exit 0 (`changed:false`), SHA-256
  `2cc970a4…455884` unchanged, no temp leftovers; real `appimage inspect <0.0.213> --markdown`
  prints safe Field/Markers/Resources tables with `&#64;<wbr>` identity and URL entities;
  `--json --markdown` exits 2 with empty stdout and mutual-exclusion error.
- **Hosted CI:** PR #132 (`666439e`, CI `52998181554`) Node 22/24/26 green; `dev` merge `f61c0f4`
  (CI `52998552459`, CodeQL `52998552492`) green. Release-prep PR and release PR `dev → main` gate
  final head; `main` push CI + CodeQL run IDs (0 results) recorded on the release PR before tagging.
- **Availability (honest):** v0.8.0 PR #132 had lead review only; Capy delegation timed out (doctor
  OK), Pi auth failed twice (401), Codex hit daily cap — no Capy/Pi/Codex verdict is claimed for
  v0.8.0. v0.7.0 release PR #124 was CodeRabbit-APPROVED after three rounds of fixes.
  Verification record: [docs/verification/v0.8.0-markdown-inspect.md](../docs/verification/v0.8.0-markdown-inspect.md).

## Post-release independent verification (2026-12-31)

After the Pi provider was fixed and refreshed to `magpie/freeai/cheaperinference/beam-contributor`, a
fresh Pi subagent independently verified the released v0.8.0 in a clean `/tmp` clone — **APPROVE**:

- tag `v0.8.0^{}` → `bc5fdca…`, `main`/`dev` both `bc5fdca…`, GitHub Release exists;
- `npm ci --ignore-scripts --no-audit --no-fund`, typecheck clean, **122/122 tests**, **20/20**
  static `verify:release -- --skip-commands` (42 markdown links);
- AppImage suite **23/23**, manual `appimage inspect <dir> --markdown` safe GFM, `--json --markdown`
  exit 2 with empty stdout, pack 130,384 B packed / 580,059 B unpacked matching docs;
- one cosmetic README wording discrepancy found ("dev integrates the next preview" while dev ==
  main) and fixed on `dev` in #138/PR #139; tagged artifacts/release unchanged.

Details: [docs/verification/v0.8.0-markdown-inspect.md](../docs/verification/v0.8.0-markdown-inspect.md).

## Known limits

- No live signed-in Freebuff turn or Freebuff Desktop launch was run; no Windows/macOS run.
- Static inspect/diff are not a sandbox or signature verifier; `--appimage` executes the supplied
  AppImage runtime without sandbox/network isolation; `--app-dir` avoids execution.
- Markdown output is GFM-specific and entity/tag-encoded; raw source shows `&#…;`/`<wbr>`/`␣`
  markers, rendered output shows literal text; custom renderers may differ.
- Workflow pin audit remains a heuristic YAML subset scanner; CodeQL is push-only and not required
  on PRs; not published to npm; no Desktop backend, launch-token extraction, or Desktop `/api/*`.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope; ACP v1 only.

## Documentation

- [README](../README.md) · [AppImage inspector & diff](../docs/appimage.md) ·
  [CLI reference](../docs/cli.md) · [Release runbook](../docs/runbooks/release.md) ·
  [v0.8.0 verification record](../docs/verification/v0.8.0-markdown-inspect.md) ·
  [v0.7.0 release notes](release-notes-v0.7.0.md) · [Changelog](../CHANGELOG.md) ·
  [Team](../TEAM.md)
