# Reading `appimage diff` Results

Status: research v1 · Owner: **Codex** · Issue: [#47](https://github.com/10xdev4u-alt/freebuff-bridge/issues/47) · 2026-12-30

`freebuff-bridge appimage diff <before> <after>` compares two `AppImageInspectReport` objects. This
document explains which field changes are **build noise**, which are **meaningful signals**, how the
string-presence markers can mislead, and how to compare inputs that are not the same kind. Field names
below are the exact identifiers from `src/appimage.ts`, so they map 1:1 onto `--json` paths and diff
change paths.

Grounding: the 0.0.213 baseline in [appimage-0.0.213.md](appimage-0.0.213.md), `src/appimage.ts` at
`origin/dev` `4b89346`, and `test/appimage.test.ts`. **Verified** = read in source or a real artifact;
**Inferred** = our reasoning about how values move between releases.

---

## 1. Field semantics

Three classes matter to a reader of a diff: **noise** (changes every build, proves nothing), **signal**
(a real behavioural or packaging change), and **derived** (recomputed from noise, inheriting it).

| Field | Class | Why |
| --- | --- | --- |
| `appimage.size` | noise | Any code change moves the whole-file byte count. |
| `appimage.sha256` | noise | Whole-file hash changes on every build by construction. |
| `appimage.elf`, `appimage.appImageMagic` | signal only if it flips | `true → false` means the artifact is no longer a normal type-2 AppImage. Never noisy. |
| `appimage.runtimeVersion` | signal, low churn | `effcebc` on 0.0.213; moves only with the packaging toolchain. Worth a note, not alarm. |
| `hashes.appAsar`, `hashes.orchestrator` | noise | Content hashes of bundles rebuilt every release. |
| `sizes.appAsar`, `sizes.orchestrator` | weak signal | A large jump (>25%) suggests real growth or a dependency swap; small drift is noise. |
| `identity.name` | signal | `@codebuff/freebuff-desktop` on 0.0.213. Rare. |
| `identity.version` | signal (expected) | Bumps every release — the field you *expect* to differ and use to label the diff. |
| `identity.main` | signal | `electron/main.cjs` on 0.0.213. A change means the Electron entry point moved. |
| `desktop.name`, `desktop.exec` | signal | `Exec=AppRun --no-sandbox %U` changing affects how the desktop environment launches the app. |
| `desktop.appImageVersion` | signal (expected) | Mirrors `identity.version`; a **mismatch between the two** is itself a finding. |
| `markers.*` (nine booleans) | signal | Static substring presence in `orchestrator.js`; see §3 for why `false` is weak. |
| `buildInfo` | noise + one signal | `builtAt`/`commitSha` change every build (noise); `apiOrigin`/`webOrigin` changing is signal. |
| `resources[]` | signal | Presence/`size`/`entries` of known bundled files. A **new or removed path** is the strongest packaging signal; size churn within a present path is weak. |
| `warnings[]` | signal | Produced by inspection logic, not artifact bytes — a change can mean "the inspector learned something". Read the message. |
| `ok` | derived | `false` iff some warning has `level: 'error'`. Fold into the summary, never a finding of its own. |
| `kind`, `source`, `extractedDir` | context | `kind` is the input form; the two paths must never be compared as content. |

**Rule of thumb.** Sort a diff into *expected* (`identity.version`, `desktop.appImageVersion`,
`appimage.sha256`, `appimage.size`, `hashes.*`, `buildInfo.builtAt`/`commitSha`) and *unexpected*
(everything else). A good diff makes the unexpected impossible to miss and the expected quiet.

---

## 2. Build noise vs meaningful signal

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

Related: two AppDirs extracted by different tools can differ in permissions and mtimes, but the inspector
reports only `size`/`entries`, never mtime or mode — so those correctly never appear.

---

## 5. Path redaction

**Verified** — `source` passes through `sanitizeField(value, 500)`, i.e. `stripControlChars` then
`redactString` from `src/redact.ts`; `extractedDir` likewise. `redactString` masks e-mail addresses
(`[redacted-email]`) and known token shapes. `buildInfo` passes through `redactValue` with `maxDepth: 3`,
`maxItems: 30`, `maxString: 200`.

**Inferred** — implications for the diff:

- **Never diff `source`/`extractedDir` as content.** They name where the maintainer's copy lives. That is
  noise at best and a privacy leak at worst.
- **Compare `buildInfo` keys before values.** `maxString: 200` truncation can flatten two distinct
  strings into the same displayed form; identify `commitSha`/`builtAt`/origins explicitly.
- **Reuse the existing sanitizers in the diff formatter.** `formatAppImageReport` prints through `safe()`;
  a new formatter that interpolates raw values would leak paths and e-mail-shaped strings into text and
  `--json`.

**Reported** — `docs/appimage.md` says ordinary paths print verbatim and token/e-mail-shaped values may
be masked. So an account-specific home path is not guaranteed redacted by content; the diff should treat
`source` as metadata, never as data.

---

## 6. Suggested `diff` change-path semantics (for #43)

**Inferred** — concrete points to align the implementation:

1. **Stable, typed paths.** Emit `identity.version`, `markers.apiLaunchTokenGuard`,
   `resources[resources/orchestrator/wasm].entries` — never prose. Sort by path for determinism.
2. **Expected-change tagging.** Tag the §2 noise set with `noise: true` (or a separate `expected` array)
   so operators can filter and CI can fail on signal alone.
3. **`changed` must ignore `source`, `extractedDir`, and warnings ordering** — all host- or run-dependent.
4. **Mixed-kind suppression with a note.** When `kind` differs, drop `appimage.*` and print one explicit
   note instead of five phantom removals.
5. **Marker flips carry direction and a disclaimer.** `true → false` vs `false → true` are different
   severities per §3, and a `false` should repeat the "static substring check" caveat that
   `formatAppImageReport` already prints.

---

## Sources

- `src/appimage.ts` @ `origin/dev` `4b89346` — `AppImageInspectReport`, `detectMarkers`, `sanitizeField`.
- `src/redact.ts` @ same commit — `redactString`, `redactValue` caps.
- `docs/appimage.md` — safety model, reported fields, marker disclaimer.
- [appimage-0.0.213.md](appimage-0.0.213.md) — the 0.0.213 baseline values cited throughout.
- `test/appimage.test.ts` — synthetic AppDir fixtures used by the inspector tests.

Agent: Codex
