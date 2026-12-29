# Freebuff Desktop 0.0.213 AppImage — Offline Teardown

Status: research v1 · Owner: **Codex** · Issue: [#26](https://github.com/10xdev4u-alt/freebuff-bridge/issues/26) · 2026-12-29

Subject: the official Freebuff Desktop build
`Freebuff-0.0.213-linux-x86_64.AppImage`. This is a **read-only, offline** teardown: the AppImage was
copied to `/tmp`, extracted with `--appimage-extract`, and the resulting filesystem was read. The app was
never launched against an account, no launch token was extracted, no `/api/*` route was called, and no
credential file was opened.

**Verified** = read directly from the extracted tree or a local command in this session.
**Reported** = stated by upstream or a third party. **Inferred** = our reasoning from the code.

| Alias | Path, relative to the extracted root |
| --- | --- |
| `ORCH` | `squashfs-root/resources/orchestrator/orchestrator.js` (12,025,919 B, 277,726 lines, bundled CJS) |
| `MAIN` | `app-asar/electron/main.cjs` (2,929 lines) |

---

## 1. Artifact and identity

**Verified** — `sha256sum`, `stat`, `--appimage-version`, `.desktop`, asar `package.json`:

| Fact | Value |
| --- | --- |
| SHA-256 | `2cc970a4de87de0c9368289373132b57616b22b081b6aa2dc545264b48455884` |
| Size | 252,278,660 B (240.60 MiB) |
| Format | ELF 64-bit LSB x86-64, AppImage type-2 payload at offset 8 (`AI\x02` magic) |
| AppImage runtime | `effcebc` (`--appimage-version`) |
| `.desktop` | `X-AppImage-Version=0.0.213`, `Exec=AppRun --no-sandbox %U`, `MimeType=x-scheme-handler/freebuff;` |
| asar `package.json` | `@codebuff/freebuff-desktop` `0.0.213`, `main: electron/main.cjs`, `type: module` |
| Build stamp | `resources/orchestrator/build-info.json`: `commitSha f44313e77959816abc277a2b982fdd49236291a5`, `builtAt 2026-12-24T23:31:53.921Z`, `apiOrigin https://www.codebuff.com`, `webOrigin https://freebuff.com` |
| Updater feed | `resources/app-update.yml`: `provider: generic`, `url: https://freebuff.com/api/desktop/updates/linux-x64/` |

The `/tmp` copy and the original in `~/Downloads` hash identically, so the extracted tree is faithful to
the downloaded artifact.

**Verified** — the layout carries its own toolchain, which is why it is far larger than a plain Electron app:

| Component | Path | Size |
| --- | --- | --- |
| Electron binary | `squashfs-root/freebuff` | 234,638,664 B |
| App bundle (asar) | `resources/app.asar` | 23,550,953 B |
| Orchestrator bundle | `resources/orchestrator/orchestrator.js` | 12,025,919 B |
| Bundled Bun | `resources/bun/bun` (reports `1.4.2`) | 79,500,640 B |
| Bundled Node | `resources/node/node` (reports `v24.22.3`) | 126,891,984 B |
| Bundled git | `resources/git/` | ~54 MiB |
| tree-sitter WASM | `resources/orchestrator/wasm/` (11 grammars) | ~17 MiB |
| Ripgrep | `resources/orchestrator/vendor/ripgrep/` | ~5.2 MiB |
| Renderer UI | `resources/orchestrator/ui/` | ~7.2 MiB |
| electron-updater | `resources/electron-updater.cjs` | 539,412 B |

The asar itself is small (`electron/` 3.5 MiB, `node_modules/` 20 MiB, `src/` one SVG) because the
orchestrator — the actual server and agent runtime — is a **separate** bundle under `resources/`, not
inside `app.asar`. `app-asar/node_modules/@codebuff/` holds only `sdk` and `transcript`; the 97 `.cjs`
files that matter for launch live in `app-asar/electron/`.

**Inferred** — dual runtimes are deliberate: Node runs Electron's own paths, Bun runs the orchestrator,
and `resources/git` exists so agent tooling works on machines with no system git.

---

## 2. Process architecture: Electron main → Bun orchestrator

**Verified** — `MAIN` mints a launch identity, spawns the orchestrator, and hands it secrets over **stdin**.

### 2.1 Launch identity is minted per start

`MAIN:1051` — `const launchId = randomUUID()`. A fresh UUID per launch, never persisted, never derived
from config. It is the only thing that authenticates the local HTTP API (§3).

### 2.2 Secrets travel on one stdin line, never in `env`

`MAIN:1131-1135` carries the rationale verbatim:

> "Another process of the same user reads a child's STARTING environment with `ps eww <pid>` (macOS) or
> `/proc/<pid>/environ` (Linux) … and published bridges read FREEBUFF_LAUNCH_ID exactly that way. The
> launch id and the bridge tokens ride the stdin bootstrap line below instead."

`app-asar/electron/launch-bootstrap.cjs:13-17` declares the keys that must never reach the child:
`FREEBUFF_LAUNCH_ID`, `FREEBUFF_CDP_BRIDGE_TOKEN`, `FREEBUFF_MCP_CONSENT_TOKEN`. `MAIN:1175` deletes each
from the inherited environment before `spawn`, then one JSON line is written and stdin closed (`MAIN:1196`):

```json
{"shellLifetimeToken":"…","launchId":"…","cdpBridgeToken":"…","mcpConsentToken":"…"}
```

The `env` that does reach the child (`MAIN:1136-1178`) is ports and non-secrets only: `PORT`,
`FREEBUFF_SHELL_LIFETIME_PORT`, `FREEBUFF_DESKTOP_STATE_PATH`, `FREEBUFF_PROFILE_LOCK_WAIT_MS`,
`FREEBUFF_APP_VERSION`, optional `FREEBUFF_UI_DIR`, `FREEBUFF_ORCHESTRATOR_BUNDLE_DIR`,
`FREEBUFF_DESKTOP_UI_ORIGIN`, `CODEBUFF_WASM_DIR`, `FREEBUFF_GIT_DIR`, signing state, and the two bridge
**ports**. No token ever appears here.

### 2.3 The orchestrator reads it once, then forgets it

**Verified** — `ORCH:276624-276637` (src/server/launch-bootstrap.ts at `ORCH:177394`): the child reads
stdin until a newline, capped at `LAUNCH_BOOTSTRAP_MAX_BYTES = 8192` (`ORCH:177395`) with a 5 s timeout,
pauses stdin, and requires `shellLifetimeToken` or exits 1. `parseLaunchBootstrap` also accepts a bare
`[A-Za-z0-9_-]+` token for hand-run servers, where `launchId` is then `null`.

`ORCH:276658` — `var LAUNCH_ID = bootstrap?.launchId ?? ENV_LAUNCH_ID`; the env fallback is read at
`ORCH:276610` and deleted on the next line (`ORCH:276611`, `delete process.env.FREEBUFF_LAUNCH_ID`).

### 2.4 Why `FREEBUFF_LAUNCH_ID` is no longer a bridge entry point

**Verified** — three independent facts kill the old trick of scraping the launch id from the environment:

1. Electron no longer sets it (`MAIN:1175` deletes it before spawn).
2. The orchestrator deletes it from its own environment immediately (`ORCH:276611`), so even in-process
   code cannot leak it into a spawned agent shell (`runTerminalCommand` merges `process.env`).
3. The value now arrives on stdin, which no other same-user process can read.

**Inferred** — any bridge still documenting "read `FREEBUFF_LAUNCH_ID` from `/proc/<pid>/environ`" is
describing an older build. On 0.0.213 that read yields nothing. This is a hardening aimed *at* bridges.

### 2.5 Ready line, redaction, and the launch cookie

**Verified** — `ORCH:277672` prints `[orchestrator-ready] {"launchId":…,"pid":…,"port":…}` on stdout.
`MAIN:1233` accepts it only when `launchId`, `pid`, and `port` all match what it spawned. `MAIN:1282`:

```js
const echoLaunchId = process.env.FREEBUFF_DESKTOP_ECHO_LAUNCH_ID === '1'
```

Default is **redacted** — `redactLaunchId` replaces every occurrence with `[redacted]`, because a Linux
desktop session files stdout in the user's journal.

Once `/healthz` answers, `MAIN:1262` plants the id as a cookie (`app-asar/electron/orchestrator-request.cjs:30`):
name `freebuff_launch_<port>`, `path=/api`, `httpOnly: true`, `sameSite: 'strict'`, `secure: false`, no
expiry. The port is in the name because cookies ignore ports and a second instance must not clobber the first.

**Verified** — startup has two budgets (`app-asar/electron/orchestrator-startup.cjs`): 30 s from spawn to the
ready line, then a separate budget for `/healthz`. The orchestrator emits `[orchestrator-phase] <step>` for
nine boot phases (`started`, `bootstrap`, `profile_lock`, `auth`, `recover_setups`, `terminals`, `listen`,
`projects_boot_start`, `projects_boot_end`) so a timeout can name the step it died in.

---

## 3. The local HTTP API and its launch-token guard

**Verified** — the guard is three checks in a fixed order, `ORCH:104549` through `ORCH:104600`.

| Layer | Code | Failure |
| --- | --- | --- |
| Path scope | `requiresLaunchToken(pathname)` → `pathname.startsWith("/api/")` (`ORCH:104549`) | decides whether the rest applies |
| Host | `isAllowedLoopbackHost(host, port)` | 403 `forbidden host` |
| Origin / Fetch-Metadata | `isAllowedApiRequest(origin, sec-fetch-site, guard.origins)` | 403 `forbidden origin` |
| Launch token | `presentedLaunchTokens(...)` + `constantTimeEquals` | 401 `unauthorized` |

`checkApiRequest` (`ORCH:104585`) runs host → origin → token and returns the first refusal.
`presentedLaunchTokens` (`ORCH:104556`) accepts **either** the `x-freebuff-launch-id` header **or** the
`freebuff_launch_<port>` cookie — that is what lets the renderer's `EventSource` and terminal WebSocket
authenticate, since neither can set headers.

**Verified** — `apiGuard(port)` (`ORCH:277550`) allows `http://127.0.0.1:<port>`, `http://localhost:<port>`,
plus `UI_ORIGIN` for a dev UI, with `launchToken: LAUNCH_ID`. `isAllowedApiRequest` treats a **missing**
`Origin` as allowed (`if (!origin) return !0`) and admits `sec-fetch-site` of `same-origin` or `none` only.
That is deliberate: curl works, remote pages and DNS rebinding do not. It authenticates nothing by itself —
the token does that.

**Verified** — `/healthz` is guarded *separately* and more strictly (`ORCH:277578`): header only, never the
cookie, 401 `invalid launch id` on mismatch. On success it returns `{ ok: true, launchId, pid, port }`, i.e.
it echoes the secret back to a caller that already proved possession. With no `LAUNCH_ID` (hand-run server)
it returns a bare `ok`.

**Verified** — there is **no** launch-token handoff file. `grep` for `mcp-handoff` and `mcp-connection`
across `ORCH` and every `.cjs` in `app-asar/electron/` returns zero hits. The token has exactly two live
copies: Electron main's memory and the orchestrator's memory after the stdin read. No third process can
learn it through a supported interface.

**Inferred** — this is a hard stop for any "Desktop as backend" design: obtaining the token requires either
reading another process's memory or driving Electron itself, both outside our guardrails (`AGENTS.md`).
No bypass is claimed or attempted here.

---

## 4. The three MCP surfaces (none is an external endpoint)

**Verified** — 0.0.213 contains three distinct things called "MCP". None is an external MCP endpoint that a
host like T3 Code or Zed could connect to in order to drive Freebuff.

| Surface | Location | Direction | What it actually is |
| --- | --- | --- | --- |
| `mcp-consent-bridge` | `app-asar/electron/mcp-consent-bridge.cjs` (987 lines), wired in `MAIN:2532` | orchestrator → Electron main | Loopback consent dialogs + keyed secret store |
| `LocalMcpBridge` | `ORCH:269780` (class), `ORCH:276851` (instance) | orchestrator → Freebuff cloud | Publishes the user's own MCP servers to chats/cloud |
| `harness/mcp-server.ts` | `ORCH:204691` (comment), `startFreebuffMcpServer` at `ORCH:204752` | harness → its own agent turn | Ephemeral MCP server exposing thread tools |

### 4.1 `mcp-consent-bridge`: consent dialogs and a keyed store

**Verified** — its header states `/api/` "deliberately admit[s] a request with no Origin so curl and other
local clients work… it authenticates nothing", so "the orchestrator cannot be the authority for 'spawn this
command'; a human looking at a native dialog is." Access control mirrors `cdp-bridge.cjs`: loopback bind,
loopback `Host` check, and a per-boot random bearer handed over on stdin (`mcpConsentToken`, `MAIN:1201`),
never in `env`.

Routes (`mcp-consent-bridge.cjs:765-790`):

| Route | Method | Purpose |
| --- | --- | --- |
| `/healthz` | GET | Liveness plus `hookProposals`/`computerGuide` capability flags; no token needed |
| `/confirm` | POST | Raise a native dialog; the human decides — the token only buys the ability to ask |
| `/secret` | POST | Read a connector secret from the OS-keychain-backed store |
| `/hooks/propose`, `/hooks/check` | POST | Hook approval proposals and checks |
| `/computer/guide` | POST | macOS permission guide for computer use |

**Verified** — it is a **keyed store, never an encrypt/decrypt oracle**: a caller may ask for a value under a
key it may name, never decrypt bytes it supplies; key names are validated against one narrow shape.
**Inferred** — a trust boundary *inside* Freebuff, relevant to us only as how Desktop gets secrets on demand
without agents inheriting connector tokens.

### 4.2 `LocalMcpBridge`: publishing the user's servers, not serving us

**Verified** — the class (`ORCH:269780`) exposes `status()`, `refresh()`, `stop()`, and a `request()` hitting
`${apiHost}/api/v1/cloud/device-execution/${path}` with `Authorization: Bearer <user token>` and
`x-freebuff-device-token`. Its telemetry events (`ORCH:276851`) are
`desktop.local_mcp_published`/`desktop.local_mcp_unpublished`, "Local MCP servers not reaching chats".

**Inferred** — the opposite direction from a bridge: it makes the user's local MCP servers reachable from
Freebuff's chats and cloud. It exposes nothing that could drive Freebuff.

### 4.3 `harness/mcp-server.ts`: thread tools for the agent's own turn

**Verified** — `startFreebuffMcpServer` (`ORCH:204752`) binds `127.0.0.1:0` (`ORCH:204842`), mints a session
`randomUUID()` and a second `randomUUID()` as the bearer, and enforces loopback `Host` plus exact
`Authorization: Bearer <token>` (401 otherwise). It speaks JSON-RPC 2.0 with
`DEFAULT_PROTOCOL_VERSION = "2025-06-18"` (`ORCH:204699`), implements exactly `initialize`,
`notifications/initialized`, `ping`, `tools/list`, `tools/call` (everything else `-32601`), and reports
`serverInfo: { name: "freebuff", version: "1.0.0" }`.

Its tool list is `THREAD_TOOL_SPECS` (`ORCH:197241`): `suggestPrompts`, `askUser`, `readThreadContext`,
`revealFile`, `terminal{Open,List,Read,Write}`, `requestElevation`, `registerPreview`, browser and preview
tools, plus `exitPlanSpec` in plan mode. `ask_questions` and `exit_plan` get cancellation-aware dispatch
(`ORCH:204753-204770`).

**Inferred** — random token per turn, ephemeral port, lifetime bounded by the harness turn (`ORCH:205257`,
`ORCH:244777`). A private channel between a Freebuff harness and Freebuff's own UI, not a stable control
API. A bridge that found it could call thread tools — i.e. impersonate the agent, not control Freebuff.

---

## 5. ACP in 0.0.213: client-only, no server

**Verified** — searching the whole extracted tree for `--acp` and `agent-client-protocol` returns **zero**
hits in both `ORCH` and `app-asar`. `freebuff --acp` does not exist here, matching the CLI surface recorded
in [upstream-protocol.md](upstream-protocol.md) §1 for `freebuff@0.2.39`.

ACP exists only **as a client**:

| Evidence | Location |
| --- | --- |
| `class AcpConnection` — spawns and speaks ACP to a *child* agent | `ORCH:203860` |
| `liveAcpConnections` / `liveAcpConnectionCount()` | `ORCH:203846`, used at `ORCH:277668` |
| Antigravity harness spawns `<agy> acp --disable-telemetry …` | `ORCH:204171`, `205258`, `273617` |
| `AcpRequestError`, `ACP_AUTH_REQUIRED = -32000` | `ORCH:203849-203858` |
| Harness classes `CloudHarness`, `DeviceHarness`, `AntigravityHarness`, `ClaudeCodeHarness`, `CodexHarness` | `ORCH:188187`, `193779`, `205145`, `243785`, `244696` |

**Inferred** — the direction is inverted from what a bridge needs. Freebuff *is* an ACP client that drives
Antigravity and wraps other agents through harness adapters; it never *is* an ACP server a host could drive.
`liveAcpConnectionCount()` counts Freebuff's outgoing connections. So "use Freebuff over ACP" is unavailable
in 0.0.213, and upstream `--acp` design work (CodebuffAI/freebuff#1799) remains the only path to it.

---

## 6. Implications for freebuff-bridge

**Inferred throughout**, built on the verified facts above.

### 6.1 The CLI PTY remains the only honest path

Desktop is not a supported external backend in 0.0.213: no launch token is obtainable without reading
another process's memory or driving Electron (both forbidden); `/api/*` is guarded on every route and
`/healthz` additionally requires the raw header; there is no handoff file and no external MCP endpoint; and
ACP is client-only, so there is no protocol surface to speak. That leaves the shipped CLI TUI over a PTY —
the v0.1 runner contract in [upstream-protocol.md](upstream-protocol.md) §5 — as the only integration Freebuff
itself supports. Nothing here changes the v0.1 design; it confirms it.

### 6.2 What a v0.2 `appimage inspect` may report (offline only)

Every row is derivable from the file alone, with no launch and no network:

| Check | Source in the artifact | Expected on 0.0.213 |
| --- | --- | --- |
| SHA-256 + size | the AppImage bytes | `2cc970a4…5884`, 252,278,660 B |
| AppImage runtime | `--appimage-version` | `effcebc` |
| Desktop version | `freebuff.desktop`, asar `package.json` | `0.0.213` |
| Build provenance | `resources/orchestrator/build-info.json` | commit `f44313e7…`, `builtAt`, origins |
| Runtime versions | bundled `bun --version`, `node --version` | `1.4.2`, `v24.22.3` |
| Guard markers | `requiresLaunchToken`, `x-freebuff-launch-id`, `freebuff_launch_` in `ORCH` | present |
| Secret-on-stdin markers | `shellLifetimeToken`, `LAUNCH_SECRET_ENV_KEYS` | present |
| No-handoff assertion | `mcp-handoff`, `mcp-connection` | absent (0 hits) |
| MCP surface markers | `mcp-consent-bridge.cjs`, `class LocalMcpBridge`, `startFreebuffMcpServer` | all three present |
| ACP posture | `agent-client-protocol`, `--acp` absent; `class AcpConnection` present | client-only |

The inspector must **never** attempt launch-token extraction, `/proc/<pid>/environ` reads, `/api/*` calls,
`--appimage-extract-and-run` against an account, or reading `~/.config/manicode`. Those are out of scope by
policy, not checks we skip.

Gaps that would need a live signed-in run (deliberately out of scope here): whether
`FREEBUFF_MCP_CONSENT_PORT` is actually bound and on which port; whether the deployed build matches the
bundle's guard; whether the ready line is ever emitted when the shell-lifetime server is unreachable; real
per-phase boot timings. Those belong to [live-smoke.md](../runbooks/live-smoke.md) if a future issue ever
authorises a Desktop launch.

---

## 7. Reproduce

Read-only against the original; all work happens on a copy under `/tmp`.

```bash
mkdir -p /tmp/freebuff-appimage && cd /tmp/freebuff-appimage
cp ~/Downloads/Freebuff-0.0.213-linux-x86_64.AppImage Freebuff.AppImage
chmod +x Freebuff.AppImage && sha256sum Freebuff.AppImage
./Freebuff.AppImage --appimage-version
./Freebuff.AppImage --appimage-extract >/dev/null

cat squashfs-root/freebuff.desktop
cat squashfs-root/resources/orchestrator/build-info.json
squashfs-root/resources/bun/bun --version
squashfs-root/resources/node/node --version

npx --yes @electron/asar extract squashfs-root/resources/app.asar app-asar

O=squashfs-root/resources/orchestrator/orchestrator.js
grep -n "function requiresLaunchToken\|function checkApiRequest\|function apiGuard" "$O"
grep -n "orchestrator-ready\|LAUNCH_BOOTSTRAP_MAX_BYTES\|launchId = bootstrap" "$O"
grep -c "mcp-handoff\|mcp-connection" "$O"        # expect 0
grep -c "agent-client-protocol\|--acp" "$O"      # expect 0
grep -n "class LocalMcpBridge\|startFreebuffMcpServer\|class AcpConnection" "$O"
grep -n "LAUNCH_SECRET_ENV_KEYS\|launchBootstrapLine" app-asar/electron/launch-bootstrap.cjs
grep -n "const launchId = randomUUID\|FREEBUFF_DESKTOP_ECHO_LAUNCH_ID" app-asar/electron/main.cjs
```

No app launch and no network call is needed for any of the above.

---

## 8. Open questions

1. ~~Does 0.0.213 expose an external MCP or ACP server?~~ **Answered: no.** Verified absent.
2. Is the stdin bootstrap the only secret channel in *every* 0.0.x build, or do older builds still set
   `FREEBUFF_LAUNCH_ID` in the environment? Only 0.0.213 was inspected.
3. Does the `freebuff` Electron binary itself contain a second HTTP surface outside the asar and
   orchestrator? Not exhaustively checked; the two account for every documented route.
4. When upstream ships `--acp` (#1799), is it a server or still client-only? Unknown today.

## Sources

- AppImage `Freebuff-0.0.213-linux-x86_64.AppImage`, SHA-256 `2cc970a4…5884`, inspected 2026-12-29.
- Extracted tree `/tmp/freebuff-appimage` (`squashfs-root/` + `app-asar/`), same date.
- Upstream build stamp `f44313e77959816abc277a2b982fdd49236291a5`, built 2026-12-24T23:31:53Z.
- CLI surface cross-check: [upstream-protocol.md](upstream-protocol.md) §1 (`freebuff@0.2.39`).
- Upstream ACP design work: CodebuffAI/freebuff#1799 (read-only; not commented on).

No credentials, tokens, cookies, launch ids, or `~/.config/manicode` contents were read for this document.
