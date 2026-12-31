#!/usr/bin/env node
import { runAcpCommand } from './acp-server.js';
import {
  diffAppImages,
  formatAppImageDiffMarkdown,
  formatAppImageDiffReport,
  formatAppImageMarkdown,
  formatAppImageReport,
  inspectAppImage,
} from './appimage.js';
import { formatDoctorReport, runDoctor } from './doctor.js';
import { asBridgeError } from './errors.js';
import { runMcpCommand } from './mcp-server.js';
import { VERSION } from './version.js';

export const USAGE = `freebuff-bridge ${VERSION} — MCP + ACP bridge for the official Freebuff CLI

Usage:
  freebuff-bridge mcp                 Serve MCP over stdio
  freebuff-bridge acp                 Serve ACP v1 over stdio (T3 Code, Zed)
  freebuff-bridge doctor [options]    Check the local environment (read-only)
  freebuff-bridge appimage inspect <AppImage|AppDir> [options]
                                      Offline static inspection of a Freebuff Desktop AppImage
  freebuff-bridge appimage diff <before> <after> [options]
                                      Compare Desktop AppImages/AppDirs or saved inspect reports offline
  freebuff-bridge --help              Show this help
  freebuff-bridge --version           Print the version

Doctor options:
  --json     Machine-readable JSON report (no env values or credentials)
  --probe    Also run \`freebuff --version\` with an 8s timeout (the npm launcher may download a binary)

AppImage inspect options:
  --json            Machine-readable JSON report
  --markdown        GitHub-flavored Markdown summary report (mutually exclusive with --json)
  --keep-extracted  Keep the extracted squashfs-root and print its path (file input only)
  --app-dir <dir>   Accepted as \`appimage inspect --app-dir <dir>\` too; equivalent to passing <dir>

AppImage diff options:
  --json            Machine-readable JSON diff report
  --markdown        GitHub-flavored Markdown summary report (mutually exclusive with --json)
  --fail-on-change  Exit 3 if both inspections are ok and any change is found
  --fail-on-signal  Exit 3 if both inspections are ok and any change has expected=false
                    (mutually exclusive with --fail-on-change)

Exit codes:
  0  success, or doctor / appimage inspect / appimage diff passed (warnings allowed; changed or
     not, unless a diff policy flag triggers)
  1  doctor found a failing check, or an appimage inspect/diff failed or was not ok
  2  usage error
  3  appimage diff policy triggered (--fail-on-change or --fail-on-signal)

Environment:
  FREEBUFF_BIN                   Official Freebuff CLI executable (preferred)
  FREEBUFF_CLI_PATH              Legacy alias for FREEBUFF_BIN
  FREEBUFF_CONFIG_DIR            Official CLI config dir (absolute; default ~/.config/manicode)
  FREEBUFF_BRIDGE_WORKSPACE      Default workspace for MCP calls
  FREEBUFF_BRIDGE_TRUST_AGENTS   Set to 1 to pass --trust-agents to the CLI (off by default)
  FREEBUFF_BRIDGE_ALLOWED_ROOTS  Optional path-delimiter-separated workspace allowlist
  FREEBUFF_BRIDGE_DEBUG          Set to 1 for redacted stderr diagnostics

The bridge drives the installed official Freebuff CLI only. It never reads
credentials, calls Freebuff's backend, or bypasses login/ads/quota/approvals.
`;

interface CliIo {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
}

export async function runCli(argv: string[], io: CliIo = {}): Promise<number> {
  const out = io.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const err = io.stderr ?? ((chunk: string) => process.stderr.write(chunk));
  // `--stdio` is accepted as a harmless no-op for older host snippets.
  const args = argv.filter((arg) => arg !== '--stdio');
  const command = args[0];

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    out(USAGE);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    out(`${VERSION}\n`);
    return 0;
  }

  const rest = args.slice(1);

  if (command === 'mcp' || command === 'acp') {
    if (rest.length > 0) {
      err(`freebuff-bridge: unexpected argument(s) for ${command}: ${rest.join(' ')}\n`);
      return 2;
    }
    if (command === 'mcp') await runMcpCommand({ env: process.env });
    else await runAcpCommand({ env: process.env });
    return 0;
  }

  if (command === 'doctor') {
    let json = false;
    let probe = false;
    for (const flag of rest) {
      if (flag === '--json') json = true;
      else if (flag === '--probe') probe = true;
      else if (flag === '--help' || flag === '-h') {
        out(USAGE);
        return 0;
      } else {
        err(`freebuff-bridge: unknown doctor option "${flag}". Run freebuff-bridge doctor --help.\n`);
        return 2;
      }
    }
    const report = await runDoctor({ env: process.env, probe });
    out(json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorReport(report));
    return report.ok ? 0 : 1;
  }

  if (command === 'appimage') {
    if (rest.length === 0 || rest[0] === '--help' || rest[0] === '-h' || rest[0] === 'help') {
      out(USAGE);
      return 0;
    }
    if (rest[0] === 'diff') {
      let json = false;
      let markdown = false;
      let failOnChange = false;
      let failOnSignal = false;
      const positionals: string[] = [];
      const diffArgs = rest.slice(1);
      for (const arg of diffArgs) {
        if (arg === '--json') json = true;
        else if (arg === '--markdown') markdown = true;
        else if (arg === '--fail-on-change') failOnChange = true;
        else if (arg === '--fail-on-signal') failOnSignal = true;
        else if (arg === '--help' || arg === '-h') {
          out(USAGE);
          return 0;
        } else if (arg.startsWith('-')) {
          err(`freebuff-bridge: unknown appimage diff option "${arg}". Run freebuff-bridge appimage --help.\n`);
          return 2;
        } else {
          positionals.push(arg);
        }
      }
      if (failOnChange && failOnSignal) {
        err('freebuff-bridge: --fail-on-change and --fail-on-signal are mutually exclusive. Choose one policy.\n');
        return 2;
      }
      if (json && markdown) {
        err('freebuff-bridge: --json and --markdown are mutually exclusive. Choose one output format.\n');
        return 2;
      }
      if (positionals.length !== 2) {
        err('freebuff-bridge: appimage diff requires exactly two AppImage or AppDir paths. Run freebuff-bridge appimage --help.\n');
        return 2;
      }
      try {
        const report = await diffAppImages(positionals[0]!, positionals[1]!);
        out(json ? `${JSON.stringify(report, null, 2)}\n` : markdown ? formatAppImageDiffMarkdown(report) : formatAppImageDiffReport(report));
        if (!report.ok) return 1;
        const signalChanges = report.changes.filter((change) => !change.expected).length;
        const policyTriggered = (failOnChange && report.changed) || (failOnSignal && signalChanges > 0);
        if (policyTriggered) {
          const detail = failOnChange
            ? `${report.changes.length} change(s) found`
            : `${signalChanges} unexpected change(s) found`;
          err(`freebuff-bridge: appimage diff policy triggered (${failOnChange ? '--fail-on-change' : '--fail-on-signal'}): ${detail}.\n`);
          return 3;
        }
        return 0;
      } catch (error) {
        const bridgeError = asBridgeError(error, 'appimage_failed');
        err(`freebuff-bridge: appimage diff failed (${bridgeError.code}): ${bridgeError.message}${bridgeError.hint ? `\nHint: ${bridgeError.hint}` : ''}\n`);
        return 1;
      }
    }
    if (rest[0] !== 'inspect') {
      err(`freebuff-bridge: unknown appimage subcommand "${rest[0]}". Run freebuff-bridge appimage --help.\n`);
      return 2;
    }
    let json = false;
    let markdown = false;
    let keepExtracted = false;
    const positionals: string[] = [];
    const inspectArgs = rest.slice(1);
    for (let index = 0; index < inspectArgs.length; index += 1) {
      const arg = inspectArgs[index]!;
      if (arg === '--json') json = true;
      else if (arg === '--markdown') markdown = true;
      else if (arg === '--keep-extracted') keepExtracted = true;
      else if (arg === '--help' || arg === '-h') {
        out(USAGE);
        return 0;
      } else if (arg === '--app-dir') {
        const value = inspectArgs[index + 1];
        if (!value || value.startsWith('-')) {
          err('freebuff-bridge: --app-dir requires a directory path.\n');
          return 2;
        }
        positionals.push(value);
        index += 1;
      } else if (arg.startsWith('-')) {
        err(`freebuff-bridge: unknown appimage inspect option "${arg}". Run freebuff-bridge appimage --help.\n`);
        return 2;
      } else {
        positionals.push(arg);
      }
    }
    if (json && markdown) {
      err('freebuff-bridge: --json and --markdown are mutually exclusive. Choose one output format.\n');
      return 2;
    }
    if (positionals.length !== 1) {
      err('freebuff-bridge: appimage inspect requires exactly one AppImage file or AppDir path. Run freebuff-bridge appimage --help.\n');
      return 2;
    }
    try {
      const report = await inspectAppImage(positionals[0]!, { keepExtracted });
      out(json ? `${JSON.stringify(report, null, 2)}\n` : markdown ? formatAppImageMarkdown(report) : formatAppImageReport(report));
      return report.ok ? 0 : 1;
    } catch (error) {
      const bridgeError = asBridgeError(error, 'appimage_failed');
      err(`freebuff-bridge: appimage inspect failed (${bridgeError.code}): ${bridgeError.message}${bridgeError.hint ? `\nHint: ${bridgeError.hint}` : ''}\n`);
      return 1;
    }
  }

  err(`freebuff-bridge: unknown command "${command}". Run freebuff-bridge --help.\n`);
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`freebuff-bridge: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
