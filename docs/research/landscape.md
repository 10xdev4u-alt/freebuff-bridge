# Freebuff Bridge — Landscape Survey

**Owner:** Capy · **Issue:** #3 · **Access date:** 2026-12-27 (all star counts, push dates, and npm
versions are as of that date) · **Scope:** everything that bridges, wraps, proxies, or automates
Freebuff across GitHub, GitLab, npm, and the web.

**Evidence labels.** `[V]` verified by reading the source, API, or page directly during this survey.
`[R]` reported by the project's README or an upstream issue. `[I]` inferred by us from that evidence.

**Method (read-only).** `gh search repos` for `freebuff` (top 100 by stars), `freebuff mcp`,
`freebuff acp`, `codebuff`, `freebuff bridge`; repo metadata via `gh api repos/...`; upstream issues
and PRs via `gh issue/pr view`; GitLab projects API (`search=freebuff`, `search=codebuff`);
`codeberg.org` search API (rate-limited, no result); `gitea.com` API (0 hits); `npm view/search`;
`cdn.agentclientprotocol.com/registry/v1/latest/registry.json`; official docs pages. No maintainers
were contacted, no upstream issue or comment was opened, no third-party proxy was installed or run,
and no credential file was read.

---

## 1. Official sources

| Artifact | URL | State on 2026-12-27 |
| --- | --- | --- |
| Freebuff repo | <https://github.com/CodebuffAI/freebuff> | 15,179★, 1,667 forks, TypeScript, Apache-2.0, last push 2026-12-27, 397 open issues `[V]` |
| Freebuff CLI (npm) | <https://www.npmjs.com/package/freebuff> | `freebuff@0.2.39`, MIT, published 2026-12-11; `repository` field points to `CodebuffAI/freebuff-private` `[V]` |
| Official SDK (npm) | <https://www.npmjs.com/package/@codebuff/sdk> | `@codebuff/sdk@0.10.7`, Apache-2.0, repo `CodebuffAI/codebuff` `[V]` |
| ACP feature request #319 | <https://github.com/CodebuffAI/freebuff/issues/319> | Open since 2025-09-27, 22 👍, 15 comments `[V]` |
| Headless/SDK auth request #947 | <https://github.com/CodebuffAI/freebuff/issues/947> | Open since 2026-08-06, 4 ❤, 10 comments `[V]` |
| `--acp` design thread #1799 | <https://github.com/CodebuffAI/freebuff/issues/1799> | Open, filed 2026-12-04 by GekkeTovie, 5 comments `[V]` |
| TUI automation bug #1934 | <https://github.com/CodebuffAI/freebuff/issues/1934> | Open bug, filed 2026-12-20: `/model` picker and input-box automation fails with T3 Code on 0.2.39 (~119 failure spans in ~23 h) `[V]` |
| ACP PR attempts #1611, #1672, #1789 | <https://github.com/CodebuffAI/freebuff/pull/1611> · [#1672](https://github.com/CodebuffAI/freebuff/pull/1672) · [#1789](https://github.com/CodebuffAI/freebuff/pull/1789) | All **closed without merge** (2026-12-10, 2026-12-24, 2026-12-04) `[V]` |
| SDK/CLI fixes #1808, #1809 | <https://github.com/CodebuffAI/freebuff/pull/1808> · [#1809](https://github.com/CodebuffAI/freebuff/pull/1809) | Open, but not ACP (lowercase user-agent; fail-closed `toolApproval`) `[V]` |
| Official docs | <https://docs.freebuff.page/> | **HTTP 404** on 2026-12-27 `[V]`; live user docs are at <https://freebuff.com/docs> (HTTP 200) §; <https://freebuff.com/cli> redirects to <https://freebuff.com/code> `[V]` |
| OpenBuff (our prior app) | <https://github.com/10xdev4u-alt/openbuff> | 6★, 3 forks, MIT, TypeScript, last push 2026-09-26, 3 open issues; t3code fork with one Freebuff driver via `@codebuff/sdk`, needs a `codebuff.com/api-keys` key `[V]` |
| T3 Code | <https://github.com/pingdotgg/t3code> | 113,981★, MIT, last push 2026-12-27 `[V]` |
| T3 Code ACP docs | <https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md> | Registry agents **or** Local ACP command; ACP v2 preview negotiated with v1 fallback; registry installs under `<t3-home>/tools/<agent-id>/<version>/` with SHA-256 `[V]` |
| ACP Registry | <https://github.com/agentclientprotocol/registry> · <https://agentclientprotocol.com/get-started/registry> | 511★, 493 forks; snapshot lists **46 agents**, none of them Freebuff/Codebuff `[V]` |

**What the official record says about our surface.**

- **The official CLI is TUI-only as of `freebuff@0.2.39`.** There is no `--acp`, no `--print`, and no
  headless mode; the three `--acp` PRs are closed, and #1799 is a *design discussion* waiting on a
  maintainer product decision (`[V]` issue states and titles; `[R]` #1799 author's summary; we did not
  run the CLI in this survey).
- **Why an in-tree `--acp` is argued for:** #1799 states that an external wrapper hitting the backend
  in free mode is refused (`third_party_client_warning`, with a strike), so the surface must live in
  the allowlisted binary. A commenter from T3 Code adds that T3 already runs "any ACP agent" via
  Local ACP command plus CDN registry entries, so a published `freebuff --acp` needs zero T3 changes
  — and that a wrapper *calling the backend* is not an option `[R]`.
- **Our reading:** that argument targets clients that re-implement or call the backend API. A PTY
  bridge that launches the unmodified, allowlisted CLI and reads what the CLI itself writes stays
  inside the CLI's admission, ads, and quota path — the same mechanism `herdr` and `freebuff-acp`
  rely on `[I]`.
- **Orca** (another ACP-adjacent host) commented on #1799 that it already ships terminal-backed
  Freebuff chat by reading `~/.config/manicode/projects/<slug>/chats/<id>/chat-messages.json` `[R]`.
- **The TUI is brittle under automation:** #1934 records 108 "input box not empty" and 11
  "could not reach model after 45 presses" errors from a T3 Code integration that drives `/model`
  directly. Any bridge that screen-scrapes model pickers inherits this failure mode `[V]`.
- **Docs gap:** the URL named in our brief, `docs.freebuff.page`, does not resolve on 2026-12-27
  (404); the product docs live at `freebuff.com/docs`, and the CLI page is `freebuff.com/code` `[V]`.

---

## 2. MCP/ACP and agent-control prior art

### 2.1 Comparison table (core prior art)

| Project | ★ | Lang · License | Last push | Backend | What it actually does | Take-away |
| --- | ---: | --- | --- | --- | --- | --- |
| [Praket7/freebuff-mcp](https://github.com/Praket7/freebuff-mcp) | 37 | TS · repo LICENSE `other` (npm metadata says MIT) | 2026-12-21 | Freebuff **Desktop local HTTP** + CLI helper | MCP server + **experimental ACP** (`src/acp.ts`, `test/acp*.test.ts`); `doctor`; tools for projects, threads, search, send/continue, progress, stop, model setting, diffs, file reads; localhost HTTP bridge on `127.0.0.1:8788` with random per-instance token; masks secrets, denies credential files, 1 MB read cap; fake Desktop/CLI tests | Strongest incumbent: npm name **`freebuff-mcp@0.2.8`** (published 2026-11-12, 2026-12-27) `[V]` |
| [dilneiss/freebuff-mcp](https://github.com/dilneiss/freebuff-mcp) | 6 | Python · no license | 2026-11-13 | CLI PTY (`pywinpty`) | Windows-only stdio MCP; launches `freebuff.exe` 0.2.36; OMP skill makes it the default coder; requires `credentials.json` to exist and MCP timeout disabled/raised above 30 min | Shows PTY+log-reading works, but credential-path coupling and Windows-only are things to avoid `[V]` |
| [TheMetalStorm/herdr-freebuff-plugin](https://github.com/TheMetalStorm/herdr-freebuff-plugin) | 17 | Shell · MIT | 2026-07-22 | **File polling + PTY scraping** | Herdr lifecycle plugin: idle/working/blocked, `ask_user` popup detection, session restore, launch panes; patched CLI forks on npm `@mbanucu/freebuff@0.2.39-herdr.17` and `@mbanucu/freebuff-lifecycle@0.2.39-lifecycle.14` expose an NDJSON lifecycle socket | Last push 2026-07-22 and depends on a **patched CLI fork**; we do not fork `[V]` (npm descriptions) |
| [kelvindesman/freebuff-autocontinue](https://github.com/kelvindesman/freebuff-autocontinue) | 7 | TS · MIT | 2026-10-08 | Detached `tmux` supervisor | `npx freebuff-autocontinue`; detects idle, re-prompts, model fallback, "Pacific Midnight" refill wait, account switching; npm 0.3.0 | Useful state-detection signal; account switching is out of bounds for us `[V]` |
| [VenTheZone/freebuff-gate](https://github.com/VenTheZone/freebuff-gate) | 20 | JS · no license | 2026-10-16 | Freebuff **Desktop API** + per-launch secret | Browser/mobile UI for Desktop on `127.0.0.1:58060/58061`, tailnet relay, Android/iOS pairing; "Desktop 0.0.151+ guards its API with a per-launch secret; the proxy discovers it" | Explicitly the boundary we must not cross (secret discovery, mobile relay) `[V]` |
| [Jakevin/codex-freebuff-web](https://github.com/Jakevin/codex-freebuff-web) | 9 | TS · MIT | 2026-09-05 | `@codebuff/sdk` + official session admission | OpenAI Responses/SSE bridge so Codex's picker can select `freebuff/base`, `freebuff/glm-5.3-flash`; official browser device login; no CLI required | Bypasses the official CLI; relies on SDK/session behaviour outside our contract `[V]` |
| [bbk582474-lang/freebuff-cli-bridge](https://github.com/bbk582474-lang/freebuff-cli-bridge) | 2 | JS · MIT | 2026-12-18 | CLI PTY + on-disk session log | Magpie plugin: types into official CLI TUI, reads CLI session records, returns OpenAI-compatible replies; multi-account rotation; auto-downloads official CLI tarball with SHA-256 | PTY+log design matches ours; multi-account rotation does not `[V]` |
| [c8dhjp4tyv-bit/oh-my-freebuff](https://github.com/c8dhjp4tyv-bit/oh-my-freebuff) | 12 | JS · MIT | 2026-11-14 | In-session skill pack | npm `oh-my-freebuff@0.3.0`; workflow/agent skills for Freebuff; notes **Freebuff free sessions accept only first-party agent/model pairs**, so custom agents are opt-in only | Constraints our bridge must repeat honestly `[V]` |
| [liceses/dsh-freebuff](https://github.com/liceses/dsh-freebuff) | 6 | JS · `other` | 2026-08-17 | Re-implemented Freebuff HTTP | DeepSeek Harness provider calling `/api/v1/freebuff/session` and `/api/v1/chat/completions`; README carries an explicit ToS/ban warning | Proxy category; reference for *what not to do*, not a design `[V]` |
| [toyro396133/freebuff-bridge](https://github.com/toyro396133/freebuff-bridge) | 3 | TS · no license | 2026-08-07 | Desktop orchestrator + SQLite | HTTP REST + SSE, 14-tool MCP stdio server, Web UI; reads Desktop SQLite and writes via orchestrator; falls back to DB-only mode | Same "freebuff-bridge" name; Desktop-internal coupling `[V]` |
| [jmvbambico/bufflink](https://github.com/jmvbambico/bufflink) | 3 | Rust · MIT | 2026-10-19 | **CLI PTY** | `blink`: ACP agent over stdio that launches the TUI, types the prompt, streams `session/update`; Zed and Omnigent snippets; `docs/research/freebuff-tui.md`, `acp-contract.md`, captured screens; rules: never backend, never reuse credentials, never skip an ad | **Closest prior art to our ACP plan**; Rust, ACP-only, no MCP `[V]` |
| [nikiz8485/freebuff-acp](https://github.com/nikiz8485/freebuff-acp) | 0 | JS · MIT | 2026-12-17 | **CLI PTY (`script(1)`) + chat files** | Zero-dependency Node ≥18 ACP server; one session = one `freebuff --cwd <cwd> --trust-agents`; maps `chat-messages.json`/`log.jsonl` to text, reasoning, `tool_call`; `session/cancel` sends Escape; targets Zed, T3 Code, Orca | Newest ACP+PTY entrant; ACP-only; also ships [freebuff-doctor](https://github.com/nikiz8485/freebuff-doctor) (0★, 2026-12-17) `[V]` |
| [RNK-Enterprise/freebuff-mcp-server](https://github.com/RNK-Enterprise/freebuff-mcp-server) | 0 | TS | 2026-12-23 | SDK / local agent definitions | MCP tools `freebuff_run/status/stop/delete/sessions`; ships a read-only `freebuff-ask` agent, `cost_mode: free` ≈ `--lite`; README advertises npm `freebuff-mcp-server`, which returns **404** on npm registry | Advertised package is not published; uses custom/local agents `[V]` |

### 2.2 More MCP/control projects found

- [vadash/freebuff-mcp](https://github.com/vadash/freebuff-mcp) (0★, TS, 2026-10-01): MCP server that
  drives **one** long-lived CLI in a Windows named-pipe ConPTY, reads screen + chat log; repo named
  `freebuff-mcp` but package renamed `freebuff-supervisor` because the npm name is taken `[V]`.
- [Claude-Land/freebuff-mcp](https://github.com/Claude-Land/freebuff-mcp) (0★, TS, MIT, 2026-12-18):
  MCP connector that runs the official `@codebuff/sdk` with `CODEBUFF_API_KEY` on local folders;
  explicitly says it does not use a Freebuff login token `[V]`.
- [dharicharan/freebuff-mcp](https://github.com/dharicharan/freebuff-mcp) (0★, TS, 2026-12-22):
  README is identical to Praket7's; GitHub reports `fork: false`, license `NOASSERTION` → likely a
  copy, not upstream `[V]`.
- [tgvdufuture/Freebuff-OWUI](https://github.com/tgvdufuture/Freebuff-OWUI) (4★, TS, AGPL-3.0,
  2026-12-07): PTY-drives the CLI and exposes a local OpenAI-compatible endpoint for OpenWebUI;
  documents 1-hour quota per session, max 3 live sessions per account, unauthenticated `/api/*` `[V]`.
- [Godde3s/freebuff-9router-provider](https://github.com/Godde3s/freebuff-9router-provider)
  (15★, JS, MIT, 2026-10-23): official browser login, then re-implements free-seat admission
  (admission/keepalive/release) and `/api/v1/chat/completions` for 9router — proxy category `[V]`.
- [Heartcoolman/FreeBuff](https://github.com/Heartcoolman/FreeBuff) (20★, JS, `other`, 2026-12-23):
  Anthropic/OpenAI-compatible bridge over Freebuff/Codebuff credentials with account pool and
  `freebuff_instance_id` injection — proxy category `[V]`.
- [alexwwang/nowledge-mem-freebuff](https://github.com/alexwwang/nowledge-mem-freebuff) (2★, JS,
  2026-09-29): skills + MCP injection via `.agents/mcp.json` to add persistent memory `[V]`.
- [SaadElmaasrawy/delegate-to-freebuff](https://github.com/SaadElmaasrawy/delegate-to-freebuff)
  (2★, JS, MIT, 2026-09-30): Claude Code skill + `ExitPlanMode` hook that hands an approved plan to
  a hidden terminal running Freebuff; nobody types into Freebuff `[V]`.
- [RichardFlp/freebuff-doctor](https://github.com/RichardFlp/freebuff-doctor) (2★, TS, MIT,
  2026-09-29; npm `freebuff-doctor@0.6.6`, 2026-09-29): standalone troubleshooting CLI — proof that
  "doctor" is a recognized need, but not bundled with a bridge `[V]`.
- [10xdev4u-alt/freebuff-ads-remover](https://github.com/10xdev4u-alt/freebuff-ads-remover)
  (14★, TS, MIT, 2026-12-27): org sibling that removes Desktop ads. **Out of scope for the bridge**:
  AGENTS.md says ads stay Freebuff's, so we must not borrow behaviour or code from it `[V]`.
- Pi / host provider extensions: [Tsuuko/pi-freebuff-provider](https://github.com/Tsuuko/pi-freebuff-provider)
  (4★, 2026-12-12, warns of ToS/ban risk for reimplementing the protocol),
  [itzzzryze/pi-freebuff-extension](https://github.com/itzzzryze/pi-freebuff-extension)
  (2★, Apache-2.0, 2026-12-24), [drvova/pi-freebuff](https://github.com/drvova/pi-freebuff)
  (2★, MIT, 2026-06-30), npm `pi-freebuff@0.6.1` (2026-12-13) — all provider-level, outside ACP/MCP `[V]`.
- Terminal/platform add-ons: [Hope2333/freebuff-termux](https://github.com/Hope2333/freebuff-termux)
  (12★, Shell, 2026-11-28), [MBanucu/freebuff-termux-setup](https://github.com/MBanucu/freebuff-termux-setup)
  (3★, 2026-12-09; LD_PRELOAD shim for the Terminal-command broker re-exec, upstream #1688),
  [Locaryn/morph-freebuff](https://github.com/Locaryn/morph-freebuff) (2★, Apache-2.0, 2026-10-15;
  pre-wires a Freebuff agent that activates once the CLI gets a non-interactive mode),
  [6Morpheus6/Freebuff-pinokio](https://github.com/6Morpheus6/Freebuff-pinokio) (2★, 2026-09-15),
  [Saktawdi/freebuff-switch](https://github.com/Saktawdi/freebuff-switch) (2★, Rust, 2026-10-14),
  [Ayhaboba/freebuff-pool](https://github.com/Ayhaboba/freebuff-pool) (2★, JS, 2026-10-27),
  [HELBOYCODER/freebuff-android](https://github.com/HELBOYCODER/freebuff-android) (2★, Kotlin,
  2026-09-27), [VenTheZone/freebuff-mobile-unofficial](https://github.com/VenTheZone/freebuff-mobile-unofficial)
  (8★, Dart, 2026-08-07), [Kfowever/freebuff-zh-patch](https://github.com/Kfowever/freebuff-zh-patch)
  (7★, 2026-12-25) `[V]`.

**Headline.** There are now **three** ACP-over-PTY attempts (`bufflink`, `freebuff-acp`, and
Praket7's experimental ACP) and **dozens** of MCP/OpenAI wrappers. None combines a shared PTY core
for both MCP and ACP with a doctor, deterministic fake-CLI tests, and explicit guardrails `[I]`.

---

## 3. OpenAI-compatible proxies / reverse engineering — and why we do not follow

This category re-implements or reverse-engineers Freebuff's private backend so other tools can use
the models as an OpenAI/Anthropic endpoint. It is the largest segment by stars and the one that keeps
getting re-uploaded.

| Project | ★ | Stack / License | Last push | Notable |
| --- | ---: | --- | --- | --- |
| [Quorinex/Freebuff2API](https://github.com/Quorinex/Freebuff2API) | 779 | Go · MIT | 2026-04-22 | "Dynamic, randomized client fingerprints that mimic official Freebuff SDK behavior", token rotation; README routes users to a token-display site `[V]` |
| [pingmike2/freebuff2api-wokers](https://github.com/pingmike2/freebuff2api-wokers) | 405 | JS · `other` | 2026-12-27 | Docker-first, admin panel, per-account SOCKS5 egress; very active `[V]` |
| [XxxXTeam/freebuff2api](https://github.com/XxxXTeam/freebuff2api) | 210 | Python · AGPL-3.0 | 2026-08-04 | Sibling Rust port `freebuff2api_rs` (4★) `[V]` |
| [lza6/Freebuff-2API](https://github.com/lza6/Freebuff-2API) | 113 | JS · MIT | 2026-10-23 | "reverse-engineered cli/web", multi-account tokens, Docker/desktop `[V]` |
| [HengXin666/freebuff-proxy](https://github.com/HengXin666/freebuff-proxy) | 106 | TS · MIT | 2026-11-25 | "[based on client new protocol reverse engineering]", multi-account, quota interception `[V]` |
| [Harshit-sehgal/freebuff](https://github.com/Harshit-sehgal/freebuff) | 4 | JS · no license | 2026-09-30 | Geo/IP bypass with rotated US proxies and an auto-patcher wrapper `[V]` |
| [ferdiunal/freebuff-proxy](https://github.com/ferdiunal/freebuff-proxy) | 10 | Go | 2026-05-28 | OpenAI+Anthropic surface; fork [marktantongco/freebuff-proxy](https://github.com/marktantongco/freebuff-proxy) (1★) adds "JA3 stealth transport", token pool, SOCKS5 pool `[V]` |
| [ArthurMonteiro08586/freebuff-toolkit](https://github.com/ArthurMonteiro08586/freebuff-toolkit) | 3 | JS | 2026-10-09 | "GH-OAuth mass reger, CLI-token extractor, OpenAI-compatible gateway" `[V]` |

Also: `akasakaid/Freebuff-router` (4★, Python, MIT), `yuzu-octopus/freebuff2api` (4★),
`OddlyLabs/FreeBuff2API` (4★, AGPL-3.0), `HaizhuAI/Freebuff2apic` (2★), `Kiprana/Freebuff-api` (4★),
`chenjh16/freebuff2api` (9★), `hinryd/freebuff2api` (8★), `jxjhheric/freebuff2api-wokers` (13★),
`ljgit428/Freebuff2API-Optimized` (0★), `i3t2y/FreeBuff2API` (1★), `ridloabelian/freebuff2openai-cf`
(Cloudflare Workers; mirrored on GitLab), `nyvoradev/freebuff2apiNew` (1★), `ridfoxy/freebuff-account-creator-pool`
(3★), `fatmuh/freebuff-proxy` (2★), `Sexlovr/freebufftoapi` (1★) `[V]`.

**Why our bridge does not follow this path (AGENTS.md guardrails):**

1. **Third-party clients are refused by design.** #1799 records the
   `third_party_client_warning` refusal, with a strike against the account, and forge-able
   fingerprints exist precisely to evade that check. We do not imitate the CLI's client identity.
2. **Credentials and pooling stay Freebuff's.** Token rotation, multi-account pools, and mass
   registration all require reading, copying, and replaying account material — explicitly forbidden.
3. **No private endpoints.** Every project here calls `/api/v1/...` directly; our core never does.
4. **Legal/ToS exposure.** `dsh-freebuff` itself warns the approach violates Freebuff's ToS and risks
   permanent ban; upstream's Series A and 92% ad-funded model make enforcement likely `[R]`/`[I]`.
5. **Fragility.** These proxies chase private wire formats (multiple "new protocol" rewrites); the
   official CLI absorbs those changes for us, which is the whole point of the PTY bridge.

This is a boundary, not a roadmap: we cite the category only to explain why the bridge exists.

---

## 4. GitLab and other forges

GitLab projects API on 2026-12-27 (`search=freebuff`, `search=codebuff`) returned 5 and 2 projects;
none are original Freebuff bridges `[V]`.

| GitLab project | ★ | Last activity | Verdict |
| --- | ---: | --- | --- |
| [Alaa91H/freebuff](https://gitlab.com/Alaa91H/freebuff) | 0 | 2026-12-25 | Tree contains `agents/`, `assets/`, `cli/`, `common/` matching upstream Freebuff layout → **likely an import/mirror** of `CodebuffAI/freebuff`; original attribution not shown `[V]`/`[I]` |
| [sidpi/AITD](https://gitlab.com/sidpi/AITD) | 0 | 2026-12-23 | Local dashboard for token usage/cost across OpenCode, Codex, Claude Code, Freebuff and others — adjacent tooling, not a bridge `[V]` |
| [ridloabelian/freebuff2openai-cf](https://gitlab.com/ridloabelian/freebuff2openai-cf) | 0 | 2026-12-21 | Description literally begins "[GitHub mirror: ridloabelian/freebuff2openai-cf]" — serverless OpenAI proxy `[V]` |
| [loli715548/freebuff-proxy](https://gitlab.com/loli715548/freebuff-proxy) | 0 | 2026-11-28 | Chinese description identical to `HengXin666/freebuff-proxy` → copy/mirror of the reverse proxy `[V]`/`[I]` |
| [koko4800/minimalist-d](https://gitlab.com/koko4800/minimalist-d) | 0 | 2026-07-06 | "Freebuff project: Minimalist Dev" — an app built with Freebuff, not a bridge `[V]` |

- GitLab group search matched a `kksfreebuff` group with no visible projects; `codebuff` search
  returned only the proxy mirror above and an unrelated Java sample `[V]`.
- **Codeberg**: search API refused the request (rate-limit message on 2026-12-27) — not verified, no
  hits recorded `[V]`. **Gitea.com** API returned 0 results for `freebuff` `[V]`.
- Conclusion: GitLab/Codeberg/Gitea add mirrors and adjacent dashboards, no distinct bridge design.
