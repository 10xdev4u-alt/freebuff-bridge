# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x (`dev` / upcoming) | yes |
| 0.1.x (released) | security fixes only |
| older / unpublished | no |

## Reporting a vulnerability

This is a public repository. Report vulnerabilities privately through GitHub Security Advisories on
`10xdev4u-alt/freebuff-bridge` (Security → Report a vulnerability). If advisories are unavailable,
open a minimal issue that describes the impact without exploit details, secrets, or personal data.

Please include:

- Affected version/commit and environment (OS, Node version, MCP or ACP host).
- A minimal reproduction using the fake CLI where possible.
- Impact assessment against the trust model in [docs/security/threat-model.md](docs/security/threat-model.md).

Do **not** include Freebuff credentials, tokens, cookies, real config files, or personal data in a
report. The maintainers will never ask for your Freebuff login or credential files.

## Scope

In scope:

- `freebuff-bridge` source, CLI, MCP server, ACP agent, doctor, AppImage inspector, and packaging.
- Guardrail violations: reading/replaying Freebuff credentials, calling Freebuff backend endpoints,
  imitating official client identity, bypassing login/ads/quota/approvals, or auto-confirming
  takeover/unknown prompts.
- Secret leakage in logs/errors/pane tails/diagnostic metadata; prompt/terminal injection; workspace
  or chat-store path traversal; child-process orphaning; resource exhaustion in bridge-owned state.

Out of scope:

- Vulnerabilities in Freebuff itself, the official CLI, CodebuffAI services, or MCP/ACP host
  applications — report those to their maintainers.
- Same-user local attackers who can already run the official CLI directly.
- Areas documented as limits in [docs/architecture.md](docs/architecture.md) (e.g., unprevented
  model output content or host-controlled `confirmAdmission`/`--trust-agents` opt-ins).

## Safety model

See [docs/security/threat-model.md](docs/security/threat-model.md) for assets, trust boundaries,
threat catalogue, and adversarial review register. The bridge never handles Freebuff account
credentials; login, ads, quota, and approvals stay with the official CLI.
