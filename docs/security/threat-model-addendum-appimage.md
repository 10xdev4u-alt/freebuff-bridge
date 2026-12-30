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

## 7. References

- [threat-model.md](threat-model.md) — baseline bridge threat model and findings register.
- [appimage-0.0.213.md](../research/appimage-0.0.213.md) — offline teardown (issue #26, Codex): guard
  markers, `requiresLaunchToken`, `x-freebuff-launch-id`, `freebuff_launch_`, stdin-only launch id.
- AGENTS.md — product guardrails (no credential/launch-token reads, no Desktop `/api/*`, no patching).
- Issue #28 — this addendum and the review register; PR #35 — this document; PR #33/#29 — feature; PR #34/#27 — independent verification.
