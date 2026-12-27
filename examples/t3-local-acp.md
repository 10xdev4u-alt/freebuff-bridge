# T3 Code — local ACP command (pre-alpha, placeholder paths)

T3 Code runs the `freebuff-bridge` process as an ACP agent over stdio. T3 does **not** expand shell syntax in arguments: one argument per row.

## Steps

1. T3 Code: **Settings → Providers → Add provider → Set up manually → Run a local command**.
2. Display name: `Freebuff Bridge (pre-alpha)`.
3. Command (absolute path; replace `<PATH>`):
   `<PATH>/freebuff-bridge/bin/freebuff-bridge`
4. Arguments, one per row:
   - `acp`
   - `--stdio`
5. Environment variables (instance-level), if needed:
   - `FREEBUFF_BIN=<PATH>/freebuff-bridge/bin/freebuff-bridge`
   - `FREEBUFF_BRIDGE_WORKSPACE=/absolute/path/to/workspace`
6. Save, then start a thread and select the provider. T3 negotiates ACP v2 preview and falls back to v1 automatically.

Notes:

- On mobile: **Add provider → Enter manually**, **Agent source → Local command**.
- If T3 cannot find the binary, use the absolute path (`which freebuff-bridge` / full path), not a bare name.
- Do not put logs on stdout; the bridge must write logs to stderr. T3 treats stdout as ACP JSON-RPC.
- For `claude-agent-acp` only, `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` forces ACP v1 (T3 docs). Our bridge should not need this variable.

Smoke check outside T3 (if the CLI supports it):

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' \
  | <PATH>/freebuff-bridge/bin/freebuff-bridge acp --stdio
```

Expect a JSON-RPC response with `protocolVersion` and `capabilities`/`agentCapabilities`. If the process exits immediately, check stderr and the binary path.

**Status:** pre-alpha; not verified against a live T3 build in this research pass. Paths are placeholders.
