# CLI

`freebuff-bridge` is one executable with four modes. `mcp` and `acp` speak JSON-RPC on stdio;
`doctor`, `appimage inspect`, and `appimage diff` are read-only and print human, Markdown, or JSON
reports.

```sh
freebuff-bridge --help
freebuff-bridge --version
freebuff-bridge doctor [--json] [--probe]
freebuff-bridge appimage inspect <AppImage|AppDir> [--json | --markdown] [--keep-extracted]
freebuff-bridge appimage diff <before> <after> [--json | --markdown]
freebuff-bridge mcp
freebuff-bridge acp
```

`--stdio` is not a real flag: `mcp` and `acp` always use stdio. Older snippets that include it are accepted as a harmless no-op, but it is not a supported option.

## Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | Success, or `doctor` passed (warnings allowed). |
| 1 | `doctor` found a failing check, or `mcp`/`acp` ended with an unexpected failure. |
| 2 | Usage error (unknown command, unknown doctor option, unexpected protocol argument). |

## `doctor`

Checks, in order:

| Check | What it verifies | Failure behavior |
| --- | --- | --- |
| `node` | Node.js >= 22. | fail below 22 |
| `native_pty` | `node-pty` loads and exposes `spawn()`. | fail with reinstall hint |
| `freebuff_cli` | Resolves `FREEBUFF_BIN`, native binary in the config dir, or `freebuff` on `PATH`. Notes when the resolved path is the npm launcher (first run may download a binary). | fail with install/set hint |
| `freebuff_version` | Skipped unless `--probe`. With `--probe`, runs `<freebuff> --version` with an 8s timeout. | warn on probe failure (does not fail doctor) |
| `config_dir` | Resolves `FREEBUFF_CONFIG_DIR` (absolute) or `~/.config/manicode`; reports whether the directory exists. Never lists or reads its contents. | fail if the override is relative or the path is a non-directory; warn if not created yet |
| `workspace` | Default workspace (`FREEBUFF_BRIDGE_WORKSPACE` or cwd) exists and is a directory; notes if it is inside a git worktree. | fail |
| `bridge` | Bridge name/version. | never fails |

Flags reported (values are not printed except counts): `trustAgents`, `debug`, and optional
`allowedRoots` count.

### Human output

```text
freebuff-bridge 0.15.0 doctor
platform: linux · node: v26.12.0
workspace: /home/me/project

[PASS] node: v26.12.0 (requires >=22)
[PASS] native_pty: node-pty loaded and exposes spawn()
[PASS] freebuff_cli: env: /home/me/.local/bin/freebuff (npm launcher; first run may download the native binary)
[SKIP] freebuff_version: not probed (pass --probe to run `freebuff --version`; the npm launcher may download a binary)
[PASS] config_dir: /home/me/.config/manicode (exists; contents not inspected)
[PASS] workspace: /home/me/project (existing directory, inside a git worktree)
[PASS] bridge: freebuff-bridge 0.15.0

summary: 6 pass, 0 warn, 0 fail, 1 skip
result: OK
```

### JSON output

`doctor --json` emits a single JSON object:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "bridge": { "name": "freebuff-bridge", "version": "0.15.0" },
  "node": "v26.12.0",
  "platform": "linux",
  "workspace": "/home/me/project",
  "flags": { "trustAgents": false, "debug": false },
  "checks": [{ "name": "node", "status": "pass", "detail": "v26.12.0 (requires >=22)" }],
  "summary": { "pass": 6, "warn": 0, "fail": 0, "skip": 1 }
}
```

`schemaVersion` is `1` and `ok` is true when no check has status `fail`. Warnings (missing config
dir, failed optional probe) do not fail doctor. Checks may include a `hint` field. The report
contract is published as [doctor.schema.json](doctor.schema.json) (JSON Schema draft 2020-12,
`schemaVersion` const `1`, `additionalProperties: false`);
`test/doctor.test.ts` validates emitted pass/warn/fail/skip/`--probe` reports and
`test/cli.test.ts` validates actual `doctor --json` CLI output against it.

### `--probe` warning

The npm `freebuff` package is a launcher that can download/update the native binary on first run.
`doctor --probe` therefore runs only when requested, uses an 8s timeout, and reports a warning
instead of failing if the probe errors. Secret values, credential files, and config-dir contents are
never read or printed.

## `appimage inspect`

Offline static inspection of a Freebuff Desktop AppImage or extracted AppDir:
`freebuff-bridge appimage inspect <AppImage|AppDir> [--json | --markdown] [--keep-extracted]`.
`--markdown` prints a safe GitHub-flavored Markdown inspection summary (field/markers/resources/
warnings tables; same escaping/URL/@/mailto hardening as `appimage diff --markdown`) and is mutually
exclusive with `--json` (exit 2). Reports identity, hashes, runtime version, bundled resources, and static guard/MCP/ACP markers
without starting the Electron app or orchestrator. File inputs run only the AppImage runtime's
`--appimage-extract` (and `--appimage-version`) inside a private temp dir; directory inputs execute
nothing. Exit 0 = inspected (`ok: true`), 1 = invalid input/extraction failure/`ok: false`,
2 = usage error. The JSON report contract is [appimage-inspect.schema.json](appimage-inspect.schema.json)
(JSON Schema draft 2020-12, strict `additionalProperties: false`). Full details, safety model, and
limits: [appimage.md](appimage.md).

## `appimage diff`

Offline comparison of two Freebuff Desktop AppImages, extracted AppDirs, or saved inspection-report
JSON files (a positional path ending in `.json` is parsed as a saved report; e.g.
`appimage inspect … --json > baseline.json` then `appimage diff baseline.json new.AppImage`):
`freebuff-bridge appimage diff <before> <after> [--json | --markdown] [--fail-on-change] [--fail-on-signal]`.
Reuses the `inspect` safety model, runs AppImage/AppDir inspections sequentially, never executes
Electron/orchestrator, and reports sorted changes with `expected` tags for build-noise fields,
mixed-kind notes, and side-prefixed errors. `--markdown` emits a GitHub-flavored Markdown summary
(with HTML-entity escaping for untrusted values) and is mutually exclusive with `--json`. Report
inputs are bounded (≤ 1 MiB), strictly validated, sanitized, never executed, and rejected with exit
1 (`invalid_input`) if malformed. Exit 0 = both inspections ok (with no policy flag, or
no policy-triggering change); 1 = thrown failure (missing/invalid input or extraction error: error on
stderr, no stdout report) **or** a completed inspection with `ok: false` (report still printed with
`result: FAILED`), taking precedence over exit 3; 2 = usage error (including both policy flags or
both `--json` and `--markdown`); 3 = policy triggered (`--fail-on-change` for any change,
`--fail-on-signal` for any `expected: false` change; report still printed, one-line diagnostic on
stderr). The JSON report contract is [appimage-diff.schema.json](appimage-diff.schema.json)
(JSON Schema draft 2020-12, strict `additionalProperties: false`). Full details:
[appimage.md](appimage.md#comparing-two-artifacts-appimage-diff).

## Protocol modes

- `freebuff-bridge mcp` — see [mcp.md](mcp.md).
- `freebuff-bridge acp` — see [acp.md](acp.md).

Both keep stdout for protocol only and write diagnostics to stderr. `FREEBUFF_BRIDGE_DEBUG=1` adds
redacted stderr lines.

## Environment

| Variable | Meaning |
| --- | --- |
| `FREEBUFF_BIN` | Official Freebuff CLI executable (preferred). |
| `FREEBUFF_CLI_PATH` | Legacy alias for `FREEBUFF_BIN`. |
| `FREEBUFF_CONFIG_DIR` | Official CLI config dir (absolute; default `~/.config/manicode`). |
| `FREEBUFF_BRIDGE_WORKSPACE` | Default workspace for MCP calls and relative `cwd`. |
| `FREEBUFF_BRIDGE_TRUST_AGENTS=1` | Pass `--trust-agents` to the CLI. Off by default. |
| `FREEBUFF_BRIDGE_ALLOWED_ROOTS` | Optional path-delimiter-separated workspace allowlist. |
| `FREEBUFF_BRIDGE_DEBUG=1` | Redacted stderr diagnostics. |

## Packaging

`package.json` exposes `bin.freebuff-bridge → dist/cli.js` and limits published files to `dist`,
`README.md`, `LICENSE`, `CHANGELOG.md`, and `SECURITY.md` (plus `package.json`). `npm pack --dry-run`
is the sanity check; v0.15.0 is not published to npm.
