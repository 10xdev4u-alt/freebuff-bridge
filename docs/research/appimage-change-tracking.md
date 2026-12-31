# Reading `appimage diff` Results

Status: research v4 · Owner: **Codex** (lead-authored #88 update while Codex hit provider daily cap) · Issues: [#47](https://github.com/10xdev4u-alt/freebuff-bridge/issues/47), [#52](https://github.com/10xdev4u-alt/freebuff-bridge/issues/52), [#73](https://github.com/10xdev4u-alt/freebuff-bridge/issues/73), [#88](https://github.com/10xdev4u-alt/freebuff-bridge/issues/88) · 2026-12-31

`freebuff-bridge appimage diff <before> <after>` compares two `AppImageInspectReport` objects. This
document explains which field changes are **expected churn**, which are **meaningful signals**, how the
string-presence markers can mislead, and how to compare inputs that are not the same kind. Field names
below are the exact identifiers from `src/appimage.ts`, so they map 1:1 onto `--json` paths and diff
change paths.

Grounding: the 0.0.213 baseline in [appimage-0.0.213.md](appimage-0.0.213.md), `src/appimage.ts` at
PR #51 head `334560b` (the shipped diff), and `test/appimage.test.ts`. **Verified** = read in source or a real artifact;
**Inferred** = our reasoning about how values move between releases.

---

## 1. Field semantics

Three classes matter to a reader of a diff: **expected** (changes every build, proves nothing — the
schema tags these `expected: true`), **signal** (a real behavioural or packaging change), and **derived**
(recomputed from expected fields, inheriting their churn).

| Field | Class | Why |
| --- | --- | --- |
| `appimage.size` | expected | Any code change moves the whole-file byte count. |
| `appimage.sha256` | expected | Whole-file hash changes on every build by construction. |
| `appimage.elf`, `appimage.appImageMagic` | signal only if it flips | `true → false` means the artifact is no longer a normal type-2 AppImage. Never expected churn. |
| `appimage.runtimeVersion` | signal, low churn | `effcebc` on 0.0.213; moves only with the packaging toolchain. Worth a note, not alarm. |
| `hashes.appAsar`, `hashes.orchestrator` | expected | Content hashes of bundles rebuilt every release. |
| `sizes.appAsar`, `sizes.orchestrator` | expected, weak signal | Tagged `expected`, but a large jump (>25%) suggests real growth or a dependency swap. |
| `identity.name` | signal | `@codebuff/freebuff-desktop` on 0.0.213. Rare. |
| `identity.version` | signal (expected) | Bumps every release — the field you *expect* to differ and use to label the diff. |
| `identity.main` | signal | `electron/main.cjs` on 0.0.213. A change means the Electron entry point moved. |
| `desktop.name`, `desktop.exec` | signal | `Exec=AppRun --no-sandbox %U` changing affects how the desktop environment launches the app. |
| `desktop.appImageVersion` | signal (expected) | Mirrors `identity.version`; a **mismatch between the two** is itself a finding. |
| `markers.*` (nine booleans) | signal | Static substring presence in `orchestrator.js`; see §3 for why `false` is weak. |
| `buildInfo.<key>` | mixed, per key | Diffed per top-level key: `commitSha`/`builtAt` are `expected`; `apiOrigin`/`webOrigin` changing is signal. |
| `resources[<path>]` | signal | One change per resource path with a compact signature (`file (N bytes)`, `dir (N entries)`, `(absent)`). A **new or removed path** is the strongest packaging signal; size churn within a present path is weak. |
| `warnings` | signal | One change holding a sorted `[level] message; …` summary. Produced by inspection logic, not artifact bytes, so a change can mean "the inspector learned something". Read the message. |
| `ok` | derived | `false` iff some warning has `level: 'error'`. Fold into the summary, never a finding of its own. |
| `kind`, `source`, `extractedDir` | context | `kind` is the input form; the two paths must never be compared as content. |

**Rule of thumb.** The shipped diff already tags the expected set (`identity.version`,
`desktop.appImageVersion`, `appimage.size`, `appimage.sha256`, `hashes.*`, `sizes.*`, `buildInfo.commitSha`,
`buildInfo.builtAt`) with `expected: true`. Everything else is signal. A good diff makes the unexpected
impossible to miss and the expected quiet.

---

## 2. Expected churn vs meaningful signal

**Inferred** — an official Desktop release always changes all of:

```text
appimage.size · appimage.sha256 · hashes.appAsar · hashes.orchestrator
sizes.appAsar · sizes.orchestrator · identity.version · desktop.appImageVersion
buildInfo.commitSha · buildInfo.builtAt
```

If two releases differ **only** in that set, they are functionally equivalent as far as offline
inspection can tell. That is an honest verdict, not the claim "nothing changed" — the inspector only
sees what it reads.

Changes worth surfacing above the fold:

1. **`identity.main` or `desktop.exec` changed** — the launch contract moved.
2. **A `markers.*` boolean flipped** — read §3 before believing it.
3. **A `resources[].path` appeared or disappeared** — packaging changed materially.
4. **`buildInfo.apiOrigin` / `webOrigin` changed** — the app talks to somewhere else.
5. **`appimage.elf` / `appimage.appImageMagic` went false** — not a normal AppImage.
6. **`identity.version` ≠ `desktop.appImageVersion`** — tags disagree; suspect a hand-assembled build.

---

## 3. Marker caveats

**Verified** — `detectMarkers` is nine `includes` checks over (up to the first 64 MiB of)
`orchestrator.js`:

| Marker | Probes for |
| --- | --- |
| `healthzRoute` | `/healthz` |
| `launchTokenHeader` | `x-freebuff-launch-id` |
| `apiLaunchTokenGuard` | `requiresLaunchToken` **and** `checkApiRequest` |
| `orchestratorReadyLine` | `[orchestrator-ready]` |
| `legacyLaunchIdEnvRead` | `FREEBUFF_LAUNCH_ID` |
| `localMcpBridge` | `LocalMcpBridge` |
| `harnessMcpServer` | `startFreebuffMcpServer` **or** `harness/mcp-server.ts` |
| `mcpConsentBridge` | `FREEBUFF_MCP_CONSENT_PORT` **or** `mcp-consent.ts` |
| `nativeAcpMarkers` | `agent-client-protocol` **or** `--acp` |

**Inferred** — the asymmetry that matters:

- **`true → false` is a strong signal.** These are distinctive strings; minifiers do not invent them.
- **`false → true` is weaker than it looks.** A new string can arrive from a dependency, a vendor
  bundle, a fixture, or a *rename*. `nativeAcpMarkers: true` does **not** prove `freebuff --acp` ships —
  only that the token appears somewhere.
- **`false` never means "absent from the product".** It means "absent from the scanned prefix of this
  one file". `mcpConsentBridge` really lives in `app-asar/electron/`, so its marker only proves the port
  env var is referenced — `true` on 0.0.213 via `FREEBUFF_MCP_CONSENT_PORT`.
- **Renames read as removals.** If upstream renames `requiresLaunchToken`, `apiLaunchTokenGuard` flips
  `true → false` while the guard is intact.

Treat a flip as **"look here"**, never as **"this is broken"** or **"this now exists"**. The 0.0.213
baseline for every marker is in [appimage-0.0.213.md](appimage-0.0.213.md) §6.2; diff against that
rather than an absolute expectation.

---

## 4. Comparing AppImage, AppDir, and mixed inputs

**Verified** — `kind` is `'appimage'` when a file was extracted and `'appdir'` when a directory was read.
Only `appimage` reports carry `appimage.{size,sha256,elf,appImageMagic,runtimeVersion}`; `desktop`,
`identity`, `hashes`, `sizes`, `markers`, `buildInfo`, `resources`, and `warnings` exist on both.

| Before | After | Comparable | Must be suppressed |
| --- | --- | --- | --- |
| `appimage` | `appimage` | everything | nothing |
| `appdir` | `appdir` | shared set | `appimage.*` (absent on both), `source`/`extractedDir` |
| `appimage` | `appdir` | shared set | `appimage.*` — present on one side only, so a naive diff reports five phantom removals |
| `appdir` | `appimage` | shared set | idem |

**Inferred** — report `kind` as a change (`kind: appimage → appdir`) but **exclude** `appimage.*` from the
change list whenever `kind` differs, with one explicit note rather than silent omission. A whole-file
hash on one side and nothing on the other is not a change in Freebuff; it is a change in how you fed the
tool.

Related: two AppDirs extracted by different tools can differ in permissions and mtimes, but the resource
signature carries only `file (N bytes)` / `dir (N entries)`, never mtime or mode — so those correctly never
appear.

---

## 5. Path redaction

**Verified** — `source` passes through `sanitizeField(value, 500)`, i.e. `stripControlChars` then
`redactString` from `src/redact.ts`; `extractedDir` likewise. `redactString` masks e-mail addresses
(`[redacted-email]`) and known token shapes. `buildInfo` passes through `redactValue` with `maxDepth: 3`,
`maxItems: 30`, `maxString: 200`.

**Saved-report inputs (#87/#99/#101)** — `parseInspectReportJson` applies its own bounded
normalizer to untrusted report `buildInfo`: sensitive key names (`password`, `secret`, `token`,
`apiKey`, `authorization`, `cookie`, `fingerprint`, …) become `[redacted]` before recursing; depth-3
objects/arrays become `[depth-limit]`; strings >200 chars keep the inspector's `…[truncated]` marker
before control stripping/redaction; prototype-sensitive keys (raw or collapsed after sanitization)
are skipped; duplicates keep the first value. `desktop.exec` uses the inspector's 300-char cap and
`ok` is forced `false` if any warning is level `error`, so an unchanged artifact round-trips `SAME`.

**Inferred** — implications for the diff:

- **Never diff `source`/`extractedDir` as content.** They name where the maintainer's copy lives. That is
  churn at best and a privacy leak at worst.
- **Compare `buildInfo` keys before values.** `maxString: 200` truncation can flatten two distinct
  strings into the same displayed form; identify `commitSha`/`builtAt`/origins explicitly.
- **Reuse the existing sanitizers in the diff formatter.** `formatAppImageReport` prints through `safe()`;
  a new formatter that interpolates raw values would leak paths and e-mail-shaped strings into text and
  `--json`.

**Reported** — `docs/appimage.md` says ordinary paths print verbatim and token/e-mail-shaped values may
be masked. So an account-specific home path is not guaranteed redacted by content; the diff should treat
`source` as metadata, never as data.

---

## 6. The shipped change schema (PR #51)

**Verified** — `diffAppImageReports` (`src/appimage.ts` @ PR #51 head `334560b`) emits
`{ path, before, after, expected }` objects, sorted lexicographically by `path`:

```json
{"path": "identity.version", "before": "0.0.213", "after": "0.0.214", "expected": true}
```

| Concept | Shipped behaviour |
| --- | --- |
| Expected-churn tagging | `expected: true` — **not** `noise`. Set for `identity.version`, `desktop.appImageVersion`, `appimage.size`, `appimage.sha256`, `hashes.*`, `sizes.*`, and `buildInfo.commitSha`/`buildInfo.builtAt` |
| `resources` | One change per resource path, e.g. `resources[resources/orchestrator/wasm]`, with compact signatures `file (N bytes)`, `dir (N entries)`, or `(absent)` — no `.size`/`.entries` subpaths |
| `buildInfo` | Diffed per top-level key: `buildInfo.commitSha`, `buildInfo.builtAt`, `buildInfo.apiOrigin`, `buildInfo.webOrigin` |
| `warnings` | A single change at path `warnings` holding a sorted `[level] message; …` summary, so warning order never registers |
| `changed` | `true` iff the change list is non-empty; `source`, `extractedDir`, and warnings ordering are never compared |
| Mixed kinds | `appimage.*` suppressed, with the note `Input kinds differ (appdir vs appimage); appimage.* fields are not compared.` |
| Text output | `[expected]` appended per expected change; final line `result: SAME` / `CHANGED` / `FAILED` |

**Inferred** — how to read it:

1. **Filter on `expected: false`.** That is the signal set; `expected: true` rows are the release treadmill
   (version, hashes, whole-file size).
2. **Read `resources[...]` as existence first.** `(absent) -> file (N bytes)` is a new bundled artifact;
   `file (N bytes)` with a drifted `N` is weak evidence of anything.
3. **Marker rows carry no direction metadata** — the renderer shows `yes -> no` / `no -> yes`. Apply the
   §3 asymmetry yourself: `yes -> no` deserves a look, `no -> yes` deserves scepticism.
4. **A `warnings` change may be the inspector's, not Freebuff's.** The signature is produced by inspection
   logic; read the message before calling it an upstream regression.
5. **Mixed-kind runs compare less than they look like they do.** One note, no `appimage.*` rows — treat a
   `SAME` result across kinds as "the shared subset matched", not "the artifacts match".

---

## 7. Using diff as a gate

**Verified** — PR [#74](https://github.com/10xdev4u-alt/freebuff-bridge/pull/74) head `d30c681` adds two
mutually exclusive policy flags to `appimage diff`. `src/cli.ts` parses them before any inspection, prints
the report either way (text or `--json`, schema unchanged), and only then decides the exit code.

| Exit | When | Lead with |
| --- | --- | --- |
| `0` | Both inspections ok, and the active policy did not trip | Clean — for `--fail-on-change`, literally no changes |
| `1` | Extraction/inspection failed, or either side has `ok: false` | A broken input, not a Freebuff finding |
| `2` | Usage error: both flags together, wrong positional count, unknown option | Your invocation, not the artifact |
| `3` | Both sides `ok`, and the active policy tripped | The gate firing — changes exist, or signal changes exist |

**Precedence** (verified in `src/cli.ts`): `2` (argument parsing) → `1` (`!report.ok` returns before the
policy check) → `3` → `0`. So a flag never masks a broken inspection, and a broken inspection never reads
as a policy failure in CI logs. Note the two exit-1 shapes: a thrown failure (missing path, invalid
input, extraction error) writes an error to stderr and **no report** to stdout; an inspection that
completes with `ok: false` still prints a report with `result: FAILED` to stdout and exits 1.

| Flag | Exits `3` when | Stays `0` when |
| --- | --- | --- |
| `--fail-on-change` | `report.changed` — any change at all, including expected-only churn | No changes |
| `--fail-on-signal` | `changes.filter(c => !c.expected).length > 0` | Only `expected: true` rows, or no changes |

On a trip, the report is still on stdout and one line goes to stderr — exact strings:

```text
freebuff-bridge: appimage diff policy triggered (--fail-on-change): 10 change(s) found.
freebuff-bridge: appimage diff policy triggered (--fail-on-signal): 2 unexpected change(s) found.
```

### CI examples

### Saved-report baseline inputs (`.json`)

**Verified** — feature #87 (PR #91) + follow-up #92 (PR #93): a positional path ending in `.json`
that is a regular file is parsed as a saved `freebuff-bridge appimage inspect --json` report instead
of being executed/extracted as an AppImage. Directories named `.json` still go to AppDir inspection;
AppImage/AppDir targets are unchanged. Report/report and report/artifact comparisons are allowed.

```bash
mkdir -p out || exit 1
node dist/cli.js appimage inspect Freebuff-0.0.213.AppImage --json > baseline-0.0.213.json
node dist/cli.js appimage diff baseline-0.0.213.json Freebuff-0.0.214.AppImage \
  --fail-on-signal --json > out/diff.json 2> out/diff.err
```

- **Validation/bounds:** max report file 1 MiB (bounded open/read, no stat→read TOCTOU); raw field
  strings ≤ 4096 chars and raw `buildInfo` keys ≤ 512 chars (rejected before redaction);
  root object with `kind` `appimage`/`appdir`, boolean `ok` (normalized to `false` if any
  `warn`/`error` warning has level `error`), `identity`/`hashes`/`sizes`/`markers` objects, all 9
  markers booleans, 64-hex SHA-256 values (lowercased), non-negative safe integer sizes, optional
  `desktop` (`name` 200, `exec` 300, `appImageVersion` 80 — same caps as `inspectAppDir`), optional
  `appimage` metadata (size/sha256/elf/appImageMagic required if present), `resources` ≤ 500
  (`file`/`dir`, non-empty path, optional non-negative integer size/entries), `warnings` ≤ 200
  (`warn`/`error` + message ≤ 600), optional `buildInfo` bounded to depth 3 / 30 kept keys / 30
  items.
- **`buildInfo` normalization (`#99`, `#101`):** keys are sanitized before dangerous-name checks
  (obfuscated `__pro\u200bto__` etc. are skipped; collapsed duplicates keep the first value; maps use
  null prototypes; 200-char keys); sensitive key names
  (`password|passwd|secret|token|api[_-]?key|authorization|cookie|fingerprint`) become `[redacted]`
  before recursing; objects/arrays at depth 3 become the fixed `[depth-limit]` marker (no traversal);
  strings > 200 chars keep the inspector's `…[truncated]` marker then strip controls/redact, so
  unchanged artifacts round-trip `SAME`.
- **Trust:** saved reports are untrusted data — bounded, validated, every string passed through
  `sanitizeField` (ANSI/control/bidi stripped, redaction, caps); unknown fields and `extractedDir`
  are dropped; the report side is never executed and spawns no temp dirs; `source` is replaced by
  the report path for display and never diffed. Malformed/missing/oversized reports exit 1
  (`invalid_input`, stderr-only generic `Invalid inspection report JSON`, no stdout report).
- **Semantics unchanged:** policy flags (`--fail-on-change`/`--fail-on-signal`, exit 3), mixed-kind
  note, sorted `expected` changes, and `ok:false` preservation (FAILED report + exit 1, precedence
  over policy 3) all apply to report inputs exactly as to artifact inputs. A report can describe
  fake inspection data — it cannot execute code; treat diffs as static evidence.

**Both positionals can be artifacts or saved reports** (`diffAppImages` inspects AppImage/AppDir
paths and parses `.json` report files). It cannot treat a `--json` report as an AppImage or an
AppDir; only `.json` paths use the report parser.

**Signal gate — the default choice for tracking upstream.** A version bump, new hashes and a moved
`size` pass; anything on the signal set (§1) fails.

```bash
mkdir -p out || exit 1
set +e                      # exit 3 is a finding, not a crash — never let -e swallow the report
node dist/cli.js appimage diff Freebuff-0.0.213.AppImage Freebuff-0.0.214.AppImage \
  --fail-on-signal --json > out/diff.json 2> out/diff.err
code=$?
case "$code" in
  0) echo "clean: expected churn only" ;;
  3) echo "policy finding"; cat out/diff.err; jq '[.changes[] | select(.expected == false)]' out/diff.json ;;
  1) echo "broken artifact or inspection failure"; cat out/diff.err; exit 1 ;;
  2) echo "usage error — check the two paths and flags"; exit 2 ;;
  *) echo "unexpected exit $code"; exit "$code" ;;
esac
```

GitHub Actions equivalent (a `run:` block is bash by default, so the same `set +e` applies):

```yaml
- run: |
    mkdir -p out || exit 1
    set +e
    node dist/cli.js appimage diff old/Freebuff.AppImage new/Freebuff.AppImage \
      --fail-on-signal --json > out/diff.json 2> out/diff.err
    code=$?
    cat out/diff.err
    case "$code" in
      0) echo "no unexpected changes" ;;
      3) echo "::error::unexpected Freebuff change"; jq -c '.changes[] | select(.expected==false)' out/diff.json; exit 1 ;;
      1) echo "::error::inspection failed"; exit 1 ;;
      2) echo "::error::bad invocation"; exit 1 ;;
      *) echo "::error::unexpected exit $code"; exit 1 ;;
    esac
```

Mapping `3` to a failing step is your call: the *gate* did its job, so fail the job and keep `out/diff.json`
as the artifact. Note the `jq` filter — the report is still the full change list, `expected: true` rows
included.

**Change gate — for release review, not upstream watch.** `--fail-on-change` trips on the ten-field
release treadmill every release, so it only earns its keep when you expect *no* new artifact —
re-inspecting the same version twice, or asserting a repack is shape-identical. Compare two AppDirs or two
AppImages; **never mix them**, or `kind` alone trips the policy:

```bash
set +e
node dist/cli.js appimage diff cached/0.0.213.AppImage fresh/0.0.213.AppImage --fail-on-change
code=$?
# 0 = no change at all · 3 = something changed (read the report) · 1 = broken input · 2 = usage
```

Mix the kinds and the run is not comparable: either flag exits `3` on the `kind` row plus the
`Input kinds differ (appdir vs appimage); appimage.* fields are not compared.` note. That `3` is not
evidence of a Freebuff change — fix the inputs.

**Expected tags are the whole mechanism.** `--fail-on-signal` is exactly "did anything leave the
`expected: true` set", so the flag is only as good as the tagging in §1/§6. If upstream starts churning a
field we tag `expected` today (say `identity.version` or `buildInfo.builtAt`), the gate goes quiet —
that is a tagging bug to fix here, not a reason to reach for `--fail-on-change`.

**Mixed kinds trip the signal gate by design.** `add('kind', …)` carries no `expected` argument, so a
`kind` change is `expected: false`; `--fail-on-signal` exits `3` on any AppImage↔AppDir comparison even
when every shared field matches. Verified in `src/appimage.ts`. Compare like with like, or expect a
guaranteed `3`.

**What the gate does not do.** It does not classify. A tripped `--fail-on-signal` says "something outside
the expected set moved", not "upstream regressed" — a marker flip, a resource appearing, or a `warnings`
change all land in the same bucket (§3, §6). Always read `out/diff.json` for the `expected: false` rows
before writing a finding.

---

## Upstream watch (2026-12-31)

Cheap primary-source checks only; no binary downloads, no appliance of the flags to new artifacts.

| Signal | Source | Result |
| --- | --- | --- |
| `npm` CLI version | `npm view freebuff version dist-tags time.modified` | **Verified** — `0.2.39`, `latest` → `0.2.39`, registry modified `2026-12-11T20:10:44Z`. No npm release since this doc's baseline. |
| Desktop package on npm | `npm view @codebuff/freebuff-desktop version` | **Verified absent** — `E404`. Desktop is not distributed through the public npm registry, so npm tells us nothing about AppImage releases. |
| Upstream tags | `gh api repos/CodebuffAI/freebuff/tags` | **Verified** — newest tag `v1.0.679`; snapshot commit `ebd3b20e` is `2026-12-27T09:14:11Z`. Tags are unrelated to the Desktop `0.0.x` line. |
| Upstream GitHub Releases | `gh api repos/CodebuffAI/freebuff/releases` | **Verified shape** — the only release objects are prereleases (`v1.0.420-beta.185`, `2025-10-21`); no non-prerelease release objects exist. Releases are not the shipping channel now. |
| New Desktop/AppImage build | — | **Unavailable** — no primary source checked names an AppImage after `0.0.213`. Treat `0.0.213` as the current baseline until an official artifact hash is published. |

Net: nothing upstream moved in a way this document must react to. Re-run the npm and tags commands above
before the next baseline refresh; do not infer an AppImage bump from a `v1.0.x` tag.

---

## Sources

- `src/appimage.ts` @ PR [#51](https://github.com/10xdev4u-alt/freebuff-bridge/pull/51) head `334560b` —
  `AppImageInspectReport`, `detectMarkers`, `diffAppImageReports`, `resourceSignature`, `warningsSignature`.
- `src/cli.ts` @ PR [#74](https://github.com/10xdev4u-alt/freebuff-bridge/pull/74) head `d30c681` —
  `--fail-on-change` / `--fail-on-signal` parsing, mutual exclusion, policy precedence, stderr diagnostics.
- `docs/appimage.md` @ same commit — the policy-flags and exit-code tables this section mirrors.
- `src/redact.ts` @ same commit — `redactString`, `redactValue` caps.
- [appimage-0.0.213.md](appimage-0.0.213.md) — the 0.0.213 baseline values cited throughout.
- `test/appimage.test.ts` — synthetic AppDir fixtures used by the inspector tests.

Agent: Codex
