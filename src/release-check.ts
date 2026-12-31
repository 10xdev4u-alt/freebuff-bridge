import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ReleaseCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyReleaseOptions {
  root?: string;
  skipCommands?: boolean;
  appimage?: string;
  print?: (line: string) => void;
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REQUIRED_PACK_FILES = [
  'dist/cli.js',
  'dist/acp-server.js',
  'dist/mcp-server.js',
  'dist/doctor.js',
  'dist/appimage.js',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'SECURITY.md',
  'package.json',
];
const MARKDOWN_ROOTS = ['README.md', 'CHANGELOG.md', 'TEAM.md', 'AGENTS.md', 'SECURITY.md'];

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readText(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

function readJson(filePath: string): Record<string, unknown> | undefined {
  const text = readText(filePath);
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function listFilesRecursive(dir: string, predicate: (filePath: string) => boolean, root: string): string[] {
  const results: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
      results.push(...listFilesRecursive(full, predicate, root));
    } else if (entry.isFile() && predicate(full)) {
      results.push(path.relative(root, full).split(path.sep).join('/'));
    }
  }
  return results;
}

function collectSourceAndTestFiles(root: string): string[] {
  const files: string[] = [];
  for (const dir of ['src', 'test']) {
    files.push(...listFilesRecursive(path.join(root, dir), (file) => /\.(?:ts|mjs|js)$/.test(file), root));
  }
  return files.sort();
}

/** Extract link destinations from inline markdown links (incl. <...> and balanced parens) and reference definitions. */
export function extractMarkdownLinkTargets(markdown: string): string[] {
  const targets: string[] = [];
  const unescape = (raw: string): string => raw.replace(/\\([\\()<> ])/g, '$1');
  let index = 0;
  while (index < markdown.length) {
    const openBracket = markdown.indexOf('[', index);
    if (openBracket === -1) break;
    let cursor = openBracket + 1;
    let bracketDepth = 1;
    while (cursor < markdown.length && bracketDepth > 0) {
      const char = markdown[cursor]!;
      if (char === '\\') {
        cursor += 2;
        continue;
      }
      if (char === '[') bracketDepth += 1;
      else if (char === ']') bracketDepth -= 1;
      cursor += 1;
    }
    if (bracketDepth !== 0 || markdown[cursor] !== '(') {
      index = openBracket + 1;
      continue;
    }
    cursor += 1;
    while (cursor < markdown.length && /\s/.test(markdown[cursor]!)) cursor += 1;
    let destination = '';
    let parsed = false;
    if (markdown[cursor] === '<') {
      cursor += 1;
      while (cursor < markdown.length) {
        const char = markdown[cursor]!;
        if (char === '\\' && cursor + 1 < markdown.length) {
          destination += char + markdown[cursor + 1]!;
          cursor += 2;
          continue;
        }
        if (char === '>') {
          cursor += 1;
          parsed = true;
          break;
        }
        if (char === '<' || char === '\n') break;
        destination += char;
        cursor += 1;
      }
    } else {
      let parenDepth = 0;
      parsed = true;
      while (cursor < markdown.length) {
        const char = markdown[cursor]!;
        if (char === '\\' && cursor + 1 < markdown.length) {
          destination += char + markdown[cursor + 1]!;
          cursor += 2;
          continue;
        }
        if (char === '(') {
          parenDepth += 1;
          destination += char;
          cursor += 1;
          continue;
        }
        if (char === ')') {
          if (parenDepth === 0) break;
          parenDepth -= 1;
          destination += char;
          cursor += 1;
          continue;
        }
        if (parenDepth === 0 && /\s/.test(char)) break;
        if (char === '<') {
          parsed = false;
          break;
        }
        destination += char;
        cursor += 1;
      }
      if (parenDepth !== 0) parsed = false;
    }
    if (parsed) {
      while (cursor < markdown.length && /\s/.test(markdown[cursor]!)) cursor += 1;
      if (markdown[cursor] === '"' || markdown[cursor] === "'" || markdown[cursor] === '(') {
        const closing = markdown[cursor] === '(' ? ')' : markdown[cursor]!;
        cursor += 1;
        while (cursor < markdown.length && markdown[cursor] !== closing) {
          if (markdown[cursor] === '\\') cursor += 1;
          cursor += 1;
        }
        if (cursor < markdown.length) cursor += 1;
        while (cursor < markdown.length && /\s/.test(markdown[cursor]!)) cursor += 1;
      }
      if (markdown[cursor] === ')') {
        if (destination) targets.push(unescape(destination));
        index = cursor + 1;
        continue;
      }
    }
    index = openBracket + 1;
  }
  const reference = /^\s*\[[^\]]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm;
  for (const match of markdown.matchAll(reference)) {
    const target = match[1] ?? match[2];
    if (target) targets.push(unescape(target));
  }
  return targets;
}

/** Return local relative targets that do not exist relative to `filePath`. */
export function findMissingRelativeLinks(root: string, filePath: string, markdown: string): string[] {
  const missing: string[] = [];
  const baseDir = path.dirname(path.join(root, filePath));
  for (const raw of extractMarkdownLinkTargets(markdown)) {
    let target = raw.trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    if (!target || target.startsWith('#') || target.startsWith('/') || target.startsWith('//')) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) continue;
    const withoutFragment = target.split('#')[0]!.split('?')[0]!;
    if (!withoutFragment) continue;
    let decoded = withoutFragment;
    try {
      decoded = decodeURIComponent(withoutFragment);
    } catch {
      // keep raw target for the existence check
    }
    if (!fs.existsSync(path.resolve(baseDir, decoded))) missing.push(target);
  }
  return Array.from(new Set(missing)).sort();
}

export function collectMarkdownFiles(root: string): string[] {
  const files = new Set<string>();
  for (const name of MARKDOWN_ROOTS) {
    if (fs.existsSync(path.join(root, name))) files.add(name);
  }
  for (const dir of ['docs', 'examples']) {
    for (const rel of listFilesRecursive(path.join(root, dir), (file) => file.endsWith('.md'), root)) files.add(rel);
  }
  return Array.from(files).sort();
}

interface WorkflowScanLine {
  lineNo: number;
  indent: number;
  /** Line content with YAML comments stripped and leading whitespace removed. */
  text: string;
  /** Trimmed raw line including any inline comment (for pin/version comments). */
  raw: string;
}

function splitYamlComment(raw: string): { value: string; comment: string } {
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        quote = undefined;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (raw[i + 1] === "'") i += 1;
        else quote = undefined;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return { value: raw.slice(0, i).trimEnd(), comment: raw.slice(i + 1).trim() };
    }
  }
  return { value: raw, comment: '' };
}

function closingQuoteIndex(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote === '"' && ch === '\\') {
      i += 1;
    } else if (quote === "'" && ch === "'" && text[i + 1] === "'") {
      i += 1;
    } else if (ch === quote) {
      return i;
    }
  }
  return -1;
}

function findMatchingDelimiter(text: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      const end = closingQuoteIndex(text, i);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      const end = closingQuoteIndex(text, i);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') {
      depth += 1;
    } else if (ch === ']' || ch === '}' || ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === delimiter && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function findTopLevelColon(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      const end = closingQuoteIndex(text, i);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') {
      depth += 1;
    } else if (ch === ']' || ch === '}' || ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ':' && depth === 0) {
      return i;
    }
  }
  return -1;
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall back to stripping the surrounding quotes.
    }
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function splitFlowMappingEntries(inner: string): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const part of splitTopLevel(inner, ',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = findTopLevelColon(trimmed);
    if (colon < 0) continue;
    entries.push([unquoteYamlScalar(trimmed.slice(0, colon)), trimmed.slice(colon + 1).trim()]);
  }
  return entries;
}

/** Extract `uses` values from flow mappings (`{ uses: owner/repo@ref }`), including quoted keys. */
function extractFlowUses(text: string): string[] {
  const values: string[] = [];
  const visit = (segment: string): void => {
    let index = 0;
    while (index < segment.length) {
      const ch = segment[index]!;
      if (ch === '"' || ch === "'") {
        const end = closingQuoteIndex(segment, index);
        if (end < 0) return;
        index = end + 1;
        continue;
      }
      if (ch === '{') {
        const end = findMatchingDelimiter(segment, index, '{', '}');
        if (end < 0) return;
        for (const [key, value] of splitFlowMappingEntries(segment.slice(index + 1, end))) {
          if (key === 'uses') values.push(value);
          else if (key !== 'with' && value.includes('{')) visit(value);
        }
        index = end + 1;
        continue;
      }
      index += 1;
    }
  };
  visit(text);
  return values;
}

/**
 * Line scanner that strips comments and drops block-scalar bodies (`run: |`,
 * `description: >`, ...) so script content is not mistaken for workflow policy.
 */
function cleanWorkflowLines(text: string): WorkflowScanLine[] {
  const lines: WorkflowScanLine[] = [];
  let blockScalarIndent: number | null = null;
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    if (blockScalarIndent !== null) {
      if (rawLine.trim() === '') continue;
      const rawIndent = rawLine.length - rawLine.trimStart().length;
      if (rawIndent > blockScalarIndent) continue;
      blockScalarIndent = null;
    }
    const content = splitYamlComment(rawLine).value.trim();
    if (!content) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    lines.push({ lineNo: index + 1, indent, text: content, raw: rawLine.trim() });
    if (/:\s*[|>][0-9+-]*$/.test(content) || /^(?:-\s+)?[|>][0-9+-]*$/.test(content)) {
      blockScalarIndent = indent;
    }
  }
  return lines;
}

function flowMappingHasForbiddenTrigger(inner: string): boolean {
  return splitFlowMappingEntries(inner).some(([key]) => key === 'pull_request_target');
}

/** Check one `on` value: scalar, flow sequence, flow mapping, or inline mapping entry. */
function triggerValueHasForbidden(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (value.startsWith('[')) {
    const end = findMatchingDelimiter(value, 0, '[', ']');
    const inner = value.slice(1, end < 0 ? value.length : end);
    return splitTopLevel(inner, ',').some((item) => {
      const entry = item.trim();
      if (!entry) return false;
      if (entry.startsWith('{')) {
        const mapEnd = findMatchingDelimiter(entry, 0, '{', '}');
        return flowMappingHasForbiddenTrigger(entry.slice(1, mapEnd < 0 ? entry.length : mapEnd));
      }
      const colon = findTopLevelColon(entry);
      if (colon >= 0) return unquoteYamlScalar(entry.slice(0, colon)) === 'pull_request_target';
      return unquoteYamlScalar(entry) === 'pull_request_target';
    });
  }
  if (value.startsWith('{')) {
    const end = findMatchingDelimiter(value, 0, '{', '}');
    return flowMappingHasForbiddenTrigger(value.slice(1, end < 0 ? value.length : end));
  }
  return unquoteYamlScalar(value) === 'pull_request_target';
}

/** Find top-level `on:` blocks that include a forbidden `pull_request_target` trigger. */
function findForbiddenTriggers(lines: WorkflowScanLine[]): number[] {
  const hits: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.indent !== 0) continue;
    const onMatch = /^(?:"on"|'on'|on)\s*:\s*(.*)$/.exec(line.text);
    if (!onMatch) continue;
    const rest = onMatch[1]!.trim();
    if (rest) {
      if (triggerValueHasForbidden(rest)) hits.push(line.lineNo);
      continue;
    }
    let childIndent: number | undefined;
    for (let next = index + 1; next < lines.length; next += 1) {
      const child = lines[next]!;
      if (child.indent === 0) break;
      if (childIndent === undefined) childIndent = child.indent;
      if (child.indent !== childIndent) continue;
      const body = child.text;
      if (body.startsWith('-')) {
        const item = body.replace(/^-\s*/, '').trim();
        if (item && triggerValueHasForbidden(item)) hits.push(child.lineNo);
        continue;
      }
      const colon = findTopLevelColon(body);
      if (colon >= 0) {
        if (unquoteYamlScalar(body.slice(0, colon)) === 'pull_request_target') hits.push(child.lineNo);
      } else if (body.startsWith('{') && triggerValueHasForbidden(body)) {
        hits.push(child.lineNo);
      }
    }
  }
  return hits;
}

interface WorkflowAuditState {
  pinIssues: string[];
  triggerIssues: string[];
  actionUses: number;
}

function auditUsesValue(
  rel: string,
  lineNo: number,
  rawValue: string,
  fallbackComment: string,
  state: WorkflowAuditState,
): void {
  const { value: beforeComment, comment: ownComment } = splitYamlComment(rawValue);
  const value = unquoteYamlScalar(beforeComment);
  const comment = (ownComment || fallbackComment).trim();
  if (!value) {
    state.pinIssues.push(`${rel}:${lineNo} uses must be owner/repo[/path]@<40-hex-sha> (empty)`);
    return;
  }
  if (value.startsWith('./')) return;
  state.actionUses += 1;
  if (value.startsWith('docker://')) {
    if (!/^docker:\/\/[^\s@]+@sha256:[0-9a-f]{64}$/.test(value)) {
      state.pinIssues.push(`${rel}:${lineNo} docker action must be pinned by digest (${value})`);
    }
    return;
  }
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) {
    state.pinIssues.push(`${rel}:${lineNo} uses must be owner/repo[/path]@<40-hex-sha> (${value})`);
    return;
  }
  const action = value.slice(0, at);
  const ref = value.slice(at + 1);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?$/.test(action)) {
    state.pinIssues.push(`${rel}:${lineNo} invalid action reference (${value})`);
    return;
  }
  if (!/^[0-9a-f]{40}$/.test(ref)) state.pinIssues.push(`${rel}:${lineNo} ${action} must be pinned to a 40-hex commit SHA (got ${ref})`);
  if (!/^v\d+\.\d+\.\d+(?=$|\s)/.test(comment)) {
    state.pinIssues.push(`${rel}:${lineNo} ${action} missing version comment (# vX.Y.Z)`);
  }
}

function flowBraceDelta(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      const end = closingQuoteIndex(text, i);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
  }
  return depth;
}

/** Audit one workflow file for action pinning and forbidden triggers. */
function auditWorkflowText(rel: string, text: string): WorkflowAuditState {
  const state: WorkflowAuditState = { pinIssues: [], triggerIssues: [], actionUses: 0 };
  const lines = cleanWorkflowLines(text);
  for (const lineNo of findForbiddenTriggers(lines)) state.triggerIssues.push(`${rel}:${lineNo}`);
  let flowBuffer: string | undefined;
  let flowStartLine = 0;
  let flowComments: string[] = [];
  const flushFlow = (): void => {
    if (flowBuffer === undefined) return;
    for (const rawValue of extractFlowUses(flowBuffer)) {
      auditUsesValue(rel, flowStartLine, rawValue, flowComments.join(' ').trim(), state);
    }
    flowBuffer = undefined;
    flowComments = [];
  };
  for (const line of lines) {
    const lineComment = splitYamlComment(line.raw).comment;
    if (flowBuffer === undefined) {
      const usesMatch = /^(?:-\s+)?(?:(?:["']uses["'])|uses)\s*:\s*(.*)$/.exec(line.raw);
      if (usesMatch) auditUsesValue(rel, line.lineNo, usesMatch[1]!, '', state);
      if (/^(?:-\s+)?(?:run|script|shell)\s*:/.test(line.text) || !line.text.includes('{')) continue;
      flowBuffer = line.text;
      flowStartLine = line.lineNo;
      flowComments = lineComment ? [lineComment] : [];
    } else {
      flowBuffer += `\n${line.text}`;
      if (lineComment) flowComments.push(lineComment);
    }
    if (flowBraceDelta(flowBuffer) <= 0) flushFlow();
  }
  flushFlow();
  return state;
}

/**
 * Validate version consistency, release notes, changelog, docs and relative
 * markdown links in a repository checkout. Read-only; never mutates files.
 */
export function runStaticReleaseChecks(rootInput: string): ReleaseCheck[] {
  const root = path.resolve(rootInput);
  const checks: ReleaseCheck[] = [];
  const add = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };

  const pkg = readJson(path.join(root, 'package.json'));
  const version = typeof pkg?.version === 'string' ? pkg.version : undefined;
  if (!version) {
    add('version.package', false, 'package.json is missing a string version');
    return checks;
  }
  add('version.package', SEMVER.test(version), `${version}${SEMVER.test(version) ? '' : ' (not semver)'}`);

  const lock = readJson(path.join(root, 'package-lock.json'));
  add('version.package_lock_root', lock?.version === version, `package-lock.json version=${String(lock?.version)} (expected ${version})`);
  const lockPackageVersion = asRecord(asRecord(lock?.packages)?.[''])?.['version'];
  add('version.package_lock_package', lockPackageVersion === version, `packages[""].version=${String(lockPackageVersion)} (expected ${version})`);

  const versionSource = readText(path.join(root, 'src', 'version.ts'));
  const tsVersion = versionSource?.match(/export const VERSION = ['"]([^'"]+)['"]/)?.[1];
  add('version.source', tsVersion === version, `src/version.ts VERSION=${String(tsVersion)} (expected ${version})`);

  const changelog = readText(path.join(root, 'CHANGELOG.md')) ?? '';
  const changelogPattern = new RegExp(`^## \\[${escapeRegex(version)}\\] — \\d{4}-\\d{2}-\\d{2}$`, 'm');
  add('changelog.section', changelogPattern.test(changelog), `CHANGELOG.md has "## [${version}] — YYYY-MM-DD"`);
  add('changelog.unreleased', /^## \[Unreleased\]$/m.test(changelog), 'CHANGELOG.md has an [Unreleased] section');

  const releaseNotesRel = `docs/release-notes-v${version}.md`;
  const releaseNotes = readText(path.join(root, releaseNotesRel));
  add('release_notes.file', Boolean(releaseNotes?.trim()), `${releaseNotesRel} exists and is non-empty`);
  add(
    'release_notes.version',
    releaseNotes ? releaseNotes.includes(`v${version}`) || releaseNotes.includes(`[${version}]`) : false,
    `${releaseNotesRel} mentions ${version}`,
  );

  const readme = readText(path.join(root, 'README.md')) ?? '';
  const escapedVersion = escapeRegex(version);
  add('readme.status', new RegExp(`Status: \`v${escapedVersion}\``).test(readme), `README status mentions v${version}`);
  add('readme.main', new RegExp(`Currently \`v${escapedVersion}\``).test(readme), `README main version mentions v${version}`);

  const cliDoc = readText(path.join(root, 'docs', 'cli.md')) ?? '';
  add('cli_doc.doctor', cliDoc.includes(`freebuff-bridge ${version} doctor`), `docs/cli.md doctor example uses ${version}`);
  add('cli_doc.json', cliDoc.includes(`"version": "${version}"`), `docs/cli.md JSON example uses ${version}`);
  add('cli_doc.packaging', cliDoc.includes(`v${version} is not published`), `docs/cli.md packaging note uses v${version}`);

  const cliTest = readText(path.join(root, 'test', 'cli.test.ts')) ?? '';
  const mcpTest = readText(path.join(root, 'test', 'mcp-server.test.ts')) ?? '';
  const versionAssertion = `version.stdout, '${version}\\n'`;
  const doctorAssertion = `report.bridge.version, '${version}'`;
  add('tests.cli_version', cliTest.includes(versionAssertion), `test/cli.test.ts --version assertion pins ${version}`);
  add('tests.cli_doctor_version', cliTest.includes(doctorAssertion), `test/cli.test.ts doctor report assertion pins ${version}`);
  add('tests.mcp_version', mcpTest.includes(`freebuff-bridge ${escapeRegex(version)}`), `test/mcp-server.test.ts pins ${version}`);

  const priorVersions = listFilesRecursive(path.join(root, 'docs'), (file) => /^release-notes-v\d+\.\d+\.\d+\.md$/.test(path.basename(file)), root)
    .map((rel) => path.basename(rel).replace(/^release-notes-v/, '').replace(/\.md$/, ''))
    .filter((prior) => prior !== version);
  const staleHits: string[] = [];
  for (const file of collectSourceAndTestFiles(root)) {
    const text = readText(path.join(root, file)) ?? '';
    for (const prior of priorVersions) {
      const pattern = new RegExp(`(^|[^0-9.])${escapeRegex(prior)}([^0-9.]|$)`);
      if (text.includes(prior) && pattern.test(text)) staleHits.push(`${file} contains prior version ${prior}`);
    }
  }
  add('version.no_stale', staleHits.length === 0, staleHits.length === 0 ? 'no prior release versions in src/ or test/' : staleHits.join('; '));

  const markdownFiles = collectMarkdownFiles(root);
  const missingLinks: string[] = [];
  for (const rel of markdownFiles) {
    const text = readText(path.join(root, rel));
    if (text === undefined) continue;
    for (const target of findMissingRelativeLinks(root, rel, text)) missingLinks.push(`${rel} -> ${target}`);
  }
  add(
    'docs.links',
    missingLinks.length === 0,
    missingLinks.length === 0 ? `${markdownFiles.length} markdown files checked` : `missing: ${missingLinks.slice(0, 8).join('; ')}${missingLinks.length > 8 ? ` (+${missingLinks.length - 8} more)` : ''}`,
  );

  // Workflow hygiene: every external action `uses:` must be pinned to a full
  // 40-hex commit SHA with a version comment, and pull_request_target is forbidden.
  const workflowDir = path.join(root, '.github', 'workflows');
  const workflowFiles = listFilesRecursive(workflowDir, (file) => /\.ya?ml$/.test(file), root).sort();
  const pinIssues: string[] = [];
  const triggerIssues: string[] = [];
  let actionUses = 0;
  for (const rel of workflowFiles) {
    const text = readText(path.join(root, rel)) ?? '';
    const audit = auditWorkflowText(rel, text);
    pinIssues.push(...audit.pinIssues);
    triggerIssues.push(...audit.triggerIssues);
    actionUses += audit.actionUses;
  }
  add(
    'ci.action_pins',
    workflowFiles.length > 0 && actionUses > 0 && pinIssues.length === 0,
    workflowFiles.length === 0
      ? 'no workflow files found under .github/workflows'
      : pinIssues.length > 0
        ? pinIssues.slice(0, 6).join('; ')
        : `${actionUses} action uses pinned to SHAs in ${workflowFiles.length} workflow(s)`,
  );
  add(
    'ci.workflow_triggers',
    workflowFiles.length > 0 && triggerIssues.length === 0,
    workflowFiles.length === 0 ? 'no workflow files found' : triggerIssues.length > 0 ? `pull_request_target forbidden at ${triggerIssues.join(', ')}` : 'no pull_request_target triggers',
  );

  return checks;
}

/** Validate `npm pack --dry-run --json` output against package-content expectations. */
export function validatePackJson(parsed: unknown, expectedVersion?: string): ReleaseCheck[] {
  const checks: ReleaseCheck[] = [];
  const add = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };
  const entry = Array.isArray(parsed) ? asRecord(parsed[0]) : asRecord(Object.values(asRecord(parsed) ?? {})[0]);
  const files = Array.isArray(entry?.files)
    ? entry.files.map((file) => asRecord(file)?.path).filter((value): value is string => typeof value === 'string')
    : [];
  add('pack.json', Boolean(entry) && files.length > 0, files.length > 0 ? `${files.length} files` : 'npm pack JSON had no file list');
  if (expectedVersion !== undefined) add('pack.version', entry?.version === expectedVersion, `pack version=${String(entry?.version)} (expected ${expectedVersion})`);
  const missing = REQUIRED_PACK_FILES.filter((file) => !files.includes(file));
  add('pack.required', missing.length === 0, missing.length === 0 ? REQUIRED_PACK_FILES.join(', ') : `missing: ${missing.join(', ')}`);
  const forbidden = files.filter((file) => file.startsWith('src/') || file.startsWith('test/') || file.includes('node_modules'));
  add('pack.forbidden', forbidden.length === 0, forbidden.length === 0 ? 'no src/, test/, node_modules/' : `forbidden: ${forbidden.join(', ')}`);
  return checks;
}

function runCommand(name: string, command: string, args: string[], cwd: string, print: (line: string) => void): ReleaseCheck {
  print(`\n--- ${name}: ${command} ${args.join(' ')} ---`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.error) return { name, ok: false, detail: `failed to start: ${result.error.message}` };
  return { name, ok: result.status === 0, detail: result.status === 0 ? 'ok' : `exit ${String(result.status)}` };
}

function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function appImageTempDirs(): string[] {
  try {
    return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('freebuff-bridge-appimage-')).sort();
  } catch {
    return [];
  }
}

function runAppImageChecks(root: string, appimageInput: string): ReleaseCheck[] {
  const checks: ReleaseCheck[] = [];
  const add = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };
  const appimage = path.resolve(appimageInput);
  const cli = path.join(root, 'dist', 'cli.js');
  if (!fs.existsSync(appimage)) return [{ name: 'appimage.file', ok: false, detail: `not found: ${appimage}` }];
  if (!fs.existsSync(cli)) return [{ name: 'appimage.cli', ok: false, detail: `${cli} missing; run build first (do not use --skip-commands)` }];
  const beforeSha = sha256File(appimage);
  const beforeTemps = new Set(appImageTempDirs());

  const inspect = spawnSync(process.execPath, [cli, 'appimage', 'inspect', appimage, '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  let inspectReport: Record<string, unknown> | undefined;
  try {
    inspectReport = inspect.status === 0 ? JSON.parse(inspect.stdout) : undefined;
  } catch {
    inspectReport = undefined;
  }
  const inspectWarnings = Array.isArray(inspectReport?.warnings) ? inspectReport.warnings.length : -1;
  add(
    'appimage.inspect',
    inspect.status === 0 && inspectReport?.ok === true && inspectWarnings === 0,
    inspect.status !== 0
      ? `exit ${String(inspect.status)}: ${(inspect.stderr ?? '').trim().slice(0, 200)}`
      : `exit 0, ok=${String(inspectReport?.ok)}, warnings=${inspectWarnings}`,
  );

  const diff = spawnSync(process.execPath, [cli, 'appimage', 'diff', appimage, appimage, '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  let diffReport: Record<string, unknown> | undefined;
  try {
    diffReport = diff.status === 0 ? JSON.parse(diff.stdout) : undefined;
  } catch {
    diffReport = undefined;
  }
  add(
    'appimage.diff',
    diff.status === 0 && diffReport?.ok === true && diffReport?.changed === false,
    diff.status !== 0
      ? `exit ${String(diff.status)}: ${(diff.stderr ?? '').trim().slice(0, 200)}`
      : `exit 0, ok=${String(diffReport?.ok)}, changed=${String(diffReport?.changed)}`,
  );

  const afterSha = sha256File(appimage);
  add('appimage.sha256', beforeSha === afterSha, beforeSha === afterSha ? beforeSha.slice(0, 12) : `changed ${beforeSha.slice(0, 12)} -> ${afterSha.slice(0, 12)}`);
  const newTemps = appImageTempDirs().filter((name) => !beforeTemps.has(name));
  add('appimage.temp_cleanup', newTemps.length === 0, newTemps.length === 0 ? 'no leftover temp dirs' : `leftover: ${newTemps.join(', ')}`);
  return checks;
}

/** Run the complete release verification (static + gate commands + optional AppImage). Read-only. */
export function runVerifyRelease(options: VerifyReleaseOptions = {}): ReleaseCheck[] {
  const root = path.resolve(options.root ?? process.cwd());
  const print = options.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const checks: ReleaseCheck[] = [...runStaticReleaseChecks(root)];

  const pkg = readJson(path.join(root, 'package.json'));
  const version = typeof pkg?.version === 'string' ? pkg.version : undefined;

  if (!options.skipCommands) {
    checks.push(runCommand('typecheck', 'npm', ['run', 'typecheck'], root, print));
    checks.push(runCommand('test', 'npm', ['test'], root, print));
    checks.push(runCommand('build', 'npm', ['run', 'build'], root, print));

    print('\n--- pack: npm pack --dry-run --json ---');
    const pack = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (pack.status !== 0) {
      checks.push({ name: 'pack', ok: false, detail: `npm pack --dry-run failed (exit ${String(pack.status)}): ${(pack.stderr ?? '').trim().slice(0, 200)}` });
    } else {
      try {
        const parsed: unknown = JSON.parse(pack.stdout);
        checks.push(...validatePackJson(parsed, version));
      } catch {
        checks.push({ name: 'pack.json', ok: false, detail: 'could not parse npm pack JSON output' });
      }
    }
  }

  if (options.appimage) checks.push(...runAppImageChecks(root, options.appimage));
  return checks;
}

export interface ReleaseCliIo {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
}

const VERIFY_USAGE = `Usage: npm run verify:release -- [options]

Release verification for freebuff-bridge (static checks are read-only; gate commands may
refresh ignored dist/ build output):
  --skip-commands    Skip typecheck/test/build/pack commands (static checks only)
  --appimage <path>  Also run appimage inspect + diff-vs-self on a real AppImage
  --root <dir>       Repository root to check (default: current directory)
  --help             Show this help

Checks: version consistency (package.json, package-lock.json, src/version.ts, tests),
CHANGELOG section, release notes file, README/docs/cli.md version mentions, stale prior
versions in src/test, relative markdown links, gate commands, package contents, and optional
real-artifact inspect/diff with SHA-256 and temp-cleanup assertions.
Exit codes: 0 all checks passed, 1 one or more checks failed, 2 usage error.
`;

/** CLI entry point used by scripts/verify-release.ts and tests. */
export function runReleaseVerifyCli(argv: string[], io: ReleaseCliIo = {}): number {
  const out = io.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const err = io.stderr ?? ((chunk: string) => process.stderr.write(chunk));
  let skipCommands = false;
  let appimage: string | undefined;
  let root: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') {
      out(VERIFY_USAGE);
      return 0;
    }
    if (arg === '--skip-commands') skipCommands = true;
    else if (arg === '--appimage' || arg === '--root') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) {
        err(`freebuff-bridge: ${arg} requires a path.\n`);
        return 2;
      }
      if (arg === '--appimage') appimage = value;
      else root = value;
      index += 1;
    } else {
      err(`freebuff-bridge: unknown verify:release option "${arg}". Run with --help.\n`);
      return 2;
    }
  }
  const checks = runVerifyRelease({
    ...(root ? { root } : {}),
    skipCommands,
    ...(appimage ? { appimage } : {}),
    print: (line) => out(`${line}\n`),
  });
  out('\nRelease verification results:\n');
  for (const check of checks) out(`[${check.ok ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}\n`);
  const failed = checks.filter((check) => !check.ok).length;
  out(`\nsummary: ${checks.length - failed} pass, ${failed} fail\n`);
  return failed === 0 ? 0 : 1;
}
