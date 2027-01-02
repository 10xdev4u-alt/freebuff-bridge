# AppImage inspector

`freebuff-bridge appimage inspect` is an offline, read-only static inspector for official Freebuff
Desktop AppImages. It answers "what is inside this AppImage, which versions/hashes does it carry,
and which API-guard / MCP / ACP markers does its orchestrator bundle contain?" without starting the
Electron app, signing in, or calling Freebuff services.

```sh
freebuff-bridge appimage inspect <AppImage|AppDir> [--json | --markdown] [--keep-extracted]
freebuff-bridge appimage inspect --app-dir <extracted-dir> [--json | --markdown]
freebuff-bridge appimage diff <before> <after> [--json | --markdown] [--fail-on-change] [--fail-on-signal]
```

The commands are intended for release verification, change tracking between Desktop versions, and
research reproducibility (see [docs/research/appimage-0.0.213.md](research/appimage-0.0.213.md) and
[docs/research/appimage-change-tracking.md](research/appimage-change-tracking.md)).
They do **not** add a Desktop backend to the bridge and do not extract launch tokens.

## Safety model

| Input | What runs | What is read |
| --- | --- | --- |
| AppImage file | The AppImage's native runtime with `--appimage-extract` (and best-effort `--appimage-version`) inside a private `0700` temp dir. The Electron binary, bundled Bun/Node, and orchestrator are **never executed**. | Extracted `squashfs-root` files only. |
| Extracted AppDir (`--app-dir` or a directory argument) | Nothing is executed. | Known files inside the AppDir (`resources/app.asar`, orchestrator bundle, `.desktop`, known resources). |

- If the input file has no execute bit, a copy is made inside the temp dir and chmodded; the
  inspected original is never modified.
- Extraction is bounded by a timeout (default 90 s, min 1 s via API) and 8 MB stdout/stderr capture.
  The helper runs with its own process group and a **minimal environment** (`PATH`, `HOME`/`TMPDIR`
  pointed at the temp dir, `LANG`; never the caller's env or secrets). On timeout it receives
  SIGTERM, then SIGKILL after a short grace period; the whole process group is killed after exit so
  background grandchildren cannot survive.
- The extracted tree must stay within **100,000 entries / 4 GiB** (checked before inspection); larger
  trees are rejected and removed. The temp dir is removed on success, failure, and timeout.
  `--keep-extracted` leaves it in place and prints the `squashfs-root` path.
- No shell is used (`spawn` with literal arguments), no network calls are made, no environment
  secrets are printed, no `~/.config`/`~/.freebuff`/Desktop userData files are read, and no launch
  tokens or `/api/*` endpoints are touched.
- AppDir reads stay inside the AppDir after realpath resolution (symlinks escaping the root are
  ignored), cap untrusted text fields, strip ANSI/control/bidi characters from values shown in text
  output, and bound hashing/reading: AppImage ≤ 2 GiB, `app.asar` ≤ 512 MiB, asar header ≤ 64 MiB,
  `package.json` ≤ 16 MiB, `orchestrator.js` ≤ 256 MiB, desktop file ≤ 64 KiB, marker scan ≤ first
  64 MiB of `orchestrator.js` (hash covers the whole file).
- Trust note: extracting a file runs the AppImage's native runtime. Only inspect AppImages you trust,
  or extract in a throwaway VM/container; use `--app-dir` when you want zero execution. Static
  inspection is not a sandbox or a security certification.

## What it reports

| Field | Meaning |
| --- | --- |
| `kind` / `source` | `appimage` for an extracted file, `appdir` for a directory; input path passed through redaction (ordinary paths print verbatim; token/email-shaped values may be masked). |
| `appimage` | File size, SHA-256, ELF header yes/no, AppImage type-2 magic (`AI\x02`) yes/no, runtime version if `--appimage-version` answered. |
| `desktop` | `Name`, `Exec`, `X-AppImage-Version` from `freebuff.desktop` when present. |
| `identity` | `name`, `version`, `main` parsed from `package.json` stored inside `resources/app.asar` (read directly from the asar header; nothing is unpacked to disk). |
| `hashes` / `sizes` | SHA-256 and byte size for `resources/app.asar` and `resources/orchestrator/orchestrator.js`. |
| `markers` | Boolean static substring checks in `orchestrator.js` (see below). |
| `buildInfo` | Redacted `resources/orchestrator/build-info.json` if present. |
| `resources` | Presence/size of known bundled files (`bun`, `node`, `git`, `electron-updater.cjs`, loader/bundle, wasm dir entry count). |
| `warnings` | `warn` or `error` entries; `error` makes `ok: false` and the CLI exit 1. |
| `extractedDir` | Present only with `--keep-extracted` for file input. |

### Marker definitions

| Marker | Substring check(s) in `orchestrator.js` |
| --- | --- |
| `healthzRoute` | `/healthz` |
| `launchTokenHeader` | `x-freebuff-launch-id` |
| `apiLaunchTokenGuard` | `requiresLaunchToken` and `checkApiRequest` |
| `orchestratorReadyLine` | `[orchestrator-ready]` |
| `legacyLaunchIdEnvRead` | `FREEBUFF_LAUNCH_ID` |
| `localMcpBridge` | `LocalMcpBridge` |
| `harnessMcpServer` | `startFreebuffMcpServer` or `harness/mcp-server.ts` |
| `mcpConsentBridge` | `FREEBUFF_MCP_CONSENT_PORT` or `mcp-consent.ts` |
| `nativeAcpMarkers` | `agent-client-protocol` or `--acp` |

Markers are **string presence checks, not proof of behavior or security**. A build can rename,
minify, remove, or fake strings; `session/prompt`/`session/new` also appear in client-side harness
code, so they are deliberately not used as native-ACP markers. Runtime behavior still needs a live
signed-in verification (see [runbooks/live-smoke.md](runbooks/live-smoke.md)).

## Example: official Freebuff Desktop 0.0.213 AppImage

```sh
freebuff-bridge appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage
```

```text
Freebuff AppImage inspection
source: /home/me/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage
kind: appimage
identity: @codebuff/freebuff-desktop@0.0.213 (main: electron/main.cjs)
desktop entry version: 0.0.213 (Freebuff)
appimage: 252278660 bytes · sha256 2cc970a4…5884
runtime: ELF=yes · AppImage-magic=yes · Version: effcebc
app.asar: 23550953 bytes · sha256 0f190b72…bf88
orchestrator.js: 12025919 bytes · sha256 e7d6fa5a…ec67
markers (static string checks): healthzRoute=yes · launchTokenHeader=yes · apiLaunchTokenGuard=yes · orchestratorReadyLine=yes · legacyLaunchIdEnvRead=yes · localMcpBridge=yes · harnessMcpServer=yes · mcpConsentBridge=yes · nativeAcpMarkers=no
resources:
  resources/app.asar (23550953 bytes)
  resources/bun/bun (79500640 bytes)
  resources/node/node (126891984 bytes)
  resources/orchestrator/wasm (dir, 11 entries)
  …
build-info: {"commitSha":"f44313e7…","builtAt":"2026-12-24T23:31:53.921Z",…}

Static inspection only: markers are string presence checks, not proof of runtime behavior or security.
result: OK
```

Use `--json` for machine-readable output. Exact hashes for 0.0.213 and the architecture behind these
markers are documented in [docs/research/appimage-0.0.213.md](research/appimage-0.0.213.md). The
report starts with `schemaVersion: 1` and its contract is published as
[appimage-inspect.schema.json](appimage-inspect.schema.json) (JSON Schema draft 2020-12,
`schemaVersion` const `1`, `additionalProperties: false`); `test/appimage.test.ts` validates live
and saved-report round-trip reports (legacy saved reports without `schemaVersion` normalize to 1)
and malformed negative samples against it.

### Markdown summaries (`inspect --markdown`)

`freebuff-bridge appimage inspect <path> --markdown` prints a GitHub-flavored Markdown report
(mutually exclusive with `--json`; both together is a usage error, exit 2) reusing the same
hardened escaping as `appimage diff --markdown`:

- heading and one-line **Result** / **Kind** / **Warnings** / **Markers present** summary;
- a `Field | Value` table with sanitized source, kind, result, identity, desktop entry, AppImage
  info (when present), `app.asar`, `orchestrator.js`, build-info JSON and extracted path;
- a **Markers** table with all 9 static marker checks (`yes`/`no`);
- a **Resources** table (first 100 resources, with a remaining-count note if truncated);
- a **Warnings** table when present, plus the static-inspection disclaimer.

Every untrusted field, resource path, warning, buildInfo JSON and enum-like cell goes through the
same sanitization, HTML-entity escaping, URL/`www.` neutralization (case-preserving),
`@` → `&#64;<wbr>` mailto blocking, and newline collapsing described for diff Markdown output
(string cells in tables use entity/visible encodings where applicable; buildInfo JSON keeps spaces
collapsed). Example excerpt:

```markdown
## Freebuff AppImage inspection

**Result:** OK · **Kind:** appimage · **Warnings:** 0 · **Markers:** 8/9 present

| Field | Value |
| --- | --- |
| Identity | &#64;<wbr>codebuff/freebuff-desktop&#64;<wbr>0.0.213 (main: electron/main.cjs) |
| Desktop | name: Freebuff · exec: AppRun --no-sandbox %U · version: 0.0.213 |
| AppImage | 252278660 bytes · sha256 2cc970a4…5884 · ELF yes · magic yes · runtime Version: effcebc |
| Build info | {"commitSha":"f44313e7…","builtAt":"2026-12-24T23:31:53.921Z","apiOrigin":"https&#58;//www&#46;codebuff.com"} |

### Markers (9)

| Marker | Present |
| --- | --- |
| healthzRoute | yes |
```

## Comparing two artifacts (`appimage diff`)

```sh
freebuff-bridge appimage diff <before> <after> [--json | --markdown] [--fail-on-change] [--fail-on-signal]
```

`appimage diff` runs the same offline inspection on both inputs — AppImage files or extracted AppDirs
— or parses a **saved inspection report** when a positional path ends in `.json` (for example a
baseline captured with `freebuff-bridge appimage inspect … --json > baseline.json`). Report/artifact
and AppImage/AppDir mixes are allowed. AppImage/AppDir inputs are extracted/read sequentially, never
start Electron/orchestrator, and use the same minimal-env/process-group/size-cap safety model as
`appimage inspect`; `.json` report inputs are never executed and are bounded (≤ 1 MiB), strictly
validated, sanitized, stripped of unknown fields and `extractedDir`, and rejected with exit 1
(`invalid_input`, no stdout report) if malformed. If both paths resolve to the same target, it is
read/inspected once and compared with itself.

```sh
freebuff-bridge appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json > baseline-0.0.213.json
freebuff-bridge appimage diff baseline-0.0.213.json ~/Downloads/Freebuff-0.0.214.AppImage --fail-on-signal --json
```

Saved-report validation limits: JSON root must be an `appimage`/`appdir` report with boolean `ok`,
`identity`/`hashes`/`sizes`/`markers` objects, all 9 marker keys booleans, 64-hex SHA-256 values,
non-negative integer sizes, `resources` ≤ 500 entries, `warnings` ≤ 200 entries (`warn`/`error`), and
optional `buildInfo` bounded to depth 3 / 30 keys / 30 items / 200-char strings; every string is
passed through ANSI/control/bidi stripping and redaction. A saved report with `ok: false` keeps that
status (diff exits 1 and prints its report with `result: FAILED`).

```text
Freebuff AppImage diff
before: /home/me/Downloads/Freebuff-0.0.212.AppImage · kind=appimage · identity=@codebuff/freebuff-desktop@0.0.212 (main: electron/main.cjs) · result=OK
after: /home/me/Downloads/Freebuff-0.0.213.AppImage · kind=appimage · identity=@codebuff/freebuff-desktop@0.0.213 (main: electron/main.cjs) · result=OK
changes (4):
  appimage.sha256: "…" -> "…" [expected]
  desktop.appImageVersion: "0.0.212" -> "0.0.213" [expected]
  identity.version: "0.0.212" -> "0.0.213" [expected]
  markers.nativeAcpMarkers: no -> yes

Static inspection only: markers are string presence checks, not proof of runtime behavior or security.
Tag [expected] marks fields that commonly change on every build (version, hashes, whole-file size).
result: CHANGED
```

`--json` returns a report (contract:
[appimage-diff.schema.json](appimage-diff.schema.json), JSON Schema draft 2020-12,
`schemaVersion` const `1`, `additionalProperties: false`; `test/appimage.test.ts` validates
unchanged, changed, mixed-kind and failed reports plus negative samples against it):

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Always `1`. |
| `ok` | `true` only when **both** inspections are `ok` (`error` warnings make it `false`). |
| `kind` | Always `appimage_diff`. |
| `before` / `after` | `source` (sanitized path), `kind`, `ok`, and `identity` for each side. |
| `changed` | `true` when `changes` is non-empty. `source`, `extractedDir` and warning order are never treated as content. |
| `changes[]` | Deterministically sorted by `path`: `{ path, before, after, expected }`. |
| `notes[]` | Context notes, e.g. mixed `appdir`/`appimage` inputs (which suppress `appimage.*` comparison instead of emitting phantom removals). |
| `warnings[]` | Warnings from both inspections, prefixed `before:` / `after:`. |

Compared paths: `kind`; `identity.name`, `identity.version`, `identity.main`; `desktop.name`,
`desktop.exec`, `desktop.appImageVersion`; `appimage.size`, `appimage.sha256`, `appimage.elf`,
`appimage.appImageMagic`, `appimage.runtimeVersion` (same-kind AppImage inputs only); `hashes.*`,
`sizes.*`; every `markers.<name>`; top-level `buildInfo.<key>`; `resources[<path>]` compact
signatures (`file (N bytes)` / `dir (N entries)` / `(absent)`); and a sorted `warnings` summary.

`expected: true` tags fields that commonly change on every build: `identity.version`,
`desktop.appImageVersion`, `hashes.*`, `sizes.*`, `appimage.size`, `appimage.sha256`, and
`buildInfo.builtAt` / `buildInfo.commitSha`. All values and paths are sanitized and capped
(ANSI/control/bidi stripped, token/email-shaped values redacted) before they reach JSON or text
output. See [docs/research/appimage-change-tracking.md](research/appimage-change-tracking.md) for
how to read a diff (build noise vs meaningful signal, marker caveats).

### Markdown summaries (`--markdown`)

`--markdown` prints a GitHub-flavored Markdown summary intended for CI job summaries, release
checks, or pasted reports. It is mutually exclusive with `--json` (passing both is a usage error,
exit 2); policy flags and exit-code precedence are unchanged.

```sh
freebuff-bridge appimage diff baseline-0.0.213.json ~/Downloads/Freebuff-0.0.214.AppImage --markdown >> "$GITHUB_STEP_SUMMARY"
```

The report contains:

- heading and a one-line **Result** / **Changes** summary (`CHANGED` / `SAME` / `FAILED`, total
  changes, expected count, unexpected signal count);
- a before/after table with sanitized source, kind, identity and `OK`/`FAILED` result;
- notes (for example mixed-kind inputs);
- a sorted `Field | Before | After | Expected` table, or `No changes: …` when identical;
  string values are double-quoted in Markdown so they stay distinct from booleans (`yes`/`no`),
  `null` (`(absent)`), numbers, and the empty string (`""`) — for example boolean `true` prints
  `yes` while string `"yes"` prints `"yes"`, and `null` prints `(absent)` while string
  `"(absent)"` prints `"(absent)"`; values keep the sanitized diff-value limits (up to 600
  characters) so long differences are not truncated away before they can be seen;
- a `Warnings` table when either inspection produced warnings;
- the static-inspection disclaimer.

Example (changes excerpt):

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

Every untrusted value, path, note, warning, and even enum-like cells (`kind`, warning `level`)
are sanitized like text/JSON output and then Markdown-escaped: newlines/tabs collapse to spaces,
and Markdown/HTML metacharacters are emitted as HTML entities (for example `|` → `&#124;`, `_` →
`&#95;`, `<` → `&lt;`, backtick → `&#96;`, `&` → `&amp;`). Autolinks are neutralized while
rendered text stays literal:

- **URLs:** the colon in `scheme://` becomes `&#58;` and the dot in `www.` becomes `&#46;` with the
  original case preserved (`WWW.` → `WWW&#46;`, so case-only changes remain visible). Email-shaped
  values are already redacted by `redactString`.
- **`@` / mailto:** every `@` becomes `&#64;<wbr>` — an entity plus a static word-break element —
  so GFM's email autolink rule cannot turn identity cells such as
  `@codebuff/freebuff-desktop@0.16.0-beta` or arbitrary `foo@1.2.3-beta` values into `mailto:` links;
  rendered text still shows `@`.
- **Whitespace/escapes in change values:** strings are double-quoted and encoded injectively:
  space → visible open-box `␣` (`&#9251;`), a literal U+2423 `␣` → `\␣`, and a literal backslash
  `\` → `\\`. Thus `"a b"` renders `"a␣b"`, literal `"a␣b"` renders `"a\␣b"`, `x\y` renders
  `"x\\y"`, and `"a  b"` renders `"a␣␣b"` — whitespace runs, markers, and escape characters stay
  unambiguous in Markdown and HTML.

This was checked against GitHub's GFM renderer with a hostile sample (prerelease identity,
URLs/`www.`, spaces, space-vs-literal-`␣`, single/double backslash, email-like values,
`<script>`, pipes/backticks): **0 anchors, 0 raw `<script>`**, literal URLs/quotes/emails in
cells, distinct `"a␣b"` vs `"a\␣b"` / `"x\\y"` vs `"x\\\\y"`, and 14 table rows across 4 tables.
The raw Markdown source therefore looks entity/tag-encoded (file names with `_`, `|`, URLs, `@`
show `&#…;`/`<wbr>`), while rendered Markdown shows the literal characters and table/HTML/link
injection is prevented.

These Markdown safety invariants are locked in by `test/markdown-fuzz.test.ts`: a deterministic
seeded fuzzer feeds 32 hostile report pairs plus coverage cases through both formatters and asserts
determinism, no raw controls/bidi/URLs/`www.`/`@`, no raw HTML except static `&#64;<wbr>`,
consistent table pipe counts per table group, and distinct rendering of scalar types, space runs,
literal `␣` and backslashes.

A deterministic seeded fuzz suite (`test/markdown-fuzz.test.ts`, added in v0.9.0) locks these invariants:
32 hostile report pairs plus all-fragment, hostile enum-cast and >100-resource cases assert no raw
controls/bidi/zero-width chars, no raw `http(s)://`/`www.`/`@`, no raw HTML/angle brackets other
than static `&#64;<wbr>`, table pipe parity, and distinct rendering of scalar types, space runs,
literal `␣` and backslashes within a <300 ms fuzz loop.

### Policy flags (`--fail-on-change`, `--fail-on-signal`)

By default `appimage diff` exits 0 whenever both inspections are ok, even if changes were found.
Two mutually exclusive flags turn the diff into a gate for CI and release automation:

| Flag | Exit 3 when both inspections are ok and… | Exit 0 when both are ok and… |
| --- | --- | --- |
| `--fail-on-change` | `changed` is true (any change) | there are no changes |
| `--fail-on-signal` | any change has `expected: false` (unexpected/signal change) | only `expected: true` build-noise changes, or no changes |

- The report is still printed to stdout (text, `--json`, or `--markdown`; data schema unchanged); a
  one-line diagnostic goes to stderr when a policy triggers.
- Precedence: usage errors exit 2 before inspection; inspection/extraction failure or either side
  `ok: false` exits 1 even with a policy flag; exit 3 only applies when both sides are ok.
- Passing both policy flags together, or both `--json` and `--markdown`, is a usage error (exit 2).
- Mixed AppImage/AppDir inputs report a `kind` change with `expected: false`, so `--fail-on-signal`
  exits 3 on mixed-kind comparisons even when the shared fields match.

## Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | `inspect`: completed with `ok: true` (warnings allowed). `diff`: both inspections `ok` and no policy flag triggered (whether or not changes were found without a policy flag). |
| 1 | **Thrown failure** (invalid/missing input, extraction failed/timed out): error on stderr, no report on stdout. **Completed inspection with `error` warnings (`ok: false`)**: report still printed with `result: FAILED`. In `diff` either shape exits 1 and takes precedence over exit 3. |
| 2 | Usage error (missing/extra target, unknown option or subcommand, both policy flags, or both `--json` and `--markdown`). |
| 3 | `appimage diff` policy triggered: `--fail-on-change` with any change, or `--fail-on-signal` with at least one `expected: false` change. |

## Limits

- `appimage diff` is a static comparison of two inspection reports and inherits every limit below;
  it adds no execution path and does not prove behavior.
- Not a signature verifier or sandbox: AppImages are not code-signed by this tool.
- Only known files are inspected; bundled binaries are reported by size/hash, not executed or
  version-probed. The Electron binary itself is not searched for extra HTTP surfaces.
- Hash/size checks and markers describe the inspected bytes only. Untrusted fields are control/ANSI
  sanitized and length-capped for display.
- No Desktop `/api/*` calls and no launch-token extraction: Desktop 0.0.213 gates all `/api/*` routes
  behind a per-launch token delivered over stdin.
- File extraction still executes the AppImage's native runtime to unpack itself; the 90 s timeout and
  100k-entry/4 GiB post-extraction checks bound impact after extraction, not every possible kernel or
  SquashFS bug. Use `--app-dir` or an isolated VM for hostile files.
