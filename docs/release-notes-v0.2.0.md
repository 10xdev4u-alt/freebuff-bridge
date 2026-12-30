# Freebuff Bridge v0.2.0 — Freebuff Desktop 0.0.213 research + AppImage inspector

Released 2026-12-30 · [Repository](https://github.com/10xdev4u-alt/freebuff-bridge) (public) ·
[MIT License](../LICENSE)

> **Post-release update (2026-12-30):** the repository is public and hosted GitHub Actions is now
> green on both matrix jobs (`Node 22`, `Node 24`); required checks are enforced on `main` and
> `dev`. The billing-blocked notes below describe the v0.2.0 release window only; see the
> [v0.2.1 release notes](release-notes-v0.2.1.md) and [docs/ci.md](ci.md) for current CI status.

The second preview looks at Freebuff Desktop 0.0.213 from the outside. It adds an **offline, static
AppImage inspector** and a teardown of how the 0.0.213 AppImage is put together, without adding a
Desktop backend, without extracting launch tokens, and without calling Desktop `/api/*`.

The CLI bridge from v0.1.0 is unchanged in behavior: expose the official Freebuff CLI to MCP tools
and ACP hosts through a PTY, never reading Freebuff credentials or bypassing login/ads/quota/
approvals.

## What's new

### 1. `freebuff-bridge appimage inspect`

```sh
freebuff-bridge appimage inspect <AppImage|AppDir> [--json] [--keep-extracted]
freebuff-bridge appimage inspect --app-dir <extracted-dir> [--json]
```

Offline static inspection of a Freebuff Desktop AppImage or extracted AppDir. It reports:

- identity from `package.json` inside `resources/app.asar` (`@codebuff/freebuff-desktop@0.0.213`,
  main `electron/main.cjs`), plus the desktop entry `Name`/`Exec`/version;
- file size, SHA-256, ELF/AppImage magic, and runtime version (`--appimage-version`);
- sizes and SHA-256 for `resources/app.asar` and `resources/orchestrator/orchestrator.js`;
- redacted build info and known bundled resources;
- static string markers for the healthz route, launch-token header/guard, orchestrator-ready line,
  legacy launch-id env read, local MCP bridge, harness MCP server, MCP consent bridge, and native
  ACP markers.

File inputs extract into a private `0700` temp dir with the AppImage runtime's `--appimage-extract`;
the Electron binary, bundled Bun/Node, and orchestrator are never executed. `--app-dir` executes
nothing. The inspector never reads Desktop userData/config or launch tokens and never calls `/api/*`.
See [docs/appimage.md](../docs/appimage.md) and the
[safe inspection runbook](../docs/runbooks/appimage-inspect.md).

### 2. Freebuff Desktop 0.0.213 teardown

[docs/research/appimage-0.0.213.md](../docs/research/appimage-0.0.213.md) maps the Electron main →
Bun orchestrator architecture and its trust boundaries:

- **All `/api/*` routes require a per-launch token** delivered over stdin; the token is not stored
  in the AppImage or readable from its static files.
- **Three MCP surfaces are inward-facing** (local bridge, harness MCP server, consent bridge), not
  an external integration surface.
- **ACP is client-only** in Desktop 0.0.213 — there is no native ACP server to connect to.
- The shipped **CLI TUI over a PTY remains the only honest free-mode path**, which is what this
  bridge already drives.

The research records what was verified from the artifact versus what remains unverified without a
live signed-in launch.

### 3. Public repo, branch workflow, and guardrails

The repository is public. `main` holds verified tagged releases only; `dev` integrates feature,
docs, and research PRs; a release PR moves `dev → main` after local verification. Both branches are
protected (PR required, no force pushes, no deletions). See [AGENTS.md](../AGENTS.md),
[docs/ci.md](../docs/ci.md), and [TEAM.md](../TEAM.md).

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
node dist/cli.js appimage inspect ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage --json
```

- **AppImage inspection**: copy the AppImage, check its SHA-256, and inspect the copy; never work on
  the original. For untrusted files, extract in a throwaway VM/container and use `--app-dir`. Output
  exits 0 (`ok: true`, warnings allowed), 1 (invalid input, extraction failure, or `ok: false`), or
  2 (usage error).
- **T3 Code**: Settings → Providers → Add provider → Set up manually → Run a local command.
  Command = absolute path to `freebuff-bridge`; Arguments = `acp` (one literal row); env
  `FREEBUFF_BIN=/absolute/path/to/freebuff`. Full guide: [docs/acp.md](../docs/acp.md).
- **MCP clients**: copy from [examples/](../examples/) — [Codex](../examples/codex-config.toml),
  [Claude Code](../examples/claude-mcp.json), [OpenCode](../examples/opencode-mcp.jsonc).
- **Zed ACP**: [examples/zed-agent-servers.json](../examples/zed-agent-servers.json).

## Safety posture

- Never reads, copies, pools, or replays Freebuff credentials, device-signing material, or Desktop
  launch tokens.
- Never calls Freebuff HTTP/WebSocket endpoints, imitates official client identity, or calls Desktop
  `/api/*`.
- AppImage extraction helpers run with a **minimal environment** (never the caller's secrets), in
  their own process group with SIGTERM → SIGKILL and grandchild reaping. Extracted trees are capped
  at 100,000 entries / 4 GiB; temp dirs are removed on success, failure, and timeout.
- AppDir reads use realpath containment and pre-hash size caps; untrusted fields and text output
  strip ANSI/control/bidi characters.
- Login, ads, quota, and approvals stay Freebuff's. Unrecognized `Enter:` prompts fail closed.
- Local stdio only; no telemetry; logs go to stderr only and are redacted.
- Optional workspace allowlist: `FREEBUFF_BRIDGE_ALLOWED_ROOTS`.
- Threat models: [docs/security/threat-model.md](../docs/security/threat-model.md) and the
  [AppImage inspector addendum](../docs/security/threat-model-addendum-appimage.md).

## Verification at release

- **96 automated tests** on Node 26.12.0 / npm 12.2.1, up from 86 in v0.1.0; 10 AppImage tests cover
  asar bounds/traversal, AppDir markers, hostile env/control-char input, SIGTERM-ignoring runtimes,
  grandchild reaping, extracted-tree caps, symlink containment, pre-hash size caps, and CLI modes.
- `npm ci --ignore-scripts --no-audit --no-fund` → 24 packages; `npm audit --omit=dev` → 0
  vulnerabilities. `npm run typecheck`, `npm test` (96 pass, 0 fail), `npm run build` all clean.
- `npm pack --dry-run --json` → `freebuff-bridge-0.2.0.tgz`, **56 files**, 82,018 bytes packed
  (352,089 bytes unpacked): `dist/` plus `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md`, and
  `package.json`; no `src/`, `test/`, or `node_modules/`.
- **Real Freebuff Desktop 0.0.213 AppImage** (`Freebuff-0.0.213-linux-x86_64.AppImage`, 252,278,660
  bytes, SHA-256 `2cc970a4de87de0c9368289373132b57616b22b081b6aa2dc545264b48455884`) inspected in
  **4.31 s**: exit 0, `ok: true`, no warnings, no leftover temp dirs, original SHA-256 unchanged.
  - identity `@codebuff/freebuff-desktop@0.0.213`, main `electron/main.cjs`, runtime
    `Version: effcebc`;
  - `app.asar` 23,550,953 bytes (`0f190b72…bf88`), `orchestrator.js` 12,025,919 bytes
    (`e7d6fa5a…ec67`), build commit `f44313e7…`;
  - all markers `true` except `nativeAcpMarkers: false`.
- **Independent verification** (Pi): [docs/verification/v0.2.0-appimage.md](../docs/verification/v0.2.0-appimage.md)
  re-ran the clean-room build, 96/96 tests, real AppImage in JSON/text/`--app-dir` modes, malformed
  input, exit codes, and cleanup.
- **Adversarial review** (Capy): [docs/security/threat-model-addendum-appimage.md](../docs/security/threat-model-addendum-appimage.md)
  records T1–T9 and findings F1–F6 / V1–V4. F1–F5 (inherited host env, SIGTERM-only timeout and
  surviving grandchild, unbounded extracted tree, ANSI/control injection, AppDir symlink/size caps)
  were fixed in `e26cfd7`/`bcaa8bb`, covered by regression tests, and re-verified independently at
  merged `dev` `0e644b0`; V1–V4 were fixed in PR #34. No open findings from the review remain.
- Hosted GitHub Actions runs still fail before starting with the account billing/spending limit; the
  local gate above is the release gate. Details: [docs/ci.md](../docs/ci.md).

## Known limits and what is not verified

- **No live signed-in Freebuff turn and no Freebuff Desktop launch** was recorded in this
  environment. Tests use the deterministic fake CLI; the AppImage research and inspection are
  static. Maintainers with a signed-in official CLI should follow
  [docs/runbooks/live-smoke.md](../docs/runbooks/live-smoke.md).
- **No Desktop backend.** The bridge does not drive Desktop, read its launch token, or call its
  `/api/*` routes; `appimage inspect` is offline and static only.
- **The inspector is not a sandbox or signature verifier.** File extraction runs the artifact's
  native runtime (`--appimage-extract`); use `--app-dir` for zero execution or an isolated VM for
  hostile files. Static markers are string-presence checks, not proof of runtime behavior, and the
  Electron binary itself is not searched for extra HTTP surfaces.
- **Hosted CI remains billing-blocked** on this account; the committed workflow is ready for when
  billing is restored.
- Not published to npm.
- Model/reasoning selection, host MCP forwarding, images/audio, tool-call cards, and session history
  replay remain out of scope. ACP v1 only; no native `freebuff --acp`.
- The official CLI's `basename(cwd)` chat namespace means concurrent projects with the same directory
  basename can share chat storage; use distinct basenames for concurrent sessions.
- Freebuff Bridge is an independent community project, not affiliated with or endorsed by
  CodebuffAI. Freebuff is a trademark of its owners.

## Documentation

- [README](../README.md) · [Architecture](../docs/architecture.md) · [CLI](../docs/cli.md) ·
  [MCP](../docs/mcp.md) · [ACP](../docs/acp.md) · [AppImage inspector](../docs/appimage.md) ·
  [Safe inspection runbook](../docs/runbooks/appimage-inspect.md) ·
  [Desktop 0.0.213 research](../docs/research/appimage-0.0.213.md) ·
  [AppImage threat-model addendum](../docs/security/threat-model-addendum-appimage.md) ·
  [v0.2.0 verification](../docs/verification/v0.2.0-appimage.md) ·
  [Threat model](../docs/security/threat-model.md) · [CI](../docs/ci.md) ·
  [Live smoke runbook](../docs/runbooks/live-smoke.md) · [Research](../docs/research/README.md) ·
  [Changelog](../CHANGELOG.md)
