# Threat Model Addendum — `appimage inspect`

**Owner:** Capy · **Issue:** #28 · **Baseline:** `dev` (`aed7b0f`; merged-tree re-verification at `0e644b0`; rebased docs-only onto `fa28ea9` for merge) · **Date:** 2026-12-29
**Companion documents:** [threat-model.md](threat-model.md) (bridge baseline), [appimage-0.0.213.md](../research/appimage-0.0.213.md) (offline teardown of the 0.0.213 artifact)

This addendum extends the baseline threat model to the `freebuff-bridge appimage inspect` command added
in issue #29 (`feat/29-appimage-inspect`). It states what the inspector protects, where trust changes
hands, what an attacker can try against it, and which control each threat relies on. It is written to
be checked against the merged code, not against intent.

**Evidence labels.** `[V]` verified by reading or running the code at the cited commit; `[R]` reported
in project docs; `[I]` our inference. Controls described before the feature PR landed are marked
**pending verification** until §5 records the review.

---

## 1. System in one paragraph

`appimage inspect <AppImage|AppDir> [--json]` is an offline, read-only inspection command for official
Freebuff Desktop AppImages (starting with 0.0.213). It either accepts an AppDir the user has already
extracted, or extracts the AppImage with the AppImage runtime's own `--appimage-extract` into a private
temporary directory, then reads — never executes — three artifacts: the AppImage's own metadata
(`--appimage-version`, `.desktop`, hash/size), the `resources/app.asar` header and its `package.json`,
and the bundled orchestrator JS (`resources/orchestrator/orchestrator.js`) via static string probes. It
reports versions, hashes, and the presence of guard markers. It does not launch the app, does not read
launch tokens, does not read user config or credentials, and does not call any Desktop `/api/*` route.

---

## 2. Assets & trust boundaries

### 2.1 Assets at risk

| Asset | Why it matters | Where it lives |
| --- | --- | --- |
| The user's filesystem | A crafted AppImage/asar must not write outside its temp dir or read outside the AppDir | Inspected path, temp extraction root, caller's cwd |
| Host environment and secrets | Env can hold tokens; child processes inherit it unless scrubbed | Parent process env |
| User config / credentials | Freebuff credential material and launch state must never be read | `<config>/`, keychain, `/proc/<pid>/environ` (never read) |
| Bridge process memory / state | Must hold only bounded text, capped sizes | Inspector process |
| Report output / logs | The report is untrusted input rendered in a terminal or JSON consumer | stdout / `--json` / opt-in logs |
| Freebuff product standing | The bridge must not become a Desktop launcher or credential extractor | Freebuff backend and Desktop runtime |

### 2.2 Trust boundaries

```text
untrusted bytes on disk                         untrusted text from disk
(AppImage / AppDir / app.asar)                  (orchestrator.js, package.json, .desktop)
        │                                                  │
        │  AppImage runtime (native code)                  │  tolerant static probes
        ▼                                                  ▼
  temp extraction root  ──read-only──▶  inspector process  ──▶  report (stdout / --json)
  (owned temp dir, cleaned)             (no shell, no exec,          │
                                         bounded reads)              ▼
                                                            host terminal / JSON consumer
```

| Boundary | Who is trusted | Enforced by the inspector | Not enforced |
| --- | --- | --- | --- |
| Input file → inspector | A locally supplied AppImage/AppDir is **untrusted** | Size cap, header bounds checks, realpath containment, no writing into the inspected tree | Whether the file is genuinely from Freebuff (hash is reported, not certified) |
| AppImage runtime → host | The embedded runtime is **untrusted native code** — extracting runs it | Extraction in a private temp dir with bounded time/output; `--app-dir` skips runtime entirely | The runtime cannot be sandboxed; extracting an untrusted AppImage is code execution by design (documented) |
| asar header/content → inspector | Header JSON, sizes, and offsets are **untrusted** | Field bounds checks, size limits, reject traversal/symlink names | Nothing about file *contents* beyond size/hash |
| Orchestrator bundle → inspector | Bundle text is **untrusted** | Static string probes only; no `eval`, no `require` of inspected files | Whether a marker's presence reflects live behaviour (see §3.4) |
| Report → consumer | Report text is data | Report carries presence/size/hash and inference labels; JSON is plain data | Downstream rendering by an unsafe terminal (caller sanitizes) |
| Local machine | Same-user processes | Nothing (same-user model, per baseline threat model) | A local attacker can already read the same files |

---

## 3. Threats & mitigations

Status legend: **Mi** implemented in the reviewed PR; **P** partial / finding open; **A** accepted
residual risk; **NV** pending verification in the feature PR.

### T1 — Decompression / disk bomb and unbounded extraction

- *Attack:* an AppImage whose SquashFS payload expands to many GiB, or a tree with millions of files,
  fills the temp filesystem or hangs the inspector. A huge AppImage (hundreds of MiB, as the real
  0.0.213 artifact is at ~240 MiB) is a normal case that must still be bounded.
- *Controls (expected from #29, **NV**):* explicit input-size cap before extraction; extraction run
  with a wall-clock timeout; output byte and file-count caps checked during/after extraction; skip
  extraction when `--app-dir` is given; temp dir created under the OS temp root with a random
  `mkdtemp` name and owner-only permissions; `try/finally` cleanup that removes the temp dir on
  timeout, error, and success, never touching the inspected path.
- *Residual:* an AppImage larger than the cap is rejected rather than inspected; the user must raise
  the cap knowingly (`[I]`).

### T2 — Path traversal and symlink escape in asar header / AppDir

- *Attack:* an asar header containing `../../etc/passwd` entries, absolute paths, NUL bytes, or
  symlink entries pointing outside the extraction root; or an AppDir with symlinked subdirectories,
  makes the inspector read files outside the inspected tree.
- *Controls (**NV**):* asar entry names joined to the extraction root are normalized and rejected if
  they escape (`..`, absolute paths, NUL); extraction root and every resolved target `realpath`-checked
  to stay inside the sandbox root; symlinked AppDir entries not followed; the inspector never opens
  paths derived directly from untrusted strings without containment.
- *Residual:* reading within the AppDir is intended — the inspector reports on the artifact itself.

### T3 — Malformed asar header / offset abuse

- *Attack:* a corrupt or hostile asar header with a huge declared JSON length, deeply nested JSON,
  cyclic references, an out-of-range `offset`, or a `size` larger than the file, causes the parser to
  allocate unbounded memory, throw unhandled, or read past EOF into adjacent data.
- *Controls (**NV**):* the 8-byte size prefix is bounds-checked against the file length before reading;
  header JSON is capped (bytes and depth) and parsed with a strict reader; every entry's
  `offset + size` is checked against the asar file size before any read; failures return a classified
  error and never crash or read out of bounds.
- *Residual:* a header within the caps that is semantically wrong is reported as-is; the inspector does
  not validate the asar against an external parser.

### T4 — Command execution / argument injection

- *Attack:* an inspected path containing shell metacharacters, newlines, or leading `-` is
  interpolated into a shell command, allowing injection or option smuggling into `--appimage-extract`.
- *Controls (**NV**):* child processes spawned with `execFile`/`spawn` and an argv array, never a shell;
  the AppDir/AppImage path is passed after `--` or as a validated argument and never as an option; the
  extraction runs with `cwd` set to the private temp dir (not the user's directory), so the runtime's
  `squashfs-root` output lands under our control.
- *Residual (documented):* `--appimage-extract` executes the AppImage's own native runtime code. That
  is not app code and not the Electron app, but it is untrusted native code the user chose to trust by
  supplying the file. `--app-dir` is the no-exec path for users who already have an extracted tree, and
  the docs must state this plainly. `[I]`

### T5 — Environment inheritance / hidden side effects

- *Attack:* the extraction child inherits the full host environment (including secrets) and could read
  or exfiltrate it, or the runtime writes outside its temp dir.
- *Controls (**NV**):* the extraction child is given a minimal environment (PATH-only or equivalent),
  not the parent env; extraction is confined to the private temp dir with `cwd` set there; the child is
  killed on timeout with SIGTERM then SIGKILL and reaped.
- *Residual:* the native runtime is not sandboxed; a malicious AppImage can still touch any file the
  user can. The inspector does not claim otherwise, and the `--app-dir` path avoids running it. `[I]`

### T6 — Truthfulness of the report (spoofable static markers)

- *Attack / hazard:* a name in the orchestrator bundle or a `.desktop` version field can be forged,
  renamed, or present for an unrelated reason. Reporting "guard present" as if it certified security is
  misleading.
- *Controls (**NV**):* the report lists **presence, byte size, and SHA-256** of the inspected artifacts
  and labels every orchestrator/orchestrator-marker result as *static presence* (an inference from the
  bytes), never as "verified guard", "secure", or "compliant". Version/hash fields are reported as
  read from the artifact, not asserted as authentic. The command makes no claim about live behaviour,
  network posture, or Freebuff's own security.
- *Residual:* a determined forger can craft a bundle whose strings match; the hash lets the user compare
  against a known-good artifact, it does not prove provenance. Stated in the report legend. `[I]`

### T7 — Product guardrails / ToS abuse

The inspector must remain static and refuse the following by design, per AGENTS.md "Product guardrails"
and baseline §T14 (**NV** against #29):

- **No launch-token extraction.** It never reads `FREEBUFF_LAUNCH_ID` from env, `/proc/<pid>/environ`,
  process memory, or a handoff file, and never derives or prints a launch id or cookie. Per #26, the
  0.0.213 build carries the launch id on stdin and deletes it from env, so no supported read exists.
- **No Desktop backend.** It never calls `/api/*`, `/healthz`, or any loopback Desktop route, never
  plants a `freebuff_launch_<port>` cookie, and never launches the Electron app
  (`--appimage-extract-and-run` / `AppRun` are out of scope).
- **No credential or config reads.** Never reads `~/.config/manicode`, keychain, `credentials.json`,
  or user settings. Inspection is confined to the supplied artifact.
- **No patching.** The inspector never writes to the inspected AppImage/AppDir; no file inside it is
  modified, and no binary is forked or rebuilt.
- **No bypass of `x-freebuff-launch-id`.** The report may *note* that the marker exists in the bundle;
  it must not use it or suggest a way to defeat the guard.

### T8 — Secret / log leakage

- *Attack:* an error path dumps env values, the full extraction listing, or user config paths into the
  report or logs.
- *Controls (**NV**):* errors carry classified messages and paths only, passed through `redactString`
  like the baseline; no env values are printed; the report contains only artifact-derived fields
  (versions, sizes, hashes, marker presence); logs are opt-in, bounded, and redacted. The report never
  includes the user's home path beyond the supplied input path.
- *Residual:* the report contains the caller-supplied input path verbatim; that is the caller's choice.

### T9 — Temp dir handling / cleanup

- *Attack:* a non-unique or world-readable temp directory lets a local process race the extraction or
  read its output; a failed extraction leaves a multi-hundred-MiB tree behind.
- *Controls (**NV**):* `mkdtemp` under the OS temp root, owner-only mode; cleanup runs in `finally`
  covering success, error, and timeout; no `squashfs-root` is ever created in the user's cwd.
- *Residual:* a hard kill (SIGKILL/power loss) can leave a temp dir; documented as a known leftover.

---

## 4. Scope note — why the inspector is static

Per the #26 teardown of Freebuff Desktop 0.0.213 (`docs/research/appimage-0.0.213.md`), the Desktop
has no supported external control surface: `/api/*` is guarded by a per-launch `x-freebuff-launch-id`
(or `freebuff_launch_<port>` cookie) with host/origin checks; `/healthz` requires the raw header; the
launch id rides stdin and is deleted from env; there is no handoff file; ACP is client-only; and the
three "MCP" surfaces are internal (consent bridge, cloud publish of the user's servers, harness thread
tools), none an endpoint a host could drive. A bridge that tried to use Desktop as a backend would have
to read another process's memory or drive Electron — both outside our guardrails.

The inspector therefore stays **static**: it reads the artifact and reports what is provably in the
bytes. It adds no Desktop backend, opens no socket, and does not run the app. The `--app-dir` mode is
the recommended way to inspect an AppDir extracted by hand, because it skips the one unavoidable
code-execution step (`--appimage-extract` runs the AppImage's native runtime).

---

## 5. Adversarial review register — PR #33 (feature, #29) and PR #34 (verification, #27)

First adversarial pass on `feat/29-appimage-inspect` at `d8ff94d` (2026-12-29, `/tmp/fb-appimage-review`:
`npm ci --ignore-scripts` 0 vulns, build clean, **92/92 tests**). Findings F1–F5 were posted as a
severity-tagged review on PR #33 (`gh pr review 33 --comment`); V1–V4 on PR #34. Status legend:
**Resolved** = fixed and re-verified; **Open** = fix requested, not yet landed; **Accepted** = residual
risk documented.

| Ref | PR | Severity | Finding | Status | Where |
| --- | --- | --- | --- | --- | --- |
| F1 | #33 | Medium | `runExecutable` spawned the untrusted AppImage runtime with the full host env; a fake AppImage echoing `$FB_TEST_SECRET` on `--appimage-version` landed in the report as `runtimeVersion`. Contradicts "no environment secrets are printed". | **Resolved** in `e26cfd7` — `minimalRuntimeEnv` (PATH/HOME/TMPDIR/LANG only) for both runtime calls; `runtimeVersion` sanitized; re-verified at `bcaa8bb` (no secret in text/JSON) | `src/appimage.ts` `minimalRuntimeEnv` |
| F2 | #33 | Medium | Extraction timeout sent one SIGTERM only: a runtime with `trap '' TERM` ran past `timeoutMs=1000` (6,056 ms measured), and a background grandchild from the extractor survived after return. | **Resolved** in `e26cfd7` — `spawn` with `detached` + process-group SIGTERM→SIGKILL; re-verified at `bcaa8bb` (timeout error, grandchild dead, 0 leftover temp dirs; regression test asserts <3 s) | `src/appimage.ts` `runExecutable` |
| F3 | #33 | Medium | No cap on extracted-tree bytes or file count: a 2 GiB SquashFS payload can expand inside the 90 s window and fill the temp filesystem before any check. | **Resolved** in `e26cfd7` — `assertExtractedTreeWithinLimits` (100k entries / 4 GiB) fails + cleans up; re-verified at `bcaa8bb` (`maxEntries:10` → `appimage_failed`, 0 leftovers) | `src/appimage.ts` `assertExtractedTreeWithinLimits` |
| F4 | #33 | Low/Medium | Terminal/ANSI injection: `\x1b` sequences in `.desktop` `Name`/`Exec` and asar `package.json` `name` reached text output raw (JSON escapes them correctly). | **Resolved** in `e26cfd7` — `stripControlChars`/`sanitizeField` applied to desktop entry, package.json, warnings; re-verified at `bcaa8bb` (no raw ESC in text) | `src/appimage.ts` `sanitizeField` |
| F5 | #33 | Low | AppDir inputs hash `app.asar` / `orchestrator.js` and read `.desktop` with no size cap (symlinks followed via `statSync`). | **Resolved** in `e26cfd7` — size caps (asar 512 MiB, orchestrator 256 MiB / 64 MiB scan, desktop 64 KiB) and `containedPath` realpath containment; re-verified at `bcaa8bb` (escaping symlink rejected, no hash) | `src/appimage.ts` `containedPath` |
| F6 | #33 | — | PR #33 later commit `dd12695` added a clearer "not a valid type-2 AppImage" error for non-ELF/non-magic inputs. | **Verified** `dd12695` (UX fix, no security impact) | `src/appimage.ts:484-489` |
| V1 | #34 | Low | Account-specific home path in the public verification report (`/home/prince…/Downloads/...`). | **Resolved** at `996f3c5`, re-verified at #34 head `27c1935` — now `~/Downloads/...` | `docs/verification/v0.2.0-appimage.md:5` |
| V2 | #34 | Nit | "source is printed as provided" wording — `source` actually goes through `redactString`. | **Resolved** at `996f3c5`, re-verified at #34 head `27c1935` — wording corrected | `docs/appimage.md` |
| V3 | #34 | Low | Verification covered happy paths/malformed input but not hostile artifacts (F1–F4 behaviors). | **Resolved** at `996f3c5`, re-verified at #34 head `27c1935` — limitations/controls section added referencing the 96/96 suite; Capy's hostile repros recorded in §6 | `docs/verification/v0.2.0-appimage.md` |
| V4 | #34 | Nit | Runbook §3 extracts with the AppImage runtime before recommending `--app-dir`; worth naming that step as the risky one. | **Resolved** at `996f3c5`, re-verified at #34 head `27c1935` — §3 now names `--appimage-extract` as the only risky step and prefers `--app-dir` for untrusted files | `docs/runbooks/appimage-inspect.md` |

**Controls verified at `d8ff94d` (no finding):** no shell (`execFile` argv; path is argv[2]); asar
reader bounds (prefix 4, header ≤ 64 MiB, length consistency, `offset+size` vs file length, unsafe
segments and `unpacked` rejected; tests cover truncated header / bad JSON / out-of-range offset /
traversal); `mkdtemp` temp dir, `0700`, cleanup in `finally`, original never chmodded; no `/api`,
`/proc/*/environ`, `~/.config`, credential, or launch-token reads and no network calls in
`src/appimage.ts`; markers labelled as static string checks in text output and docs; exit codes
0/1/2 match docs.

**Blockers: none remaining.** F1–F5 were fixed in `e26cfd7` and re-verified at PR #33 head `bcaa8bb`
(2026-12-29/30). **PR #33 has since merged into `dev` as `0e644b0`** (merge of `bcaa8bb`); the
independent re-run at `0e644b0` in §6 is the merged-tree evidence. V1–V4 were addressed in PR #34
first at `996f3c5` (rebased on `bcaa8bb`) and, after a further rebase, re-verified at #34 head
`27c1935`. PR #33 has no open security findings from #28; PR #35 (this document) has none either.
The `src/appimage.ts` controls described as **NV** in §3 were verified in the pass over `e26cfd7` and
its merged form (`0e644b0`), so no **NV** item from §3 remains unverified.

**Resolution pass (2026-12-29/30, third pass).** PR #33 head `bcaa8bb` adds `minimalRuntimeEnv`,
`detached` spawn with process-group SIGTERM→SIGKILL, `assertExtractedTreeWithinLimits`, and
`stripControlChars`/`sanitizeField` + `containedPath`. Independent repros run against the built
`bcaa8bb` tree: F1 no secret and no raw ESC in text/JSON (`runtimeVersion` → `"Version: RED"`);
F2 timeout rejected with the background grandchild dead and 0 leftover temp dirs; F3
`maxEntries:10` rejected with `appimage_failed` and 0 leftovers; F5 escaping `app.asar` symlink
rejected with `resources/app.asar: missing or resolves outside the AppDir` and no hash. PR #34 head
`996f3c5` fixes V1 (`~/Downloads/...`), V2/V4 wording, and documents limits (V3). No source edits were
made by #28; code changes are the feature author's.

---

## 6. Verification log

| Check | Date | Result |
| --- | --- | --- |
| Threat-model draft written on `docs/28-appimage-threat-model` from `dev` (`aed7b0f`) | 2026-12-29 | draft `[V]` |
| PR #33 feature branch `d8ff94d`: `npm ci --ignore-scripts`, build, `npm test` | 2026-12-29 | 0 vulns; build clean; **92 pass / 0 fail** `[V]` |
| F1 repro (fake AppImage echoes `$FB_TEST_SECRET` on `--appimage-version`) | 2026-12-29 | secret printed in `runtimeVersion` (text + JSON) `[V]` |
| F2 repro (fake extractor `trap '' TERM`, `timeoutMs=1000`) | 2026-12-29 | resolved after 6,056 ms; background grandchild alive after return `[V]` |
| F4 repro (AppDir with ESC in `.desktop` `Name` + asar `package.json` `name`) | 2026-12-29 | 2 raw ESC bytes in text output; JSON escaped `[V]` |
| PR #34 verification report + runbook read against `d8ff94d` | 2026-12-29 | matches artifact facts; V1–V4 raised `[V]` |
| PR #33 fix commit `dd12695` (invalid AppImage error wording) | 2026-12-29 | diff reviewed; UX-only `[V]` |
| PR #33 head `dd12695` (current): `npm ci --ignore-scripts --no-audit --no-fund`, `npm run build`, `npm test` in `/tmp/fb-pr33` | 2026-12-29 | 24 packages, 0 vulns; build clean; **92 pass / 0 fail** `[V]` |
| PR #33 head `dd12695`: grep `src/appimage.ts` for `env:`, `detached`, `SIGKILL`, tree caps | 2026-12-29 | none present → F1–F3 still open `[V]` |
| Docs branch `docs/28-appimage-threat-model` (`d73c521`): `npm ci --ignore-scripts`, `npm test` | 2026-12-29 | **86 pass / 0 fail** (branch has baseline tests only, no `test/appimage.test.ts`) `[V]` |
| PR #34 head `780662b` re-read (`docs/verification/v0.2.0-appimage.md:5`) | 2026-12-29 | home path still present → V1 open `[V]` |
| PR #33 head `bcaa8bb` (fix `e26cfd7`): `npm ci --ignore-scripts --no-audit --no-fund`, `npm run build`, `npm test` in fresh worktree | 2026-12-30 | 24 packages, 0 vulns; build clean; **96 pass / 0 fail** `[V]` |
| PR #33 head `bcaa8bb` repros F1/F4 (fake AppImage echoes `$FB_TEST_SECRET`, ESC/BEL on `--appimage-version`) | 2026-12-30 | no secret leaked; `runtimeVersion` = `Version: RED`; no raw ESC `[V]` |
| PR #33 head `bcaa8bb` repro F2 (`trap '' TERM`, `(sleep 600) &`, `timeoutMs=1000`) | 2026-12-30 | timeout error; grandchild dead; 0 leftover temp dirs; regression test asserts <3 s `[V]` |
| PR #33 head `bcaa8bb` repro F3 (40-file fake, `extractLimits:{maxEntries:10}`) | 2026-12-30 | `appimage_failed: Extracted tree exceeds the safety limit of 10 entries`; 0 leftovers `[V]` |
| PR #33 head `bcaa8bb` repro F5 (AppDir with `app.asar` symlinked outside root) | 2026-12-30 | `ok:false`; no asar hash; warning `resources/app.asar: missing or resolves outside the AppDir` `[V]` |
| PR #34 head `996f3c5` re-read (verification doc + runbook) | 2026-12-30 | V1 fixed (`~/Downloads/...`), V2/V4 wording fixed, V3 limits section added; rebased on `bcaa8bb` `[V]` |
| Independent re-run at merged `dev` `0e644b0` (= `bcaa8bb`), `/tmp/fb-appimage-review` | 2026-12-30 | 0 vulns, build clean, **96/96 tests**; F2 TERM-ignoring extractor rejected in **1,538 ms** (`timeoutMs=1000`), grandchild gone; F1 `HOME=TMPDIR=<temp workdir>`, 0 secret hits; F4 0 ESC bytes; F5 `orchestrator.js` symlink → outside-AppDir error and 300 MiB sparse file → "too large (314572800 bytes; limit 268435456)"; 0 temp dirs left `[V]` |
| Merged `dev` `0e644b0` fresh clone (`/tmp/fb-capy-dev`): `npm ci --ignore-scripts --no-audit --no-fund`, `npm run build`, `npm test` | 2026-12-30 | 24 packages, 0 vulns; build clean; **96 pass / 0 fail** `[V]` |
| Merged `dev` `0e644b0`: targeted regressions `tsx --test --test-name-pattern` for F1/F4 `runtimeVersion` env/control sanitization and F2 grandchild reaping | 2026-12-30 | both pass (2/2) `[V]` |
| PR #34 head `27c1935` (rebased after `996f3c5`; `996f3c5` no longer an ancestor): re-read verification doc, `appimage.md`, runbook §3 | 2026-12-30 | V1 `~/Downloads/...` (line 5), V2 redaction wording, V3 limits/96-suite section, V4 "only risky step is `--appimage-extract`" all present `[V]` |
| PR #33 state / PR #34 state at close of #28 pass | 2026-12-30 | #33 MERGED (`0e644b0`); #34 OPEN at `27c1935`; #35 OPEN at `b7fd2bc` → this commit `[V]` |
| PR #34 merged; PR #35 branch rebuilt docs-only on `dev` | 2026-12-30 | #34 MERGED as `fa28ea9` (head `21c59ae`); this branch now changes only `docs/security/threat-model-addendum-appimage.md` on `dev` `fa28ea9` (unrelated copies of PR #32/#33 files from `082be6e` dropped) `[V]` |

Update this table after each review pass and when #33/#34 merge.

---

## 7. Extension — `appimage diff`, saved-report inputs, CI and release tooling (v0.3.0–v0.6.0)

Scope: additions since the original inspector review — offline `appimage diff` and policy flags
(#43/#51, #68/#74), saved-report JSON baselines (#87/#91, #92/#93, #99/#100, #101/#102), release
verification script (#69/#76, #103/#108), push-only CodeQL and CI supply-chain hardening
(#44/#55, #70/#77), and the release runbook (#88/#95). Lead-authored extension with Capy active
review; review history is in §7.3.

### 7.1 Assets and trust boundaries

| Asset | Why it matters | Boundary |
| --- | --- | --- |
| Saved report JSON | Untrusted file passed as a diff input; can carry arbitrary strings, nested data, prototype keys, secrets | `parseInspectReportJson` (bounded read, strict validation, sanitization) |
| Diff output / `--json` | Untrusted artifact and report strings rendered in terminal or CI logs | `sanitizeField` in diff values/notes/warnings and text formatter |
| CI gate semantics | `--fail-on-change` / `--fail-on-signal` exit 3 must reflect real inspection state | `expected` tagging, precedence `2 → 1 → 3 → 0`, `ok` normalization |
| Release/CI configuration | Workflow supply chain and release checks must not be bypassed by tag-pinned actions or dangerous triggers | pinned SHA audit, read-only permissions, push-only CodeQL, release script |
| Maintainer local checkout | `verify:release` runs repo checks/commands | read-only static checks; documented ignored `dist/` refresh; no network/git/tag/push |

### 7.2 Threats and controls (T10–T19)

| ID | Threat | Controls | Residual |
| --- | --- | --- | --- |
| T10 | Report-file DoS / TOCTOU: giant report, huge strings, deep/nested buildInfo, changing file between stat and read | 1 MiB bounded `openSync`/`readSync` loop (stat only fast-reject), raw strings ≤ 4096, raw keys ≤ 512, resources ≤ 500, warnings ≤ 200, buildInfo depth 3 / 30 kept keys / 30 items / 200-char + `…[truncated]` marker, raw limits enforced before redaction | Local file can still be swapped by same-user attacker; no resource exhaustion beyond caps |
| T11 | Prototype pollution / key collision in `buildInfo` | Keys sanitized before dangerous-name check (`__proto__`/`constructor`/`prototype` skipped even when zero-width obfuscated), distinct raw keys that sanitize to the same safe key keep the first sanitized entry, 30-key cap after filtering, null-prototype maps and null-proto stable stringify | Exact duplicate JSON keys keep the last value per `JSON.parse` (before key sanitization); crafted reports are untrusted static data |
| T12 | Sensitive data in report `buildInfo`/fields or parse errors | Sensitive key names (`password`, `passwd`, `secret`, `token`, `api[_-]?key`, `authorization`, `cookie`, `fingerprint`) → `[redacted]` before recursing; all strings `sanitizeField`/control-strip/redact; report `source` is replaced with the report path for display (sanitized; appears in diff `before`/`after` sides JSON, never compared); `extractedDir`/unknown fields dropped; malformed JSON returns fixed `Invalid inspection report JSON` (no parser snippets) | Values under non-sensitive-looking keys are only pattern-redacted; saved reports are untrusted static data |
| T13 | Report spoofing / overclaiming | `ok` normalized `false` if any warning level is `error`; reports are never executed; docs state static diff is not proof of authenticity/behavior; mixed-kind `kind` is a signal; `expected` tags drive `--fail-on-signal` | A crafted report can describe fake inspection data; diff proves only what inputs say |
| T14 | Report side effects/execution | `.json` regular files parsed only (no runtime/extraction/temp dirs); directories named `.json` still AppDir; same-path shortcut reads once | `.json` extension reserves report parsing; `.json`-named AppImage would be parsed as JSON and rejected |
| T15 | Exit-code/policy confusion | Precedence 2 (usage incl. both policy flags or `--json`+`--markdown` on inspect/diff) → 1 (thrown failure stderr-only or completed `ok:false` report printed FAILED) → 3 (policy) → 0; both policy flags usage error before inspection; report printed (text/JSON/Markdown) + one-line stderr diagnostic; tests + fuzz invariants | Downstream CI must treat exit 3 as policy finding and read report output |
| T16 | Terminal/control/Markdown injection through diff/inspect output | All change values/paths/notes/warnings/text sanitized (ANSI/control/bidi stripped, redacted, capped); fuzz tests assert no raw controls/bidi or secret-shaped values in text/JSON across 24 pairs of varied schema-valid reports; `--markdown` (inspect and diff) collapses newlines/tabs, emits HTML entities for Markdown/HTML metacharacters (ampersand, angle brackets, pipes, backticks, backslash, emphasis/bracket/tilde characters and `@`) on every untrusted field/cell including `kind`/warning `level`, neutralizes bare `scheme://`/`www.` autolinks (`&#58;`/`&#46;`, preserving `www.` case), renders every `@` as `&#64;<wbr>` so email-like/prerelease identity values cannot become `mailto:` links, double-quotes/escapes diff strings (empty `""`) to keep boolean/null/number/string values distinct, encodes string spaces/markers/backslashes injectively (space → `␣` via `&#9251;`, literal U+2423 → `\␣`, literal `\` → `\\`) so runs/markers/escapes stay unambiguous through Markdown/HTML, and keeps sanitized limits (diff values ≤600 chars; source 500, identity 200/80/200, warnings 650; inspect resources capped at 100 rows); GitHub GFM render check of hostile diff sample showed 0 anchors and 0 raw `<script>` with literal URLs/quotes/emails and distinct `"a␣b"`/`"a\␣b"` and `"x\\y"`/`"x\\\\y"` cells (14 rows, 4 tables); deterministic `test/markdown-fuzz.test.ts` (#141) fuzzes 32 seeded hostile report pairs plus all-fragment/enum-cast/>100-resource coverage cases, asserting deterministic GFM with no raw controls/bidi/zero-width, no raw `http(s)://`/`www.`/`@`, no raw `<`/`>` except static `&#64;<wbr>`, consistent pipe counts per table group, and distinct cells for scalar types, space runs, literal `␣` and backslashes within a <300 ms fuzz loop | JSON/Markdown consumers must treat strings as untrusted display data; Markdown output is GFM-specific (raw source entity/tag-encoded; static `<wbr>` is stripped by GitHub's renderer but breaks autolink text runs) |
| T17 | CI supply chain / workflow abuse | `verify:release` audits `ci.action_pins` via a context-aware YAML subset scanner (`src/workflow-audit.ts`): full 40-hex SHA + `vX.Y.Z` comment (three components + boundary); `uses` only in step and reusable-workflow job mappings (ignores `env`/`with`); quoted keys and single/multi-line flow mappings (quote detection only at YAML scalar boundaries, so plain-scalar apostrophes do not hide fields); continued scalar values; per-entry comment attribution; block-scalar bodies skipped by content boundary; same-indent step sequences and next-line flow collections for `jobs:`, job values and `steps:` resolved (unscanned flow collection adds a pin issue); digest-pinned `docker://...@sha256:<64 hex>` accepted. `ci.workflow_triggers` rejects `pull_request_target` in top-level `on` scalar/sequence/mapping/quoted-key forms, including values starting on the line below `on:`, multiline flow and zero-indented block sequences. `ci.workflow_permissions` requires explicit top-level `permissions:` in every workflow, allows only read-only top-level scopes (`read`/`none`, `read-all`, `{}`), permits narrow job-level writes (e.g. CodeQL `security-events: write`), forbids `write-all` anywhere, and rejects malformed scope names/access values (spelling only, not a GitHub scope allowlist), invalid shapes, flow entries missing access, duplicate/empty top-level blocks while ignoring comments, block-scalar bodies and `permissions` keys inside `env`/`with`/steps; handles quoted scalars, multiline flow mappings and flow-style job mappings. `ci.dependabot` requires `.github/dependabot.yml`/`.yaml` `version: 2` with `updates:` block entries (including same-indent sequences) for `npm` and `github-actions`, each targeting `target-branch: dev`, rejecting nested mappings not directly under `updates:` (comments/quoted scalars handled). All three workflow checks and `ci.dependabot` explicitly reject unmodeled YAML constructs — document separators (`---`/`...`), anchors (`&name`), aliases (`*name`), merge keys (`<<:`), explicit tags (`!tag`/`!!str`/`!<...>`) and top-level directives (`%YAML`/`%TAG`) — outside comments, block-scalar bodies and quoted strings/globs, so hidden mappings cannot bypass the audits. Deterministic `test/audit-fuzz.test.ts` (#157) fuzzes workflow/Dependabot audits with seeded valid variants, security injections and hostile documents, asserting no throws, deterministic outputs, bounded issue strings and fail-closed injections within a <300 ms loop. Unsupported-YAML detection scans YAML structurally: block keys/values and sequence items, flow collections via `parseFlowNodeAt` (including implicit mapping items in flow sequences), explicit-key `?` indicators normalized before token checks, multi-line quoted scalar state carried through comment removal, and plain-scalar continuation lines skipped by owning indent; plain scalar text is not scanned for anchors/aliases/merge keys (so scalar punctuation and shell-quoted decoys stay valid while flow entries after plain-scalar punctuation are still checked); `parseBlockScalarHeader` accepts both indicator orders (`\|+2`/`\|2+`, `>+2`/`>2+`). Workflow permissions are read-only at top level; push-only CodeQL pinned v4.39.7 peeled commit with least-privilege job permissions; Dependabot targets `dev`, minor/patch grouped, majors separate (effective once on default branch; see `docs/ci.md`) | Compromised upstream action SHA or GitHub platform compromise out of scope; scanner is a heuristic YAML subset parser, not a complete YAML/CI security parser (scanner remains a heuristic YAML subset parser; document separators, anchors, aliases, merge keys, explicit YAML tags and top-level directives are rejected explicitly, while other unusual constructs outside the rejected set are not modeled and may go undetected; flow-style dependabot updates are rejected as non-block); CodeQL not required on PRs |
| T18 | Misuse of release verification script | Static checks read-only; gate commands use literal `spawnSync` argv (`npm run typecheck/test/build`, `npm pack --dry-run --json`), may refresh ignored `dist/`; the gate script itself makes no direct network requests, git/tag/push calls; `--appimage` asserts exit 0/`ok:true`/no warnings/`changed:false`, SHA-256 unchanged, no leftover temp dirs | Not a security audit or independent verification; needs dev deps (`tsx`) installed; `--appimage` executes the supplied AppImage runtime, which is not sandboxed or network-restricted and can make network requests or modify user files — inspect only trusted artifacts or run in a disposable VM/container |
| T19 | Parser exceptions / stack overflow leaking raw errors | Depth-3 objects/arrays become fixed `[depth-limit]` without traversal; parse/validation failures only `BridgeError('invalid_input')`; deterministic fuzz suites (#104) exercise 140 mutated reports, 120 malformed JSON strings and 24 varied schema-valid diff pairs in ~0.09–0.15 s added test-body runtime depending on load (well under #104's `<300 ms` budget; 118 tests at review time) | Deterministic fuzzing is bounded evidence, not a proof; no live signed-in Desktop/Freebuff run |

### 7.3 Review register additions (v0.5.0–v0.6.0)

| Ref | Source | Finding | Status | Where |
| --- | --- | --- | --- | --- |
| R1 | Lead review #90 / #92 | `JSON.parse` error messages included input snippets; malformed `.json` could echo arbitrary file bytes | **Resolved** in #92/PR #93 — fixed generic `Invalid inspection report JSON`; API + CLI tests assert secrets/paths not echoed | `src/appimage.ts` `parseInspectReportJson` |
| R2 | Lead review #99/#101 | Raw-key prototype check ran before `sanitizeField`; zero-width `__pro\u200bto__` could collapse to `__proto__`; normal object map | **Resolved** in #99/PR #100 (key sanitize-first, null-proto maps) + #101/PR #102 (sanitized-collision first-wins, 30-key cap after filter) | `sanitizeReportBuildInfoValue` |
| R3 | Capy active red-team in `/tmp/fb-capy-v050` (#90) — **Medium** | Saved-report `buildInfo` lacked key-name redaction (`password`/`apiKey` values appeared verbatim) | **Resolved** in #101/PR #102 — sensitive keys → `[redacted]` before recursion; tests cover top-level, nested, zero-width obfuscated keys; Capy re-check at `8674564`: approve | `sanitizeReportBuildInfoValue` |
| R4 | Capy #90 — Low | `ok:true` with error-level warnings trusted as OK | **Resolved** in #101/PR #102 — `ok = root.ok && no error warnings`; regression test | `parseInspectReportJson` |
| R5 | Capy #90 — Low | `statSync` then unbounded `readFileSync` TOCTOU | **Resolved** in #101/PR #102 — bounded `openSync`/`readSync` loop ≤ 1 MiB; stat only fast-reject | `readBoundedReportFile` |
| R6 | Capy #90 — Low | Sanitized key collisions overwrote silently; 30-key slice before filtering | **Resolved** in #101/PR #102 — sanitize first, sanitized-collision first-wins, cap after filtering; test | `sanitizeReportBuildInfoValue` |
| R7 | Capy #90 — Low docs | Research §5 missing saved-report buildInfo path; runbook dev sync refspec ambiguous | **Resolved** in #101/PR #102 — §5 updated; explicit `refs/heads/main:refs/heads/dev` | research doc, runbook §5 |
| R8 | CodeRabbit PR #98 (10 minor) | Depth-3 stringify traversed untrusted subtree (stack overflow/raw TypeError); `desktop.exec` cap 200 vs inspector 300; buildInfo truncation marker mismatch (`…` vs `…[truncated]`); sensitive keys; unbounded raw string work before redaction; runbook fetch/recovery/tag/sync steps; TEAM pending wording; research `mkdir out` | **Resolved** in #101/PR #102 — `[depth-limit]` marker, exec 300, `…[truncated]` idempotent roundtrip, raw 4096/512 bounds, runbook/tag fail-fast/sync/fetch fixes, TEAM pending wording, `mkdir -p out \|\| exit 1`; regression tests incl. long exec/buildInfo roundtrip SAME | `src/appimage.ts`, `docs/runbooks/release.md`, research doc, `TEAM.md` |
| R9 | CodeRabbit PR #80 (7 findings, v0.4.0) | Gating examples used non-executable `./dist/cli.js`, missing `out/` dir, no `*)` case fallback, signal field in expected example, link parser angle/balanced-paren gaps, version assertion too loose, outcome wording | **Resolved** in #85/PR #86 — all validated and fixed; 29/29 gate at the time; see release notes v0.4.0 | `docs/research/appimage-change-tracking.md` §7, `src/release-check.ts`, release docs |
| R10 | CodeRabbit PR #113 round 1 (10 minor + 1 nitpick + #104 runtime warning, v0.6.0) | Action-pin audit missed quoted keys/flow mappings, accepted partial version comments and digest-pinned docker actions, scanned block-scalar script content; triggers only caught plain block mapping; TOML test used line regexes; diff fuzz accepted 12 near-identical reports; T12 table pipes broke Markdown; T11 duplicate semantics/T18 `--appimage` runtime scope/Capy review scope wording; fuzz runtime recorded as 0.36 s | **Resolved** in #114/PR #115 (`083875d`) — structured TOML subset parser + negative tests, schema-valid hostile diff pair generator with coverage assertions, runtime trimmed to <300 ms test bodies, doc corrections; OpenGrep `.exec` finding false positive (`RegExp.exec`, not `child_process`) | `test/examples.test.ts`, `test/report-fuzz.test.ts`, docs, initial `src/release-check.ts` scanner |
| R11 | CodeRabbit PR #113 round 2 (7 minor + 1 docs minor, v0.6.0) | Flow `uses` false positives in `env`/`with`; shared flow comments let one version comment satisfy multiple actions; continued `uses:` scalar flagged empty; block-scalar skip swallowed sibling keys after a sequence-item block scalar header; brace in plain scalar started flow buffering and hid later `uses`; TOML accepted leading-zero ints, `\/` escape, ancestor-scalar table paths; release notes claimed green checks for unopened final release PR head; trigger docs overclaimed coverage without multiline flow/zero-indented handling | **Resolved** in PR #116 — context-aware `src/workflow-audit.ts` (step/reusable-job mappings only, per-entry comments, continued scalars, content-boundary block scalar skipping, real flow-collection detection, multiline-flow and zero-indented trigger forms), hardened TOML parser + negative tests, pending-check wording and covered-form docs; tests expanded | `src/workflow-audit.ts`, `src/release-check.ts`, `test/release-check.test.ts`, `test/examples.test.ts`, release/verification docs |
| R12 | CodeRabbit PR #113 round 3 (5 code + 2 docs minor, v0.6.0) | Same-indent step sequences bypassed `uses` audit; `on:` scalar/flow values starting on the next line were missed; apostrophe in plain scalar (Don't) opened a fake quote and hid later `uses`; next-line flow collections for `jobs:`/job values/`steps:` were skipped (fail-open); CHANGELOG/release notes claimed green merge-commit checks without recorded run IDs | **Resolved** in PR #117 (`5ce4ab8`) — YAML scalar-boundary quote detection, next-line `on:` scalar/flow/multiline trigger resolution, same-indent steps state with sibling/second-job fixtures, next-line flow collection resolution (with unscanned-flow pin issue fallback), recorded `64c3eed` CI/CodeQL run IDs; regression fixtures for each | `src/workflow-audit.ts`, `test/release-check.test.ts`, `CHANGELOG.md`, release/verification docs |
| R13 | CodeRabbit PR #124 (3 minor) + reviewer inline comments (2), v0.7.0 | Markdown diff printed boolean `true` and string `"yes"` identically (also `null` vs `"(absent)"`); 180-char Markdown cutoff could hide differences near the end of valid values; bare `https://`/`www.` values rendered as clickable GFM autolinks; `side.kind` and `warning.level` were interpolated raw into tables | **Resolved** in #125/PR #126 — strings double-quoted (empty `""`), values keep sanitized diff limits (≤600 chars), `scheme://`/`www.` colon/dot entity-encoded (`&#58;`/`&#46;`), `kind`/`level` escaped; tests expanded to 121 (AppImage 22); GitHub GFM render check produced 0 anchors / 0 raw `<script>` with literal URLs/quotes | `src/appimage.ts`, `test/appimage.test.ts`, `docs/appimage.md`, release notes |
| R14 | CodeRabbit PR #124 round 2 (3 minor), v0.7.0 | Space runs in string values (`"a  b"` vs `"a b"`) collapsed in Markdown/HTML and looked identical; `www.` replacement lowercased prefix so `WWW.` vs `www.` lost case-only differences; identity cells joined `name@version` formed GFM email autolinks (`mailto:`) for prerelease versions ending in a letter (`0.8.0-beta`) and email-like values despite `&#64;` entity | **Resolved** in #127/PR #128 — spaces in string values render as visible `␣` (`&#9251;`), `www.` callback preserves case (`WWW&#46;` vs `www&#46;`), every `@` becomes `&#64;<wbr>` (entity + static word-break element) so GFM renders literal `@` without mailto links; docs identity examples updated; GFM render check with prerelease/email-like/spaces/WWW: 0 anchors, 0 raw `<script>`, literal text, visible `a␣␣b` vs `a␣b` | `src/appimage.ts`, `test/appimage.test.ts`, `docs/appimage.md`, release notes |
| R15 | CodeRabbit PR #124 round 3 (1 minor), v0.7.0 | Literal U+2423 `␣` in a string value collided with the encoded-space marker (`"a b"` and literal `"a␣b"` both rendered `"a␣b"` after entity decoding) | **Resolved** in #129/PR #130 — injective string encoding (literal `\` → `\\`, literal U+2423 → `\␣`, space → `␣` via `&#9251;`); regression cases `"a b"` vs `"a␣b"` and single/double backslash; GFM render check shows distinct `"a␣b"`/`"a\␣b"` and `"x\\y"`/`"x\\\\y"` cells, 0 anchors/0 raw `<script>` | `src/appimage.ts`, `test/appimage.test.ts`, docs |
| R16 | Pi active reviews of PRs #142/#143/#147 (beam) + CodeQL dev analysis `2523497073` (v0.9.0) | CodeQL flagged open high `js/bad-tag-filter` alert #3 in the new `test/markdown-fuzz.test.ts` coverage regex (missing case-insensitive match); Pi review notes: workflow/Dependabot audits strict on multi-document YAML and flow-style `updates:` (documented), fuzz `<300 ms` wall-clock assertion passed comfortably, input-fragment coverage vs per-output rendered invariants distinction | **Resolved** in #146/PR #147 — added `/i` to the coverage regex; dev push `46b71b5` CodeQL analysis `2523532607` 0 results, alert #3 `fixed`, 0 open alerts. Pi APPROVE on #142/#143/#147; all review notes non-blocking/documented | `test/markdown-fuzz.test.ts`, `docs/ci.md`, release/verification docs |
| R17 | CodeRabbit release PR #149 (12 minor/trivial, v0.9.0) | Workflow audit treated `env`/`with` `permissions` keys as declarations and missed flow-style job `permissions`; quoted scalar `read-all`/`write-all` failed; multiline flow mappings failed; flow entries missing access passed; Dependabot rejected same-indent `updates:` sequences and accepted nested mappings; Markdown fuzz collision inputs had unique prefixes masking suffix loss; docs overclaimed fail-closed YAML and invalid-scope detection; duplicate verification links | **Resolved** in #150/PR #151 — context-aware workflow/job-only permission scan with flow-job traversal, quoted scalars, multiline flow mapping collection, missing-access rejection; same-indent sequences accepted and nested `updates:` shape rejected; prefix-free randomized collision test with `&`/entity pairs; docs narrowed (unmodeled YAML may go undetected, scope spelling only) and duplicate links removed; regression tests added | `src/workflow-audit.ts`, `test/release-check.test.ts`, `test/markdown-fuzz.test.ts`, docs |
| R18 | Pi active reviews of PRs #158/#159 (beam), v0.10.0 | PR #158 low-severity false positive: single-quoted shell decoy inside a plain scalar (`run: echo '<<: *decoy'`) reported as anchor/alias; PR #159 no blocking findings (fuzz determinism/timing/assertion quality verified) | **Resolved** in `e820232` — space-preceded quote masking inside plain scalars plus structural-boundary token/merge-key detection and shell-quote/contraction/flow regression tests; Pi APPROVE both PRs; 129/129 tests, 22/22 static, audit-fuzz <300 ms | `src/workflow-audit.ts`, `test/release-check.test.ts`, `test/audit-fuzz.test.ts` |
| R19 | CodeRabbit release PR #162 rounds 1–2 (11 findings total, v0.10.0) | Round 1: plain-scalar quote masking could hide later flow anchors/aliases (`env: { A: foo 'bar, B: &base value, C: *base }`) and flow-job `bad: &job {permissions: write-all}`; multi-line quoted scalars falsely flagged; punctuation inside plain scalars (`feature-*suffix`, `ls -- *test.ts`) treated as node boundary; `parseBlockScalarHeader` missed `\|+2`/`>+2` indicator order. Round 2: explicit-key anchors (`? &base FOO`, flow `{ ? &base FOO : value }`) missed; `cleanWorkflowLines` dropped comment-like closing quote lines (`# "`) leaving quote state open and hiding subsequent anchored jobs; plain-scalar continuation lines (`name: build` + `&test`) falsely flagged; implicit flow-sequence mappings (`[ os: &runner ubuntu, os: *runner ]`) missed; unescaped `\|` in T17/R19/TEAM table rows split cells | **Resolved** in #163/PR #164 (round 1: structural YAML node scanning, plain scalar content not token-scanned, header accepts both indicator orders) and #165/PR #166 (round 2: explicit-key normalization, quote state preserved through comment handling, plain-scalar continuation indent tracking, implicit flow-sequence mapping audit, table pipes escaped); regression tests cover all findings | `src/workflow-audit.ts`, `test/release-check.test.ts`, `docs/security/threat-model-addendum-appimage.md`, `TEAM.md` |
| R20 | Pi active reviews of PRs #171/#172 (beam), v0.11.0 | PR #171 `verify:release --json`: no blocking findings (schema/order/determinism, version null on missing/invalid package.json, exit codes 0/1/2, usage errors unchanged, adversarial probes pass); PR #172 conformance corpus: no findings (13/13 targeted, corpus meaningful/non-vacuous, 133/133 tests, docs accurate) | **Recorded** — APPROVE both PRs; tests 133/133, static 22/22, release gate 33/33 | `test/audit-conformance.test.ts`, `test/release-check.test.ts`, release/verification docs |
| R21 | CodeRabbit release PR #175 (1 minor, v0.11.0) | On npm 10.9.x, `npm run verify:release -- --json` prints a run-script banner on stdout before the JSON report, breaking pipelines such as `\| jq` (npm 12 sends notices to stderr) | **Resolved** in #176/PR #177 — JSON pipeline examples/guidance changed to `npm run --silent verify:release -- --json` in docs/ci, CHANGELOG [0.11.0], release runbook and release notes; pack sizes remeasured; no code/behavior change | `docs/ci.md`, `CHANGELOG.md`, `docs/runbooks/release.md`, `docs/release-notes-v0.11.0.md` |
| R22 | Pi active reviews of PRs #182/#183 (beam), v0.12.0 | PR #182 explicit YAML tags/directives: no findings (detection wired at block+flow boundaries, decoys handled, T17 updated, 13/13 targeted, 133/133 tests, 22/22 static); PR #183 JSON schema contract: no findings (schema constraints match report, validator meaningful with negative samples, 14/14 targeted, 134/134 tests, docs/counts accurate) | **Recorded** — APPROVE both PRs; static 22/22, full release gate 33/33 | `test/audit-conformance.test.ts`, `test/release-check.test.ts`, `docs/verify-release.schema.json`, release/verification docs |
| R23 | CodeRabbit release PR #186 (2 minor, v0.12.0) | Implicit flow-sequence mapping split valid plain scalar `[foo:!bar]` at colon and flagged `!bar` as tag; README claimed `v0.12.0` released/current on main before tag existed | **Resolved** in #187/PR #188 — implicit pairs require valid YAML mapping separator (colon followed by whitespace/flow indicator/end), regression `[foo:!bar]` accepted while `[os: !!str x]`/anchors still rejected; README now states release pending tag (prepared 2027-01-01) and points to GitHub Releases for latest tagged release while preserving `verify:release` patterns | `src/workflow-audit.ts`, `test/audit-conformance.test.ts`, `test/release-check.test.ts`, `README.md` |
| R24 | Pi + DeepSeek freepi active reviews of PRs #193/#194 (v0.13.0) | No findings/blockers: `doctor --json` schema matches `DoctorReport` and shared validator supports enum/pattern (PR #193; 21/21 targeted, 135/135 tests, 22/22 static, live CLI JSON validated, 9/9 mutation probes rejected); AppImage inspect/diff schemas match `AppImageInspectReport`/`AppImageDiffReport`, strict SHA-256/kind/nullable-value constraints, 15 negative samples (PR #194; 24/24 AppImage, 136/136 tests, 22/22 static, saved-report round-trip validated) | **Recorded** — APPROVE both PRs; no attack-surface change (contracts/tests/docs only, repo-local schemas validated by dependency-free test subset; no emitted field changes) | `docs/doctor.schema.json`, `docs/appimage-inspect.schema.json`, `docs/appimage-diff.schema.json`, `test/schema-validator.ts`, `test/doctor.test.ts`, `test/cli.test.ts`, `test/appimage.test.ts` |
| R25 | CodeRabbit release PR #197 (1 valid test-only, v0.13.0) | `test/schema-validator.ts` used inherited-property lookup (`schema.properties?.[key]`), so extra own `constructor`/`toString`/`__proto__` fields selected `Object.prototype` members as child schemas and bypassed `additionalProperties: false` at root and nested objects (`flags`, `checks`, `markers`, diff `before`) | **Resolved** in #198/PR #199 — `Object.hasOwn(schema.properties, key)` guard before child schema selection; root/nested regression samples in verify-release, doctor and AppImage schema tests with valid controls preserved; test-only, no runtime/emitted change, total tests remain 136, pack remeasured | `test/schema-validator.ts`, `test/release-check.test.ts`, `test/doctor.test.ts`, `test/appimage.test.ts` |
| R26 | Pi + DeepSeek review attempts of PRs #204/#205 (v0.14.0) | Pi (beam) APPROVE both: PR #204 MCP output schemas match emitted `structuredContent` across all six tools/scenarios, 7/7 MCP, 137/137 tests, 22/22 static/52 md, JSON 22/22, pack 62/150,056/681,696 at PR head, no behavior change; PR #205 `docs.schemas` failure cases/file+reason/truncation/10 negative cases verified, 12/12 release-check, 138/138 tests, 23/23 static/52 md, JSON 23/23, pack 62/151,487/688,343 at PR head. DeepSeek freepi attempts failed HTTP 429 rate limits (retry after 06:22:57 / 06:33:25 UTC) — no verdict claimed | **Recorded** — Pi APPROVE both, no findings; full gate 34/34 (23 static + 3 commands + 4 pack + 4 AppImage); DeepSeek unavailable (429) | `src/mcp-server.ts`, `test/mcp-server.test.ts`, `src/release-check.ts`, `test/release-check.test.ts`, `docs/mcp.md`, `docs/ci.md` |
| R27 | CodeRabbit release PR #208 (2 minor/low-value docs, v0.14.0) | `[0.13.0]` Verification unpacked pack size drifted to `~692 KB` (actual tagged artifact 671,939 B); v0.14.0 verification/release-notes wording claimed pending `main` push CI/CodeQL "(0 results)" before those checks run | **Resolved** in #209/PR #210 — restored `~672 KB` consistent with `[0.13.0]` Added #189 bullet and v0.13.0 release notes; reworded to say run IDs and results are recorded on the release PR before tagging `v0.14.0`; docs-only, no code/schema/emitted change, tests remain 138, pack remeasured | `CHANGELOG.md`, `docs/verification/v0.14.0-mcp-output-schemas.md`, `docs/release-notes-v0.14.0.md` |
| R28 | Pi + DeepSeek review attempts of PRs #215/#216 (v0.15.0) | Pi (beam) APPROVE both: PR #215 `docs.verification` (missing/multiple/empty/whitespace/heading/README-link logic + 6 negatives verified, no false positive; 13/13 release-check, 139/139 tests, 24/24 static/54 md, JSON 24/24, pack 62/153,255/696,991 at PR head); PR #216 `docs.gate_counts` (staticTotal includes itself, full +11, regex/missing/mismatch messages, placed last, no off-by-one; 14/14 release-check, 140/140 tests, 25/25 static/54 md, JSON 25/25, pack 62/154,069/699,703 at PR head). DeepSeek freepi unavailable rest of UTC day: per-user daily cap ($0.50, HTTP 429 daily_cap) after earlier rate limits — no verdict claimed | **Recorded** — Pi APPROVE both, no findings; full gate 36/36 (25 static + 3 commands + 4 pack + 4 AppImage); DeepSeek unavailable (daily cap) | `src/release-check.ts`, `test/release-check.test.ts`, `docs/ci.md`, release/verification docs |
| R29 | CodeRabbit release PR #219 (2 actionable + 3 minor docs, v0.15.0) | `docs.verification` heading substring accepted `v0.15.01`/prerelease suffixes; README substring accepted plain code path or external URL containing record path; v0.15 gate wording claimed pending main-push CodeQL "(0 results)"; TEAM pattern not inline code | **Resolved** in #220/PR #221 — heading requires complete version token, README requires resolved Markdown link destination to record, pending CodeQL wording removed from CHANGELOG/verification/release notes, TEAM pattern inline-coded; regression cases added (longer/prerelease headings, plain path, external URL); docs/tests only, tests remain 140, pack remeasured | `src/release-check.ts`, `test/release-check.test.ts`, `CHANGELOG.md`, `docs/verification/v0.15.0-release-doc-contract-checks.md`, `docs/release-notes-v0.15.0.md`, `TEAM.md` |
| R30 | Pi + DeepSeek review attempts of PRs #226/#227 (v0.16.0) | Pi (beam) APPROVE both: PR #226 (schemaVersion 1 first field on doctor/inspect/diff reports, legacy saved reports normalize to 1, invalid 2/'1' rejected, schemas required+const 1, 48/48 targeted, 140/140 tests, 25/25 static/56 md, JSON 25/25, pack 62/155,635/708,333 at PR head); PR #227 (docs.schemas requires schemaVersion required/type number/const 1, four schemas gain type number, fixture + 4 negatives, 14/14 release-check, 140/140 tests, 25/25 static/56 md, JSON 25/25, pack 62/155,979/709,950 at PR head). DeepSeek freepi unavailable rest of UTC day: per-user daily cap ($0.50, HTTP 429 daily_cap) after earlier rate limits — no verdicts claimed | **Recorded** — Pi APPROVE both, no findings; full gate 36/36 (25 static + 3 commands + 4 pack + 4 AppImage); DeepSeek unavailable (daily cap) | `src/doctor.ts`, `src/appimage.ts`, `docs/*.schema.json`, `src/release-check.ts`, `test/doctor.test.ts`, `test/appimage.test.ts`, `test/cli.test.ts`, `test/release-check.test.ts` |

### 7.4 Review history and residuals

- **Lead reviews:** #46 (v0.3.0), #72 (v0.4.0), #90 (v0.5.0) recorded lead findings honestly when
  Capy was inactive; active Capy run later superseded the v0.5.0 part.
- **Capy:** active red-team run for v0.5.0 in paired-device workspace `/tmp/fb-capy-v050`
  — initial verdict "ship-ready with one Medium redaction gap" + Low findings; all fixed in
  #101/PR #102; re-check at `8674564`: **approve, no remaining findings** (non-blocking note:
  warnings-only diffs remain `changed:true` per documented diff semantics). Capy also approved this
  threat-model extension (PR #111) with four documentation nits, all applied; reviewed v0.6.0
  release prep (PR #112) with two doc nits, applied and re-checked **approve**; approved round-1
  follow-up PR #115 (`083875d`) after all CodeRabbit findings were fixed; round-2 PR #116:
  **approve**, no blocking findings; round-3 PR #117 review and v0.7.0 PRs #120/#121/#126/#128/#130
  timed out on the paired device (doctor OK), so **no Capy verdict is claimed for round 3 or v0.7.0
  PRs** (Capy did not independently review #103–#105 code).
- **CodeRabbit:** PR #80 (v0.4.0, 7 findings) fixed in #85/PR #86; PR #98 (v0.5.0, 10 findings)
  fixed in #101/PR #102; PR #113 (v0.6.0 release PR) round 1 (10 minor + 1 nitpick + #104 runtime
  warning) fixed in #114/PR #115, round 2 (7 minor + 1 docs minor) fixed in PR #116, and round 3
  (5 code + 2 docs minor) fixed in PR #117; PR #124 (v0.7.0 release PR) round 1 (3 minor + 2
  reviewer inline comments) fixed in #125/PR #126, round 2 (3 minor: visible whitespace, `WWW.`
  case, `@` mailto autolinks) fixed in #127/PR #128, and round 3 (1 minor: literal `␣` collision)
  fixed in #129/PR #130; stale `CHANGES_REQUESTED` reviews dismissed only after fixes with
  justifications recorded on PRs.
- **Pi / Codex:** Pi provider auth failed twice (401, no Nous Portal token) for v0.5.0; Codex hit
  per-user daily cap ($0.50, resets UTC midnight). No Pi verdict is claimed for v0.5.0/v0.6.0;
  lead-run verification records state that explicitly.
- **Unchanged residuals:** no live signed-in Freebuff/Freebuff Desktop run; `inspect`/`diff` are
  static and not a sandbox or signature verifier; extraction runs the AppImage runtime (`--app-dir`
  / VM for hostile files); markers can be spoofed/renamed; saved reports are untrusted static data;
  CodeQL is push-only, not required on PRs; no exhaustive fuzzing/proof.
- **Update trigger:** re-run this extension review when adding new diff input types, report fields
  consumed from JSON, workflow triggers/actions, or release-gate commands.

---

## 8. References

- [threat-model.md](threat-model.md) — baseline bridge threat model and findings register.
- [appimage-0.0.213.md](../research/appimage-0.0.213.md) — offline teardown (issue #26, Codex): guard
  markers, `requiresLaunchToken`, `x-freebuff-launch-id`, `freebuff_launch_`, stdin-only launch id.
- AGENTS.md — product guardrails (no credential/launch-token reads, no Desktop `/api/*`, no patching).
- Issue #28 — this addendum and the review register; PR #35 — this document; PR #33/#29 — feature; PR #34/#27 — independent verification.
- [release-notes-v0.5.0.md](../release-notes-v0.5.0.md), [verification/v0.5.0-baseline-diff.md](../verification/v0.5.0-baseline-diff.md) — saved-report baselines, Capy/CodeRabbit fixes, 111 tests/29-check gate.
- [release-notes-v0.6.0.md](../release-notes-v0.6.0.md), [verification/v0.6.0-ci-fuzz-threat-model.md](../verification/v0.6.0-ci-fuzz-threat-model.md) — CI pin audit, deterministic fuzz tests, example validation, #113 CodeRabbit triage.
- [runbooks/release.md](../runbooks/release.md), [ci.md](../ci.md) — release procedure, workflow pin audit, CodeQL/required checks.
- [appimage-change-tracking.md](../research/appimage-change-tracking.md) — diff field semantics, gating flags, saved-report inputs, upstream watch.
