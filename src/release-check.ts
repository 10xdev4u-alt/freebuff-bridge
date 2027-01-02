import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { auditDependabotConfig, auditWorkflowPermissions, auditWorkflowText } from './workflow-audit.js';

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
  /** Redirect gate-command stdio to the parent stderr so stdout stays machine-readable JSON. */
  jsonOutput?: boolean;
}

export interface VerifyReleaseJsonReport {
  schemaVersion: 1;
  ok: boolean;
  version: string | null;
  summary: { total: number; passed: number; failed: number };
  checks: ReleaseCheck[];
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
const REQUIRED_DOC_SCHEMAS = ['verify-release.schema.json', 'doctor.schema.json', 'appimage-inspect.schema.json', 'appimage-diff.schema.json'];
const DOC_SCHEMA_BASE_URL = 'https://github.com/10xdev4u-alt/freebuff-bridge/docs/';
const JSON_SCHEMA_DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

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

  // Published JSON Schema contracts: required files exist, are draft 2020-12 object
  // schemas with strict additionalProperties and required properties declared.
  const schemaIssues: string[] = [];
  const validSchemas: string[] = [];
  for (const file of REQUIRED_DOC_SCHEMAS) {
    const rel = `docs/${file}`;
    const raw = readText(path.join(root, 'docs', file));
    if (raw === undefined) {
      schemaIssues.push(`${rel}: missing`);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      schemaIssues.push(`${rel}: invalid JSON`);
      continue;
    }
    const schema = asRecord(parsed);
    if (!schema) {
      schemaIssues.push(`${rel}: root must be a JSON object`);
      continue;
    }
    const issues: string[] = [];
    if (schema.$schema !== JSON_SCHEMA_DRAFT_2020_12) issues.push('$schema must be draft 2020-12');
    if (schema.$id !== `${DOC_SCHEMA_BASE_URL}${file}`) issues.push('$id must match repo docs URL');
    if (typeof schema.title !== 'string' || schema.title.trim().length === 0) issues.push('missing title');
    if (typeof schema.description !== 'string' || schema.description.trim().length === 0) issues.push('missing description');
    if (schema.type !== 'object') issues.push('type must be object');
    if (schema.additionalProperties !== false) issues.push('additionalProperties must be false');
    const required = schema.required;
    const props = asRecord(schema.properties);
    const hasProps = Boolean(props && Object.keys(props).length > 0);
    if (!hasProps) issues.push('properties must be a non-empty object');
    if (!Array.isArray(required) || required.length === 0 || !required.every((key) => typeof key === 'string' && key.length > 0)) {
      issues.push('required must be a non-empty string array');
    } else if (hasProps) {
      for (const key of required) {
        if (typeof key === 'string' && props && !Object.hasOwn(props, key)) issues.push(`required property ${key} missing from properties`);
      }
    }
    const requiredKeys = Array.isArray(required) ? required : [];
    const schemaVersionField = props && Object.hasOwn(props, 'schemaVersion') ? asRecord(props.schemaVersion) : undefined;
    if (!requiredKeys.includes('schemaVersion')) issues.push('schemaVersion must be required with const 1');
    if (!schemaVersionField || schemaVersionField.const !== 1 || schemaVersionField.type !== 'number') {
      issues.push('schemaVersion property must have type number and const 1');
    }
    if (issues.length > 0) schemaIssues.push(`${rel}: ${issues.join(', ')}`);
    else validSchemas.push(file);
  }
  add(
    'docs.schemas',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${validSchemas.length} schema contract(s) valid: ${validSchemas.join(', ')}`
      : `invalid: ${schemaIssues.slice(0, 8).join('; ')}${schemaIssues.length > 8 ? ` (+${schemaIssues.length - 8} more)` : ''}`,
  );

  // Current-version verification record: exactly one docs/verification/v<version>-*.md,
  // non-empty, headed with a Markdown heading mentioning the version, linked from README.
  const verificationPattern = new RegExp(`^v${escapeRegex(version)}-.+\\.md$`);
  const verificationRecords = listFilesRecursive(path.join(root, 'docs', 'verification'), (file) => verificationPattern.test(path.basename(file)), root);
  let verificationOk = false;
  let verificationDetail = '';
  if (verificationRecords.length === 0) verificationDetail = `missing docs/verification/v${version}-*.md`;
  else if (verificationRecords.length > 1) verificationDetail = `multiple verification records: ${verificationRecords.join(', ')}`;
  else {
    const rel = verificationRecords[0]!;
    const text = readText(path.join(root, rel));
    if (!text || text.trim().length === 0) verificationDetail = `${rel}: empty`;
    else {
      const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? '';
      const versionTokenPattern = new RegExp(`(?:^|[^0-9A-Za-z._-])v${escapeRegex(version)}(?![0-9A-Za-z._-])`);
      const linkedFromReadme = extractMarkdownLinkTargets(readme).some((raw) => {
        let target = raw.trim();
        if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
        if (!target || target.startsWith('#') || target.startsWith('/') || target.startsWith('//')) return false;
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) return false;
        const withoutFragment = target.split('#')[0]!.split('?')[0]!;
        if (!withoutFragment) return false;
        let decoded = withoutFragment;
        try {
          decoded = decodeURIComponent(withoutFragment);
        } catch {
          // keep raw target for comparison
        }
        return path.relative(root, path.resolve(root, decoded)).split(path.sep).join('/') === rel;
      });
      if (!/^#\s+/.test(firstLine.trim()) || !versionTokenPattern.test(firstLine)) {
        verificationDetail = `${rel}: first heading must be a '#' heading mentioning v${version}`;
      } else if (!linkedFromReadme) {
        verificationDetail = `${rel}: not linked from README.md`;
      } else {
        verificationOk = true;
        verificationDetail = `verification record: ${rel} (linked from README)`;
      }
    }
  }
  add('docs.verification', verificationOk, verificationDetail);

  // Workflow hygiene: every external action `uses:` must be pinned to a full
  // 40-hex commit SHA with a version comment, and pull_request_target is forbidden.
  const workflowDir = path.join(root, '.github', 'workflows');
  const workflowFiles = listFilesRecursive(workflowDir, (file) => /\.ya?ml$/.test(file), root).sort();
  const pinIssues: string[] = [];
  const triggerIssues: string[] = [];
  const yamlIssues: string[] = [];
  const permissionIssues: string[] = [];
  let actionUses = 0;
  for (const rel of workflowFiles) {
    const text = readText(path.join(root, rel)) ?? '';
    const audit = auditWorkflowText(rel, text);
    pinIssues.push(...audit.pinIssues);
    triggerIssues.push(...audit.triggerIssues);
    yamlIssues.push(...audit.yamlIssues);
    permissionIssues.push(...auditWorkflowPermissions(rel, text));
    actionUses += audit.actionUses;
  }
  const pinProblems = [...pinIssues, ...yamlIssues];
  add(
    'ci.action_pins',
    workflowFiles.length > 0 && actionUses > 0 && pinProblems.length === 0,
    workflowFiles.length === 0
      ? 'no workflow files found under .github/workflows'
      : pinProblems.length > 0
        ? pinProblems.slice(0, 6).join('; ')
        : `${actionUses} action uses pinned to SHAs in ${workflowFiles.length} workflow(s)`,
  );
  add(
    'ci.workflow_triggers',
    workflowFiles.length > 0 && triggerIssues.length === 0 && yamlIssues.length === 0,
    workflowFiles.length === 0
      ? 'no workflow files found'
      : triggerIssues.length > 0
        ? `pull_request_target forbidden at ${triggerIssues.join(', ')}`
        : yamlIssues.length > 0
          ? yamlIssues.slice(0, 6).join('; ')
          : 'no pull_request_target triggers',
  );
  add(
    'ci.workflow_permissions',
    workflowFiles.length > 0 && permissionIssues.length === 0,
    workflowFiles.length === 0
      ? 'no workflow files found under .github/workflows'
      : permissionIssues.length > 0
        ? permissionIssues.slice(0, 6).join('; ')
        : `least-privilege permissions in ${workflowFiles.length} workflow(s)`,
  );

  const dependabotFile = ['.github/dependabot.yml', '.github/dependabot.yaml'].find((rel) => fs.existsSync(path.join(root, rel)));
  const dependabotIssues = dependabotFile
    ? auditDependabotConfig(dependabotFile, readText(path.join(root, dependabotFile)) ?? '')
    : ['missing .github/dependabot.yml'];
  add(
    'ci.dependabot',
    dependabotIssues.length === 0,
    dependabotIssues.length > 0
      ? dependabotIssues.slice(0, 6).join('; ')
      : `${dependabotFile}: version 2, npm + github-actions entries target dev`,
  );

  // Documented gate counts in docs/ci.md must match actual static + full gate totals.
  const staticTotal = checks.length + 1;
  const fullGateTotal = staticTotal + 3 + 4 + 4;
  const ciDoc = readText(path.join(root, 'docs', 'ci.md')) ?? '';
  const staticCountMatch = /Static checks now total \*\*(\d+)\*\*/.exec(ciDoc);
  const fullGateMatch = /full gate is \*\*(\d+)\*\* checks\./.exec(ciDoc);
  let gateCountsOk = false;
  let gateCountsDetail = '';
  if (!staticCountMatch || !fullGateMatch) {
    gateCountsDetail = `docs/ci.md missing documented count sentence (expected Static checks now total **${staticTotal}** and full gate is **${fullGateTotal}** checks.)`;
  } else if (Number(staticCountMatch[1]) !== staticTotal || Number(fullGateMatch[1]) !== fullGateTotal) {
    gateCountsDetail = `docs/ci.md documents ${staticCountMatch[1]} static / ${fullGateMatch[1]} full; actual ${staticTotal} static / ${fullGateTotal} full`;
  } else {
    gateCountsOk = true;
    gateCountsDetail = `documented gate counts match: ${staticTotal} static / ${fullGateTotal} full`;
  }
  add('docs.gate_counts', gateCountsOk, gateCountsDetail);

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

function runCommand(
  name: string,
  command: string,
  args: string[],
  cwd: string,
  print: (line: string) => void,
  jsonOutput = false,
): ReleaseCheck {
  print(`\n--- ${name}: ${command} ${args.join(' ')} ---`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: jsonOutput ? ['ignore', 2, 2] : 'inherit',
  });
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

  const jsonOutput = options.jsonOutput === true;
  if (!options.skipCommands) {
    checks.push(runCommand('typecheck', 'npm', ['run', 'typecheck'], root, print, jsonOutput));
    checks.push(runCommand('test', 'npm', ['test'], root, print, jsonOutput));
    checks.push(runCommand('build', 'npm', ['run', 'build'], root, print, jsonOutput));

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
  --json             Emit a deterministic machine-readable JSON report on stdout
                     (gate-command progress/logs go to stderr)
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
  let json = false;
  let appimage: string | undefined;
  let root: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') {
      out(VERIFY_USAGE);
      return 0;
    }
    if (arg === '--skip-commands') skipCommands = true;
    else if (arg === '--json') json = true;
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
    ...(json ? { jsonOutput: true } : {}),
    print: json ? (line) => err(`${line}\n`) : (line) => out(`${line}\n`),
  });
  const failed = checks.filter((check) => !check.ok).length;
  const passed = checks.length - failed;
  if (json) {
    const rootDir = path.resolve(root ?? process.cwd());
    const pkg = readJson(path.join(rootDir, 'package.json'));
    const report: VerifyReleaseJsonReport = {
      schemaVersion: 1,
      ok: failed === 0,
      version: typeof pkg?.version === 'string' ? pkg.version : null,
      summary: { total: checks.length, passed, failed },
      checks,
    };
    out(`${JSON.stringify(report, null, 2)}\n`);
    return failed === 0 ? 0 : 1;
  }
  out('\nRelease verification results:\n');
  for (const check of checks) out(`[${check.ok ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}\n`);
  out(`\nsummary: ${passed} pass, ${failed} fail\n`);
  return failed === 0 ? 0 : 1;
}
