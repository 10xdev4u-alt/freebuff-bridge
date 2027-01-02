import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  collectMarkdownFiles,
  escapeRegex,
  extractMarkdownLinkTargets,
  findMissingRelativeLinks,
  runReleaseVerifyCli,
  runStaticReleaseChecks,
  validatePackJson,
  type ReleaseCheck,
} from '../src/release-check.js';
import { validateAgainstSchema, type JsonSchemaShape } from './schema-validator.js';

function writeFile(root: string, rel: string, content: string): void {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${content}\n`);
}

const FIXTURE_SCHEMAS = ['verify-release.schema.json', 'doctor.schema.json', 'appimage-inspect.schema.json', 'appimage-diff.schema.json'];

function fixtureSchema(file: string): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `https://github.com/10xdev4u-alt/freebuff-bridge/docs/${file}`,
    title: `Fixture ${file}`,
    description: 'Fixture schema contract.',
    type: 'object',
    additionalProperties: false,
    required: ['schemaVersion', 'ok'],
    properties: { schemaVersion: { type: 'number', const: 1 }, ok: { type: 'boolean' } },
  };
}

function writeFixtureSchema(root: string, file: string, schema: unknown): void {
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', file), typeof schema === 'string' ? schema : JSON.stringify(schema, null, 2));
}

function makeFixture(version = '1.2.3'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-release-check-'));
  writeFile(root, 'package.json', JSON.stringify({ name: 'freebuff-bridge', version }, null, 2));
  writeFile(
    root,
    'package-lock.json',
    JSON.stringify({ name: 'freebuff-bridge', version, lockfileVersion: 3, packages: { '': { name: 'freebuff-bridge', version } } }, null, 2),
  );
  writeFile(root, 'src/version.ts', `export const VERSION = '${version}';`);
  writeFile(root, 'src/app.ts', 'export const value = 1;');
  writeFile(root, 'CHANGELOG.md', `# Changelog\n\n## [Unreleased]\n\n## [${version}] — 2026-01-02\n\n- test entry`);
  writeFile(root, `docs/release-notes-v${version}.md`, `# Freebuff Bridge v${version} — test\n\nReleased 2026-01-02.`);
  writeFile(root, `docs/verification/v${version}-test.md`, `# v${version} — verification record\n\nTest verification record.`);
  writeFile(root, 'docs/release-notes-v1.2.2.md', '# Freebuff Bridge v1.2.2 — previous\n');
  writeFile(
    root,
    'README.md',
    `# Freebuff Bridge\n\n> **Status: \`v${version}\` released (2026-01-02).**\n\n- **\`main\`** — production only. Currently \`v${version}\`.\n\nSee [docs](docs/cli.md), [release notes](docs/release-notes-v${version}.md) and [verification](docs/verification/v${version}-test.md).`,
  );
  writeFile(
    root,
    'docs/cli.md',
    `# CLI\n\n\`\`\`text\nfreebuff-bridge ${version} doctor\n\`\`\`\n\n\`\`\`json\n{ "bridge": { "name": "freebuff-bridge", "version": "${version}" } }\n\`\`\`\n\nv${version} is not published to npm.\n\nSee [README](../README.md).`,
  );
  for (const schemaFile of FIXTURE_SCHEMAS) writeFixtureSchema(root, schemaFile, fixtureSchema(schemaFile));
  writeFile(
    root,
    'docs/ci.md',
    '# CI\n\nStatic checks now total **25**; with default gate commands, pack checks and AppImage checks the\nfull gate is **36** checks.',
  );
  writeFile(root, 'test/cli.test.ts', `// bridge ${version}\nassert.equal(version.stdout, '${version}\\n');\nassert.equal(report.bridge.version, '${version}');`);
  writeFile(root, 'test/mcp-server.test.ts', `assert.match(textOf(result), /freebuff-bridge ${escapeRegex(version)}/);`);
  writeFile(root, 'AGENTS.md', '# Agents\n\nSee [README](README.md).');
  writeFile(
    root,
    '.github/workflows/ci.yml',
    'name: CI\non:\n  push:\n    branches: [main, dev]\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v7.0.1\n      - uses: ./.github/actions/local-helper',
  );
  writeFile(
    root,
    '.github/dependabot.yml',
    'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    target-branch: dev\n    schedule:\n      interval: weekly\n  - package-ecosystem: github-actions\n    directory: /\n    target-branch: dev\n    schedule:\n      interval: weekly',
  );
  return root;
}

function check(checks: ReleaseCheck[], name: string): ReleaseCheck {
  const match = checks.find((item) => item.name === name);
  assert.ok(match, `expected check ${name} in ${checks.map((item) => item.name).join(', ')}`);
  return match;
}

function captureCli(argv: string[]): { code: number; stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  const code = runReleaseVerifyCli(argv, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { code, stdout, stderr };
}

test('static release checks pass on a consistent fixture', () => {
  const root = makeFixture();
  const checks = runStaticReleaseChecks(root);
  assert.deepEqual(
    checks.filter((item) => !item.ok),
    [],
    'all static checks should pass',
  );
  assert.equal(check(checks, 'version.package').detail, '1.2.3');
  assert.equal(check(checks, 'docs.verification').ok, true);
  assert.equal(check(checks, 'docs.gate_counts').ok, true);
  assert.equal(check(checks, 'docs.gate_counts').detail, 'documented gate counts match: 25 static / 36 full');
  assert.equal(check(checks, 'docs.verification').detail, 'verification record: docs/verification/v1.2.3-test.md (linked from README)');
  assert.equal(check(checks, 'docs.schemas').ok, true);
  assert.equal(
    check(checks, 'docs.schemas').detail,
    '4 schema contract(s) valid: verify-release.schema.json, doctor.schema.json, appimage-inspect.schema.json, appimage-diff.schema.json',
  );
  assert.equal(check(checks, 'version.package_lock_root').ok, true);
  assert.equal(check(checks, 'version.package_lock_package').ok, true);
  assert.equal(check(checks, 'version.source').ok, true);
  assert.equal(check(checks, 'changelog.section').ok, true);
  assert.equal(check(checks, 'release_notes.file').ok, true);
  assert.equal(check(checks, 'readme.status').ok, true);
  assert.equal(check(checks, 'readme.main').ok, true);
  assert.equal(check(checks, 'cli_doc.doctor').ok, true);
  assert.equal(check(checks, 'tests.cli_version').ok, true);
  assert.equal(check(checks, 'tests.cli_doctor_version').ok, true);
  assert.equal(check(checks, 'tests.mcp_version').ok, true);
  assert.equal(check(checks, 'version.no_stale').ok, true);
  assert.match(check(checks, 'docs.links').detail, /markdown files checked/);
  assert.match(check(checks, 'ci.action_pins').detail, /1 action uses pinned to SHAs in 1 workflow/);
  assert.equal(check(checks, 'ci.workflow_triggers').ok, true);
  assert.equal(check(checks, 'ci.workflow_permissions').ok, true);
  assert.equal(check(checks, 'ci.workflow_permissions').detail, 'least-privilege permissions in 1 workflow(s)');
  assert.equal(check(checks, 'ci.dependabot').ok, true);
  assert.match(check(checks, 'ci.dependabot').detail, /version 2, npm \+ github-actions entries target dev/);
});

test('static release checks catch version, changelog, release-note, stale and link drift', () => {
  // package-lock root mismatch
  const lockRoot = makeFixture();
  const lockPath = path.join(lockRoot, 'package-lock.json');
  fs.writeFileSync(lockPath, fs.readFileSync(lockPath, 'utf8').replace('"version": "1.2.3"', '"version": "9.9.9"'));
  assert.equal(check(runStaticReleaseChecks(lockRoot), 'version.package_lock_root').ok, false);

  // src/version.ts drift
  const sourceRoot = makeFixture();
  writeFile(sourceRoot, 'src/version.ts', "export const VERSION = '1.2.4';");
  const sourceResult = check(runStaticReleaseChecks(sourceRoot), 'version.source');
  assert.equal(sourceResult.ok, false);
  assert.match(sourceResult.detail, /1\.2\.4.*expected 1\.2\.3/);

  // tests not updated for the new version
  const testsRoot = makeFixture();
  writeFile(testsRoot, 'test/cli.test.ts', "assert.equal(version.stdout, '0.0.1\\n');");
  writeFile(testsRoot, 'test/mcp-server.test.ts', 'assert.match(textOf(result), /freebuff-bridge 0\\.0\\.1/);');
  const testsChecks = runStaticReleaseChecks(testsRoot);
  assert.equal(check(testsChecks, 'tests.cli_version').ok, false);
  assert.equal(check(testsChecks, 'tests.cli_doctor_version').ok, false);
  assert.equal(check(testsChecks, 'tests.mcp_version').ok, false);

  // only the --version assertion drifted while the doctor assertion still matches
  const typoRoot = makeFixture();
  const typoPath = path.join(typoRoot, 'test', 'cli.test.ts');
  fs.writeFileSync(typoPath, fs.readFileSync(typoPath, 'utf8').replace("'1.2.3\\n'", "'1.2.4\\n'"));
  const typoChecks = runStaticReleaseChecks(typoRoot);
  assert.equal(check(typoChecks, 'tests.cli_version').ok, false);
  assert.equal(check(typoChecks, 'tests.cli_doctor_version').ok, true);
  assert.equal(check(typoChecks, 'tests.mcp_version').ok, true);

  // missing release notes
  const notesRoot = makeFixture();
  fs.rmSync(path.join(notesRoot, 'docs', 'release-notes-v1.2.3.md'));
  const notesResult = check(runStaticReleaseChecks(notesRoot), 'release_notes.file');
  assert.equal(notesResult.ok, false);
  assert.match(notesResult.detail, /docs\/release-notes-v1\.2\.3\.md/);

  // changelog heading mismatch
  const changelogRoot = makeFixture();
  writeFile(changelogRoot, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-02\n');
  const changelogResult = check(runStaticReleaseChecks(changelogRoot), 'changelog.section');
  assert.equal(changelogResult.ok, false);

  // broken relative link
  const linkRoot = makeFixture();
  fs.appendFileSync(path.join(linkRoot, 'README.md'), '\n[broken](docs/missing.md)\n');
  const linkResult = check(runStaticReleaseChecks(linkRoot), 'docs.links');
  assert.equal(linkResult.ok, false);
  assert.match(linkResult.detail, /README\.md -> docs\/missing\.md/);

  // stale prior version in source/test
  const staleRoot = makeFixture();
  fs.appendFileSync(path.join(staleRoot, 'src', 'app.ts'), '\nexport const old = "1.2.2";\n');
  const staleResult = check(runStaticReleaseChecks(staleRoot), 'version.no_stale');
  assert.equal(staleResult.ok, false);
  assert.match(staleResult.detail, /src\/app\.ts contains prior version 1\.2\.2/);

  // workflow action pins and triggers
  const pinnedSha = '11d5960a326750d5838078e36cf38b85af677262';
  const workflow = (usesLine: string, trigger = 'on: [push]'): string =>
    `name: CI\n${trigger}\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - ${usesLine}`;

  const tagRoot = makeFixture();
  writeFile(tagRoot, '.github/workflows/ci.yml', workflow('uses: actions/checkout@v4 # v4.4.0'));
  const tagResult = check(runStaticReleaseChecks(tagRoot), 'ci.action_pins');
  assert.equal(tagResult.ok, false);
  assert.match(tagResult.detail, /must be pinned to a 40-hex commit SHA/);

  const shortRoot = makeFixture();
  writeFile(shortRoot, '.github/workflows/ci.yml', workflow(`uses: actions/checkout@${pinnedSha.slice(0, 12)} # v7.0.1`));
  assert.equal(check(runStaticReleaseChecks(shortRoot), 'ci.action_pins').ok, false);

  const noCommentRoot = makeFixture();
  writeFile(noCommentRoot, '.github/workflows/ci.yml', workflow(`uses: actions/checkout@${pinnedSha}`));
  const noComment = check(runStaticReleaseChecks(noCommentRoot), 'ci.action_pins');
  assert.equal(noComment.ok, false);
  assert.match(noComment.detail, /missing version comment/);

  const goodRoot = makeFixture();
  writeFile(goodRoot, '.github/workflows/ci.yml', workflow(`uses: "actions/checkout@${pinnedSha}" # v7.0.1`));
  assert.equal(check(runStaticReleaseChecks(goodRoot), 'ci.action_pins').ok, true);

  const triggerRoot = makeFixture();
  writeFile(triggerRoot, '.github/workflows/ci.yml', workflow(`uses: actions/checkout@${pinnedSha} # v7.0.1`, 'on:\n  pull_request_target:'));
  const triggerResult = check(runStaticReleaseChecks(triggerRoot), 'ci.workflow_triggers');
  assert.equal(triggerResult.ok, false);
  assert.match(triggerResult.detail, /pull_request_target forbidden/);
});

test('workflow policy audit covers version comments, block scalars, docker digests, flow mappings and trigger forms', () => {
  const pinnedSha = '11d5960a326750d5838078e36cf38b85af677242';
  const digest = `sha256:${'a'.repeat(64)}`;
  const workflow = (stepsBlock: string, trigger = 'on: [push]'): string =>
    `name: CI\n${trigger}\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${stepsBlock}`;
  const audit = (stepsBlock: string, trigger?: string): { pins: ReleaseCheck; triggers: ReleaseCheck } => {
    const root = makeFixture();
    writeFile(root, '.github/workflows/ci.yml', workflow(stepsBlock, trigger));
    const checks = runStaticReleaseChecks(root);
    return { pins: check(checks, 'ci.action_pins'), triggers: check(checks, 'ci.workflow_triggers') };
  };
  const auditWorkflow = (text: string): { pins: ReleaseCheck; triggers: ReleaseCheck; checks: ReleaseCheck[] } => {
    const root = makeFixture();
    writeFile(root, '.github/workflows/ci.yml', text);
    const checks = runStaticReleaseChecks(root);
    return { pins: check(checks, 'ci.action_pins'), triggers: check(checks, 'ci.workflow_triggers'), checks };
  };
  const validStep = `      - uses: actions/checkout@${pinnedSha} # v7.0.1`;

  // Version comments need all three numeric components and a token boundary.
  for (const comment of ['# v7', '# v7.0', '# v7.0.1.2', '# v7.0.1x']) {
    const { pins } = audit(`      - uses: actions/checkout@${pinnedSha} ${comment}`);
    assert.equal(pins.ok, false, `${comment} must fail`);
    assert.match(pins.detail, /missing version comment \(# vX\.Y\.Z\)/);
  }
  assert.equal(audit(`      - uses: actions/checkout@${pinnedSha} # v7.0.1 pinned`).pins.ok, true);

  // Block scalar script content is ignored for both pins and triggers.
  const withBlockScalar = audit(
    `${validStep}\n      - name: Script\n        run: |\n          uses: actions/checkout@v4 # v4.4.0\n          pull_request_target:\n          - { uses: actions/checkout@v4 }`,
    'on: [push, pull_request]',
  );
  assert.equal(withBlockScalar.pins.ok, true, withBlockScalar.pins.detail);
  assert.match(withBlockScalar.pins.detail, /1 action uses pinned to SHAs in 1 workflow/);
  assert.equal(withBlockScalar.triggers.ok, true, withBlockScalar.triggers.detail);

  // Quoted keys and flow mappings are inspected.
  const quotedKey = audit(`      - "uses": actions/checkout@${pinnedSha} # v7.0.1`);
  assert.equal(quotedKey.pins.ok, true, quotedKey.pins.detail);
  const flowPinned = audit(`      - { name: Checkout, "uses": "actions/checkout@${pinnedSha}" } # v7.0.1`);
  assert.equal(flowPinned.pins.ok, true, flowPinned.pins.detail);
  const flowUnpinned = audit('      - { name: Checkout, uses: actions/checkout@v4 } # v4.4.0');
  assert.equal(flowUnpinned.pins.ok, false);
  assert.match(flowUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const flowNoComment = audit(`      - { name: Checkout, uses: actions/checkout@${pinnedSha} }`);
  assert.equal(flowNoComment.pins.ok, false);
  assert.match(flowNoComment.pins.detail, /missing version comment/);
  const multiLineFlowPinned = audit(`      - {\n          name: Checkout,\n          "uses": "actions/checkout@${pinnedSha}" # v7.0.1\n        }`);
  assert.equal(multiLineFlowPinned.pins.ok, true, multiLineFlowPinned.pins.detail);
  const multiLineFlowUnpinned = audit('      - {\n          name: Checkout,\n          uses: actions/checkout@v4 # v4.4.0\n        }');
  assert.equal(multiLineFlowUnpinned.pins.ok, false);
  assert.match(multiLineFlowUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);

  // `uses` keys in env/with mappings are data, not action references.
  for (const [label, stepBlock] of [
    ['env flow', '      - name: Env\n        env: { uses: example }'],
    ['with flow', '      - name: With\n        with: { uses: example }'],
    ['env block', '      - name: Env\n        env:\n          uses: example'],
    ['with block', '      - name: With\n        with:\n          uses: example'],
  ] as const) {
    const result = audit(`${validStep}\n${stepBlock}`);
    assert.equal(result.pins.ok, true, `${label}: ${result.pins.detail}`);
    assert.match(result.pins.detail, /1 action uses pinned to SHAs/);
  }

  // Continued scalar values resolve; genuinely empty uses values still fail.
  const continuedValue = audit(`      - uses:\n          actions/setup-node@${pinnedSha} # v7.2.0`);
  assert.equal(continuedValue.pins.ok, true, continuedValue.pins.detail);
  const continuedValueKeyComment = audit(`      - uses: # v7.2.0\n          actions/setup-node@${pinnedSha}`);
  assert.equal(continuedValueKeyComment.pins.ok, true, continuedValueKeyComment.pins.detail);
  const emptyUses = audit('      - uses:');
  assert.equal(emptyUses.pins.ok, false);
  assert.match(emptyUses.pins.detail, /uses .*\(empty\)/);

  // Block scalars end at their content boundary; sibling keys after them are still audited.
  const blockSibling = audit(`${validStep}\n      - name: |\n          Setup Node\n        uses: actions/setup-node@v4 # v4.0.0`);
  assert.equal(blockSibling.pins.ok, false, blockSibling.pins.detail);
  assert.match(blockSibling.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const runScalarSibling = audit(`${validStep}\n      - name: Script\n        run: |\n          echo hi\n        uses: actions/setup-node@v4 # v4.0.0`);
  assert.equal(runScalarSibling.pins.ok, false, runScalarSibling.pins.detail);
  assert.match(runScalarSibling.pins.detail, /must be pinned to a 40-hex commit SHA/);

  // A brace inside a plain scalar must not start flow buffering and hide later block uses.
  const braceInPlainScalar = audit(`${validStep}\n      - name: Build {\n        uses: actions/setup-node@v4 # v4.0.0`);
  assert.equal(braceInPlainScalar.pins.ok, false, braceInPlainScalar.pins.detail);
  assert.match(braceInPlainScalar.pins.detail, /must be pinned to a 40-hex commit SHA/);

  // Multiline flow jobs/steps mappings keep each action's version comment attached to that action.
  const flowJobs = (checkoutComment?: string, setupComment?: string): string =>
    `name: CI\non: [push]\njobs: {\n  test: {\n    runs-on: ubuntu-latest,\n    steps: [\n      { uses: actions/checkout@${pinnedSha} },${checkoutComment ? ` # ${checkoutComment}` : ''}\n      { uses: actions/setup-node@${pinnedSha} }${setupComment ? ` # ${setupComment}` : ''}\n    ]\n  }\n}`;
  const flowOneComment = auditWorkflow(flowJobs('v7.0.1'));
  assert.equal(flowOneComment.pins.ok, false, flowOneComment.pins.detail);
  assert.match(flowOneComment.pins.detail, /actions\/setup-node missing version comment/);
  const flowBothComments = auditWorkflow(flowJobs('v7.0.1', 'v7.2.0'));
  assert.equal(flowBothComments.pins.ok, true, flowBothComments.pins.detail);
  assert.match(flowBothComments.pins.detail, /2 action uses pinned to SHAs/);

  // Apostrophes inside plain scalars do not open quoted strings and hide later flow fields.
  const apostropheUnpinned = audit("      - { name: Don't, uses: actions/setup-node@v4 } # v4.0.0");
  assert.equal(apostropheUnpinned.pins.ok, false, apostropheUnpinned.pins.detail);
  assert.match(apostropheUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const apostrophePinned = audit(`      - { name: Don't, "uses": "actions/setup-node@${pinnedSha}" } # v7.2.0`);
  assert.equal(apostrophePinned.pins.ok, true, apostrophePinned.pins.detail);

  // Same-indent block sequences under `steps:` remain in the steps state.
  const sameIndentPinned = auditWorkflow(
    `name: CI\non: [push]\njobs:\n  test:\n    steps:\n    - uses: actions/checkout@${pinnedSha} # v7.0.1\n    - uses: actions/setup-node@${pinnedSha} # v7.2.0\n    runs-on: ubuntu-latest`,
  );
  assert.equal(sameIndentPinned.pins.ok, true, sameIndentPinned.pins.detail);
  assert.match(sameIndentPinned.pins.detail, /2 action uses pinned to SHAs/);
  const sameIndentUnpinned = auditWorkflow(
    `name: CI\non: [push]\njobs:\n  test:\n    steps:\n    - uses: actions/checkout@${pinnedSha} # v7.0.1\n    - uses: actions/setup-node@v4 # v4.0.0\n    runs-on: ubuntu-latest`,
  );
  assert.equal(sameIndentUnpinned.pins.ok, false, sameIndentUnpinned.pins.detail);
  assert.match(sameIndentUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const secondJobAfterSibling = auditWorkflow(
    `name: CI\non: [push]\njobs:\n  first:\n    runs-on: ubuntu-latest\n    steps:\n    - uses: actions/checkout@${pinnedSha} # v7.0.1\n    timeout-minutes: 5\n  second:\n    runs-on: ubuntu-latest\n    steps:\n    - uses: actions/setup-node@v4 # v4.0.0`,
  );
  assert.equal(secondJobAfterSibling.pins.ok, false, secondJobAfterSibling.pins.detail);
  assert.match(secondJobAfterSibling.pins.detail, /must be pinned to a 40-hex commit SHA/);

  // Flow collections starting on the line below `steps:`, `jobs:` or a job key are resolved.
  const nextLineStepsUnpinned = auditWorkflow(
    'name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      [{ uses: actions/setup-node@v4 }] # v4.0.0',
  );
  assert.equal(nextLineStepsUnpinned.pins.ok, false, nextLineStepsUnpinned.pins.detail);
  assert.match(nextLineStepsUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const nextLineStepsPinned = auditWorkflow(
    `name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      [{ uses: actions/setup-node@${pinnedSha} }] # v7.2.0`,
  );
  assert.equal(nextLineStepsPinned.pins.ok, true, nextLineStepsPinned.pins.detail);
  const nextLineJobsUnpinned = auditWorkflow(
    'name: CI\non: [push]\njobs:\n  { test: { steps: [{ uses: actions/setup-node@v4 }] } } # v4.0.0',
  );
  assert.equal(nextLineJobsUnpinned.pins.ok, false, nextLineJobsUnpinned.pins.detail);
  assert.match(nextLineJobsUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const nextLineJobsPinned = auditWorkflow(
    `name: CI\non: [push]\njobs:\n  { test: { steps: [{ uses: actions/setup-node@${pinnedSha} }] } } # v7.2.0`,
  );
  assert.equal(nextLineJobsPinned.pins.ok, true, nextLineJobsPinned.pins.detail);
  const nextLineJobValueUnpinned = auditWorkflow(
    'name: CI\non: [push]\njobs:\n  test:\n    { steps: [{ uses: actions/setup-node@v4 }] } # v4.0.0',
  );
  assert.equal(nextLineJobValueUnpinned.pins.ok, false, nextLineJobValueUnpinned.pins.detail);
  assert.match(nextLineJobValueUnpinned.pins.detail, /must be pinned to a 40-hex commit SHA/);
  const nextLineJobValuePinned = auditWorkflow(
    `name: CI\non: [push]\njobs:\n  test:\n    { steps: [{ uses: actions/setup-node@${pinnedSha} }] } # v7.2.0`,
  );
  assert.equal(nextLineJobValuePinned.pins.ok, true, nextLineJobValuePinned.pins.detail);

  // Docker actions require a valid sha256 digest and count as pinned uses.
  const dockerOk = audit(`      - uses: docker://ghcr.io/example/tool:1.2.3@${digest}`);
  assert.equal(dockerOk.pins.ok, true, dockerOk.pins.detail);
  assert.match(dockerOk.pins.detail, /1 action uses pinned to SHAs/);
  for (const badDocker of [
    'docker://ghcr.io/example/tool:1.2.3',
    `docker://ghcr.io/example/tool@sha256:${'A'.repeat(64)}`,
    `docker://ghcr.io/example/tool@sha256:${'a'.repeat(63)}`,
  ]) {
    const result = audit(`      - uses: ${badDocker}`);
    assert.equal(result.pins.ok, false, `${badDocker} must fail`);
    assert.match(result.pins.detail, /docker action must be pinned by digest/);
  }

  // Forbidden triggers: scalar, sequence (flow/block), mapping (flow/block), quoted keys.
  const failingTriggers = [
    'on: pull_request_target',
    'on: "pull_request_target"',
    'on: [push, pull_request_target]',
    'on: [push, "pull_request_target"]',
    'on: [push,\n  pull_request_target]',
    'on:\n  - push\n  - pull_request_target',
    'on:\n- push\n- pull_request_target',
    'on:\n  pull_request_target',
    'on:\n  "pull_request_target"',
    'on:\n  [push, pull_request_target]',
    'on:\n  [push,\n    pull_request_target]',
    'on:\n  pull_request_target:',
    'on:\n  "pull_request_target":\n    branches: [main]',
    'on: { push: {}, pull_request_target: {} }',
    'on: { push: {}, "pull_request_target": { branches: [main] } }',
  ];
  for (const trigger of failingTriggers) {
    const result = audit(validStep, trigger);
    assert.equal(result.triggers.ok, false, `trigger must fail: ${JSON.stringify(trigger)}`);
    assert.match(result.triggers.detail, /pull_request_target forbidden/);
  }
  const passingTriggers = [
    'on: push',
    'on: [push, pull_request]',
    'on: { push: { branches: [main] }, pull_request: {} }',
    'on:\n  push:\n    branches: [main]\n  pull_request:',
    'on:\n  - push\n  - pull_request',
    'on:\n- push\n- pull_request',
    'on:\n  push',
    'on:\n  [push, pull_request]',
    'on:\n  [push,\n    pull_request]',
    '"on": [push, workflow_dispatch]',
  ];
  for (const trigger of passingTriggers) {
    const result = audit(validStep, trigger);
    assert.equal(result.triggers.ok, true, `trigger should pass: ${JSON.stringify(trigger)} (${result.triggers.detail})`);
  }
  // A trigger-looking comment outside the on value is ignored.
  assert.equal(audit(`${validStep}\n      # pull_request_target:`).triggers.ok, true);
});

test('workflow permissions audit enforces least privilege and ignores decoys', () => {
  const pinnedSha = '11d5960a326750d5838078e36cf38b85af677262';
  const workflow = (top: string, extra = ''): string =>
    `name: CI\non: [push]\n${top}\njobs:\n  test:\n    runs-on: ubuntu-latest\n${extra}    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`;
  const audit = (top: string, extra = ''): ReleaseCheck => {
    const root = makeFixture();
    writeFile(root, '.github/workflows/ci.yml', workflow(top, extra));
    return check(runStaticReleaseChecks(root), 'ci.workflow_permissions');
  };

  for (const [label, top] of [
    ['read scopes', 'permissions:\n  contents: read\n  issues: none'],
    ['read-all', 'permissions: read-all'],
    ['empty flow mapping', 'permissions: {}'],
    ['spaced empty flow mapping', 'permissions: { }'],
    ['quoted keys', '"permissions":\n  "contents": "read"'],
    ['comments', 'permissions: # least privilege\n  contents: read # only read'],
    ['flow read mapping', 'permissions: { contents: read, issues: none }'],
    ['quoted read-all', 'permissions: "read-all"'],
    ['single-quoted read-all', "permissions: 'read-all'"],
    ['multiline flow read mapping', 'permissions: {\n  contents: read,\n  issues: none\n}'],
    ['next-line flow mapping', 'permissions:\n  { contents: read }'],
    ['top-level env permissions ignored', 'permissions: {}\nenv:\n  permissions: arbitrary-value'],
  ] as const) {
    const result = audit(top);
    assert.equal(result.ok, true, `${label}: ${result.detail}`);
  }

  // Job-level narrow writes are allowed (e.g. CodeQL security-events: write).
  const jobWrite = audit('permissions:\n  contents: read', '    permissions:\n      security-events: write\n');
  assert.equal(jobWrite.ok, true, jobWrite.detail);
  const jobFlowWrite = audit('permissions:\n  contents: read', '    permissions: { security-events: write }\n');
  assert.equal(jobFlowWrite.ok, true, jobFlowWrite.detail);
  const mixedJobs = makeFixture();
  writeFile(
    mixedJobs,
    '.github/workflows/codeql.yml',
    `name: CodeQL\non: push\npermissions:\n  contents: read\njobs:\n  analyze:\n    runs-on: ubuntu-latest\n    permissions:\n      actions: read\n      contents: read\n      security-events: write\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const mixedResult = check(runStaticReleaseChecks(mixedJobs), 'ci.workflow_permissions');
  assert.equal(mixedResult.ok, true, mixedResult.detail);
  assert.equal(mixedResult.detail, 'least-privilege permissions in 2 workflow(s)');

  // permissions keys inside env/with mappings are data, not declarations.
  const jobEnvPermissions = audit('permissions: read-all', '    env:\n      permissions: write-all\n');
  assert.equal(jobEnvPermissions.ok, true, jobEnvPermissions.detail);
  const withRoot = makeFixture();
  writeFile(
    withRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: {}\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n        with:\n          permissions: arbitrary-value`,
  );
  const withResult = check(runStaticReleaseChecks(withRoot), 'ci.workflow_permissions');
  assert.equal(withResult.ok, true, withResult.detail);

  // Flow-style job mappings are traversed for job-level permissions.
  const flowJob = (jobBody: string, top = 'permissions:\n  contents: read'): ReleaseCheck => {
    const root = makeFixture();
    writeFile(root, '.github/workflows/ci.yml', `name: CI\non: [push]\n${top}\njobs:\n  test: ${jobBody}`);
    return check(runStaticReleaseChecks(root), 'ci.workflow_permissions');
  };
  const flowJobWrite = flowJob('{runs-on: ubuntu-latest, permissions: write-all, steps: [{run: echo ok}]}');
  assert.equal(flowJobWrite.ok, false);
  assert.match(flowJobWrite.detail, /write-all is forbidden/);
  const flowJobNarrow = flowJob(
    '{runs-on: ubuntu-latest, permissions: {contents: read, security-events: write}, steps: [{run: echo ok}]}',
  );
  assert.equal(flowJobNarrow.ok, true, flowJobNarrow.detail);
  const flowJobEnv = flowJob(
    '{runs-on: ubuntu-latest, env: {permissions: arbitrary-value}, permissions: read-all, steps: [{run: echo ok}]}',
    'permissions: {}',
  );
  assert.equal(flowJobEnv.ok, true, flowJobEnv.detail);
  const flowJobsMap = makeFixture();
  writeFile(
    flowJobsMap,
    '.github/workflows/ci.yml',
    'name: CI\non: [push]\npermissions: {}\njobs: { test: { runs-on: ubuntu-latest, permissions: write-all, steps: [{ run: echo ok }] } }',
  );
  const flowJobsResult = check(runStaticReleaseChecks(flowJobsMap), 'ci.workflow_permissions');
  assert.equal(flowJobsResult.ok, false);
  assert.match(flowJobsResult.detail, /write-all is forbidden/);
  const nextLineFlowJob = makeFixture();
  writeFile(
    nextLineFlowJob,
    '.github/workflows/ci.yml',
    'name: CI\non: [push]\npermissions: {}\njobs:\n  test:\n    {runs-on: ubuntu-latest, permissions: write-all, steps: [{run: echo ok}]}',
  );
  const nextLineFlowResult = check(runStaticReleaseChecks(nextLineFlowJob), 'ci.workflow_permissions');
  assert.equal(nextLineFlowResult.ok, false);
  assert.match(nextLineFlowResult.detail, /write-all is forbidden/);

  // Comments and block scalar script bodies cannot smuggle forbidden permissions.
  const scriptRoot = makeFixture();
  writeFile(
    scriptRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions:\n  contents: read\n# permissions: write-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n      - name: Script\n        run: |\n          permissions:\n            contents: write\n          permissions: write-all\n          write-all`,
  );
  const scriptResult = check(runStaticReleaseChecks(scriptRoot), 'ci.workflow_permissions');
  assert.equal(scriptResult.ok, true, scriptResult.detail);

  for (const [label, top, extra, pattern] of [
    ['missing top-level', '', '', /missing top-level permissions/],
    ['top-level write scope', 'permissions:\n  contents: write', '', /top-level permission contents must be read or none \(got write\)/],
    ['top-level flow write', 'permissions: { contents: write }', '', /top-level permission contents must be read or none \(got write\)/],
    ['top-level write-all', 'permissions: write-all', '', /write-all is forbidden/],
    ['job-level write-all', 'permissions:\n  contents: read', '    permissions: write-all\n', /write-all is forbidden/],
    ['duplicate top-level', 'permissions:\n  contents: read\npermissions:\n  issues: read', '', /duplicate top-level permissions block/],
    ['empty top-level block', 'permissions:', '', /top-level permissions block is empty/],
    ['invalid access', 'permissions:\n  contents: admin', '', /invalid scope or access/],
    ['invalid scope', 'permissions:\n  Bad_Scope: read', '', /invalid scope or access/],
    ['malformed flow mapping', 'permissions: { contents: read', '', /malformed permissions flow mapping/],
    ['invalid scalar', 'permissions: read', '', /permissions must be a mapping/],
    ['malformed block entry', 'permissions:\n  contents:', '', /malformed permission entry/],
    ['job-level invalid access', 'permissions:\n  contents: read', '    permissions:\n      actions: admin\n', /invalid scope or access/],
    ['quoted write-all', 'permissions: "write-all"', '', /write-all is forbidden/],
    ['multiline flow write scope', 'permissions: {\n  contents: write\n}', '', /top-level permission contents must be read or none/],
    ['missing flow access', 'permissions: { contents: read, missing-colon }', '', /invalid scope or access/],
    ['unclosed multiline flow mapping', 'permissions: {\n  contents: read', '', /malformed permissions flow mapping/],
    ['job-level quoted write-all', 'permissions:\n  contents: read', '    permissions: "write-all"\n', /write-all is forbidden/],
  ] as const) {
    const result = audit(top, extra);
    assert.equal(result.ok, false, `${label} must fail`);
    assert.match(result.detail, pattern, `${label}: ${result.detail}`);
  }
});

test('dependabot audit requires version 2, npm + github-actions entries and target dev', () => {
  const valid = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    target-branch: dev
    schedule:
      interval: weekly
  - package-ecosystem: github-actions
    directory: /
    target-branch: dev
    schedule:
      interval: weekly
`;
  const audit = (text?: string, rel = '.github/dependabot.yml'): ReleaseCheck => {
    const root = makeFixture();
    if (rel === '.github/dependabot.yaml' || text === undefined) {
      fs.rmSync(path.join(root, '.github/dependabot.yml'));
    }
    if (text !== undefined) writeFile(root, rel, text);
    return check(runStaticReleaseChecks(root), 'ci.dependabot');
  };

  const ok = audit(valid);
  assert.equal(ok.ok, true, ok.detail);
  assert.match(ok.detail, /\.github\/dependabot\.yml: version 2, npm \+ github-actions entries target dev/);

  const commented = audit(`# version: 1
version: "2" # current schema
updates:
  # package-ecosystem: docker
  - package-ecosystem: 'npm' # JS dependencies
    directory: /
    target-branch: "dev" # integration branch
    schedule:
      interval: weekly
    groups:
      npm-minor-patch:
        patterns:
          - "*"
        update-types:
          - minor
          - patch
  - package-ecosystem: github-actions
    directory: /
    target-branch: dev
`);
  assert.equal(commented.ok, true, commented.detail);

  const dashAlone = audit(`version: 2
updates:
  -
    package-ecosystem: npm
    directory: /
    target-branch: dev
  -
    package-ecosystem: github-actions
    directory: /
    target-branch: dev
`);
  assert.equal(dashAlone.ok, true, dashAlone.detail);

  const yamlExt = audit(valid, '.github/dependabot.yaml');
  assert.equal(yamlExt.ok, true, yamlExt.detail);
  assert.match(yamlExt.detail, /\.github\/dependabot\.yaml: version 2/);

  const sameIndent = audit(`version: 2
updates:
- package-ecosystem: npm
  directory: /
  target-branch: dev
- package-ecosystem: github-actions
  directory: /
  target-branch: dev
`);
  assert.equal(sameIndent.ok, true, sameIndent.detail);

  const missing = audit();
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /missing \.github\/dependabot\.yml/);

  const singleEcosystem = (ecosystem: string): string => `version: 2
updates:
  - package-ecosystem: ${ecosystem}
    directory: /
    target-branch: dev
`;
  for (const [label, text, pattern] of [
    ['missing version', 'updates:\n  - package-ecosystem: npm\n    target-branch: dev\n', /missing version: 2/],
    ['wrong version', valid.replace('version: 2', 'version: 1'), /version must be 2 \(got 1\)/],
    ['missing updates', 'version: 2\n', /missing top-level updates sequence/],
    ['inline updates', 'version: 2\nupdates: []\n', /updates must be a block sequence/],
    ['empty updates', 'version: 2\nupdates:\n# none\n', /updates sequence is empty/],
    ['non-sequence updates', 'version: 2\nupdates:\n  package-ecosystem: npm\n', /updates must be a sequence of mappings/],
    ['missing ecosystem field', 'version: 2\nupdates:\n  - directory: /\n    target-branch: dev\n', /updates entry missing package-ecosystem/],
    ['missing npm', singleEcosystem('github-actions'), /missing dependabot ecosystem npm/],
    ['missing github-actions', singleEcosystem('npm'), /missing dependabot ecosystem github-actions/],
    ['invalid ecosystem', singleEcosystem('NPM'), /invalid dependabot ecosystem NPM/],
    ['missing target branch', 'version: 2\nupdates:\n  - package-ecosystem: github-actions\n    directory: /\n  - package-ecosystem: npm\n    directory: /\n', /updates entry github-actions missing target-branch: dev/],
    ['wrong target branch', valid.replaceAll('target-branch: dev', 'target-branch: main'), /target-branch must be dev \(got main\)/],
    ['unexpected updates content', 'version: 2\nupdates:\n  package-ecosystem: npm\n  target-branch: dev\n', /updates must be a sequence of mappings/],
    ['nested updates mapping', 'version: 2\nupdates:\n  nested:\n    - package-ecosystem: npm\n      target-branch: dev\n    - package-ecosystem: github-actions\n      target-branch: dev\n', /updates must be a sequence of mappings/],
  ] as const) {
    const result = audit(text);
    assert.equal(result.ok, false, `${label} must fail`);
    assert.match(result.detail, pattern, `${label}: ${result.detail}`);
  }
});

test('workflow and dependabot audits reject unmodeled YAML constructs while ignoring decoys', () => {
  const pinnedSha = '11d5960a326750d5838078e36cf38b85af677262';
  const validWorkflow = `name: CI\non: [push]\npermissions: read-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`;

  const sepRoot = makeFixture();
  writeFile(sepRoot, '.github/workflows/ci.yml', `---\n${validWorkflow}`);
  const sepChecks = runStaticReleaseChecks(sepRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(sepChecks, name);
    assert.equal(result.ok, false, `${name} must reject a document separator`);
    assert.match(result.detail, /unsupported YAML document separator/, `${name}: ${result.detail}`);
  }

  const anchorRoot = makeFixture();
  writeFile(
    anchorRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\nenv:\n  base: &perms\n    permissions: write-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    <<: *perms\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const anchorChecks = runStaticReleaseChecks(anchorRoot);
  const anchorPerm = check(anchorChecks, 'ci.workflow_permissions');
  assert.equal(anchorPerm.ok, false);
  assert.match(anchorPerm.detail, /unsupported YAML anchor\/alias token \(&perms\)/);
  assert.match(anchorPerm.detail, /unsupported YAML merge key \(<<:\)/);
  assert.match(anchorPerm.detail, /unsupported YAML anchor\/alias token \(\*perms\)/);
  assert.equal(check(anchorChecks, 'ci.action_pins').ok, false);
  assert.equal(check(anchorChecks, 'ci.workflow_triggers').ok, false);

  const flowAnchorRoot = makeFixture();
  writeFile(
    flowAnchorRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    env: { <<: *perms, base: &perms { permissions: write-all } }\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const flowAnchor = check(runStaticReleaseChecks(flowAnchorRoot), 'ci.workflow_permissions');
  assert.equal(flowAnchor.ok, false);
  assert.match(flowAnchor.detail, /unsupported YAML merge key/);
  assert.match(flowAnchor.detail, /unsupported YAML anchor\/alias token/);

  const decoyRoot = makeFixture();
  writeFile(
    decoyRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\n# <<: *comment\nenv:\n  GLOB: "*"\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n        env:\n          PATTERN: "release/*"\n      - name: Script\n        run: |\n          <<: *decoy\n          &anchor\n          ---\n          permissions: write-all\n      - name: Quoted script\n        run: echo '<<: *decoy' && echo "<<: *decoy" && echo Don't &anchor`,
  );
  const decoyChecks = runStaticReleaseChecks(decoyRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    assert.equal(check(decoyChecks, name).ok, true, `${name}: ${check(decoyChecks, name).detail}`);
  }

  // Plain scalar apostrophes/punctuation inside flow entries must not hide later anchors/aliases.
  const flowQuoteRoot = makeFixture();
  writeFile(
    flowQuoteRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\njobs:\n  pinned:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n  test: { name: foo 'bar, runs-on: ubuntu-latest, permissions: read-all, steps: [], bad: &job { runs-on: ubuntu-latest, permissions: write-all, steps: [] } }\n    env: { A: foo 'bar, B: &base value, C: *base }\n`,
  );
  const flowQuoteChecks = runStaticReleaseChecks(flowQuoteRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(flowQuoteChecks, name);
    assert.equal(result.ok, false, `${name} must reject anchors/aliases after plain-scalar quotes`);
    assert.match(result.detail, /unsupported YAML anchor\/alias token \(&job\)/, `${name}: ${result.detail}`);
  }
  const flowQuotePerm = check(flowQuoteChecks, 'ci.workflow_permissions');
  assert.match(flowQuotePerm.detail, /unsupported YAML anchor\/alias token \(&base\)/);
  assert.match(flowQuotePerm.detail, /unsupported YAML anchor\/alias token \(\*base\)/);

  // Multi-line quoted scalars hide merge keys/anchors from the unsupported scan.
  const multiQuoteRoot = makeFixture();
  writeFile(
    multiQuoteRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\nenv:\n  NOTE: "first\n    <<: *decoy\n    last"\n  OTHER: 'alpha\n    &anchor\n    omega'\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const multiQuoteChecks = runStaticReleaseChecks(multiQuoteRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    assert.equal(check(multiQuoteChecks, name).ok, true, `${name}: ${check(multiQuoteChecks, name).detail}`);
  }

  // Punctuation inside plain scalars is not a YAML anchor/alias boundary.
  const punctuationRoot = makeFixture();
  writeFile(
    punctuationRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\nenv:\n  PATTERN: feature-*suffix\n  PLAIN: foo 'bar &baz\n  TAGLIKE: echo ! important\n  TAGQUOTED: "!!str value"\n  SEQ: [foo:!bar]\n  FLOW: { A: "foo 'bar", B: value, "<<": quoted-key }\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n      - name: Glob\n        run: ls -- *test.ts`,
  );
  const punctuationChecks = runStaticReleaseChecks(punctuationRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    assert.equal(check(punctuationChecks, name).ok, true, `${name}: ${check(punctuationChecks, name).detail}`);
  }

  // Block scalar headers accept both indicator orders (|+2 / |2+ / >+2 / >2+); bodies stay ignored.
  for (const header of ['|', '|2', '|+2', '|2+', '>', '>+2', '>2+']) {
    const headerRoot = makeFixture();
    writeFile(
      headerRoot,
      '.github/workflows/ci.yml',
      `name: CI\non: [push]\npermissions: read-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n      - name: Block\n        run: ${header}\n          !!str decoy\n          %YAML 1.2\n          <<: *decoy\n          &anchor\n          ---\n          permissions: write-all`,
    );
    const headerChecks = runStaticReleaseChecks(headerRoot);
    for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
      assert.equal(check(headerChecks, name).ok, true, `${header} ${name}: ${check(headerChecks, name).detail}`);
    }
  }

  // Explicit-key indicators (? key) must still expose anchors/aliases in block and flow mappings.
  const explicitKeyRoot = makeFixture();
  writeFile(
    explicitKeyRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\nenv:\n  ? &base FOO\n  : value\n  FLOW: { ? &flow FOO : value }\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const explicitKeyChecks = runStaticReleaseChecks(explicitKeyRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(explicitKeyChecks, name);
    assert.equal(result.ok, false, `${name} must reject explicit-key anchors`);
    assert.match(result.detail, /unsupported YAML anchor\/alias token \(&base\)/, `${name}: ${result.detail}`);
    assert.match(result.detail, /unsupported YAML anchor\/alias token \(&flow\)/, `${name}: ${result.detail}`);
  }

  // A closing quote that looks like a comment (# ") must still close a multi-line quoted scalar
  // so subsequent anchored jobs are not hidden from the audits.
  const closingQuoteRoot = makeFixture();
  writeFile(
    closingQuoteRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\nenv:\n  NOTE: "first\n    # "\njobs:\n  pinned:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1\n  hidden: &job {runs-on: ubuntu-latest, permissions: write-all, steps: []}\n`,
  );
  const closingQuoteChecks = runStaticReleaseChecks(closingQuoteRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(closingQuoteChecks, name);
    assert.equal(result.ok, false, `${name} must reject anchored job after comment-like closing quote`);
    assert.match(result.detail, /unsupported YAML anchor\/alias token \(&job\)/, `${name}: ${result.detail}`);
  }

  // Continuation lines of a nonempty plain scalar belong to that scalar, not new nodes.
  const plainContinuationRoot = makeFixture();
  writeFile(
    plainContinuationRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\njobs:\n  test:\n    name: build\n      &test\n      permissions: write-all\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const plainContinuationChecks = runStaticReleaseChecks(plainContinuationRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    assert.equal(check(plainContinuationChecks, name).ok, true, `${name}: ${check(plainContinuationChecks, name).detail}`);
  }

  // Implicit mappings inside flow sequences are audited for anchors/aliases; quoted scalars stay scalars.
  const implicitMatrixRoot = makeFixture();
  writeFile(
    implicitMatrixRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        include: [ os: &runner ubuntu-latest, os: *runner ]\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const implicitMatrixChecks = runStaticReleaseChecks(implicitMatrixRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(implicitMatrixChecks, name);
    assert.equal(result.ok, false, `${name} must reject anchors/aliases in implicit flow-sequence mappings`);
    assert.match(result.detail, /unsupported YAML anchor\/alias token \(&runner\)/, `${name}: ${result.detail}`);
    assert.match(result.detail, /unsupported YAML anchor\/alias token \(\*runner\)/, `${name}: ${result.detail}`);
  }
  const quotedSeqRoot = makeFixture();
  writeFile(
    quotedSeqRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\njobs:\n  test:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        include: [ "os: &runner", 'a: *b' ]\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const quotedSeqChecks = runStaticReleaseChecks(quotedSeqRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    assert.equal(check(quotedSeqChecks, name).ok, true, `${name}: ${check(quotedSeqChecks, name).detail}`);
  }

  // Explicit YAML tags and directives are rejected; real anchors/aliases are covered above.
  const tagRoot = makeFixture();
  writeFile(
    tagRoot,
    '.github/workflows/ci.yml',
    `name: CI\non: [push]\npermissions: read-all\nenv:\n  TAG: !!str value\n  FLOW: { A: !custom value }\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${pinnedSha} # v7.0.1`,
  );
  const tagChecks = runStaticReleaseChecks(tagRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(tagChecks, name);
    assert.equal(result.ok, false, `${name} must reject explicit YAML tags`);
    assert.match(result.detail, /unsupported YAML tag \(!!str\)/, `${name}: ${result.detail}`);
    assert.match(result.detail, /unsupported YAML tag \(!custom\)/, `${name}: ${result.detail}`);
  }
  const directiveRoot = makeFixture();
  writeFile(
    directiveRoot,
    '.github/workflows/ci.yml',
    `%YAML 1.2\n%TAG !e! tag:example.com,2020:\n---\n${validWorkflow}`,
  );
  const directiveChecks = runStaticReleaseChecks(directiveRoot);
  for (const name of ['ci.action_pins', 'ci.workflow_triggers', 'ci.workflow_permissions']) {
    const result = check(directiveChecks, name);
    assert.equal(result.ok, false, `${name} must reject YAML directives`);
    assert.match(result.detail, /unsupported YAML directive/, `${name}: ${result.detail}`);
  }

  const validDependabot = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    target-branch: dev
    groups:
      minor:
        patterns:
          - "*"
  - package-ecosystem: github-actions
    directory: /
    target-branch: dev
`;
  const dep = (text: string): ReleaseCheck => {
    const root = makeFixture();
    writeFile(root, '.github/dependabot.yml', text);
    return check(runStaticReleaseChecks(root), 'ci.dependabot');
  };
  const depValid = dep(validDependabot);
  assert.equal(depValid.ok, true, depValid.detail);
  const depSep = dep(`${validDependabot}\n---\nsecond: true\n`);
  assert.equal(depSep.ok, false);
  assert.match(depSep.detail, /unsupported YAML document separator/);
  const depAnchor = dep(`${validDependabot}\nshared: &common\n  target-branch: main\nother: *common\n`);
  assert.equal(depAnchor.ok, false);
  assert.match(depAnchor.detail, /unsupported YAML anchor\/alias token \(&common\)/);
  assert.match(depAnchor.detail, /unsupported YAML anchor\/alias token \(\*common\)/);
  const depMerge = dep(`${validDependabot}\nextra:\n  <<: *shared\n`);
  assert.equal(depMerge.ok, false);
  assert.match(depMerge.detail, /unsupported YAML merge key \(<<:\)/);
  const depTag = dep(`${validDependabot}\nextra: !!str value\n`);
  assert.equal(depTag.ok, false);
  assert.match(depTag.detail, /unsupported YAML tag \(!!str\)/);
  const depDirective = dep(`%TAG !e! tag:example.com,2020:\n${validDependabot}`);
  assert.equal(depDirective.ok, false);
  assert.match(depDirective.detail, /unsupported YAML directive/);
});

test('markdown link helpers ignore external/anchor links and detect missing relative and reference targets', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-release-links-'));
  writeFile(root, 'README.md', '# Readme');
  writeFile(root, 'docs/guide.md', '# Guide\n\nSee [readme](../README.md#top), [web](https://example.com/x), [anchor](#section), [mail](mailto:a@b.c).');
  const targets = extractMarkdownLinkTargets('[a](docs/x.md) [b](<docs/y.md>) [c](https://e.test)\n[ref]: ../z.md');
  assert.deepEqual(targets, ['docs/x.md', 'docs/y.md', 'https://e.test', '../z.md']);
  assert.deepEqual(
    extractMarkdownLinkTargets('[spaced](<docs/missing guide.md>) [parens](docs/guide(v2).md) [title](docs/x.md "Title")'),
    ['docs/missing guide.md', 'docs/guide(v2).md', 'docs/x.md'],
  );
  assert.deepEqual(collectMarkdownFiles(root), ['README.md', 'docs/guide.md']);
  assert.deepEqual(findMissingRelativeLinks(root, 'docs/guide.md', fs.readFileSync(path.join(root, 'docs/guide.md'), 'utf8')), []);

  writeFile(root, 'docs/guide(v2).md', '# Parens guide');
  const missing = findMissingRelativeLinks(
    root,
    'docs/guide.md',
    'See [one](missing.md) and [two](../nope.md#x) and [ok](guide(v2).md)\n[ref]: ../also-missing.md\n[spaced](<missing dir/x.md>) [parens](missing(v3).md) [title](missing.md "t")',
  );
  assert.deepEqual(missing, ['../also-missing.md', '../nope.md#x', 'missing dir/x.md', 'missing(v3).md', 'missing.md']);
});

test('validatePackJson enforces required files, forbidden paths, version and shape', () => {
  const required = ['dist/cli.js', 'dist/acp-server.js', 'dist/mcp-server.js', 'dist/doctor.js', 'dist/appimage.js', 'README.md', 'LICENSE', 'CHANGELOG.md', 'SECURITY.md', 'package.json'];
  const valid = [{ name: 'freebuff-bridge', version: '1.2.3', files: [...required.map((file) => ({ path: file })), { path: 'dist/appimage.d.ts' }] }];
  assert.deepEqual(
    validatePackJson(valid, '1.2.3').filter((item) => !item.ok),
    [],
  );

  const missing = validatePackJson([{ name: 'freebuff-bridge', version: '1.2.3', files: required.filter((file) => file !== 'dist/appimage.js').map((file) => ({ path: file })) }], '1.2.3');
  const missingCheck = check(missing, 'pack.required');
  assert.equal(missingCheck.ok, false);
  assert.match(missingCheck.detail, /dist\/appimage\.js/);

  const forbidden = validatePackJson([{ name: 'freebuff-bridge', version: '1.2.3', files: [...required.map((file) => ({ path: file })), { path: 'test/appimage.test.ts' }, { path: 'node_modules/x/index.js' }] }], '1.2.3');
  const forbiddenCheck = check(forbidden, 'pack.forbidden');
  assert.equal(forbiddenCheck.ok, false);
  assert.match(forbiddenCheck.detail, /test\/appimage\.test\.ts/);
  assert.match(forbiddenCheck.detail, /node_modules\/x\/index\.js/);

  assert.equal(check(validatePackJson(valid, '9.9.9'), 'pack.version').ok, false);
  assert.equal(check(validatePackJson({}, '1.2.3'), 'pack.json').ok, false);
});

test('runReleaseVerifyCli handles --help, --skip-commands, failures and usage errors', () => {
  const root = makeFixture();
  const help = captureCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: npm run verify:release/);
  assert.match(help.stdout, /--appimage <path>/);

  const passing = captureCli(['--root', root, '--skip-commands']);
  assert.equal(passing.code, 0, passing.stdout + passing.stderr);
  assert.equal(passing.stderr, '');
  assert.match(passing.stdout, /\[PASS\] version\.package: 1\.2\.3/);
  assert.match(passing.stdout, /summary: \d+ pass, 0 fail/);

  const brokenRoot = makeFixture();
  fs.rmSync(path.join(brokenRoot, 'docs', 'release-notes-v1.2.3.md'));
  const failing = captureCli(['--root', brokenRoot, '--skip-commands']);
  assert.equal(failing.code, 1);
  assert.match(failing.stdout, /\[FAIL\] release_notes\.file:/);
  assert.match(failing.stdout, /\[FAIL\] release_notes\.version:/);
  assert.match(failing.stdout, /\[FAIL\] docs\.links:/);
  assert.match(failing.stdout, /summary: \d+ pass, 3 fail/);

  const unknown = captureCli(['--bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown verify:release option/);
  const missingValue = captureCli(['--appimage']);
  assert.equal(missingValue.code, 2);
  assert.match(missingValue.stderr, /--appimage requires a path/);
});

test('runReleaseVerifyCli --json emits deterministic machine-readable reports', () => {
  const root = makeFixture();
  const help = captureCli(['--help']);
  assert.match(help.stdout, /--json/);
  assert.match(help.stdout, /machine-readable JSON/);

  const first = captureCli(['--root', root, '--skip-commands', '--json']);
  const second = captureCli(['--root', root, '--skip-commands', '--json']);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, '');
  assert.equal(first.stdout, second.stdout, 'JSON output must be deterministic');
  assert.equal(first.stdout.includes('Release verification results'), false);
  assert.equal(first.stdout.includes('[PASS]'), false);
  const report = JSON.parse(first.stdout) as {
    schemaVersion: number;
    ok: boolean;
    version: string | null;
    summary: { total: number; passed: number; failed: number };
    checks: Array<{ name: string; ok: boolean; detail: string }>;
  };
  assert.deepEqual(Object.keys(report), ['schemaVersion', 'ok', 'version', 'summary', 'checks']);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.ok, true);
  assert.equal(report.version, '1.2.3');
  assert.equal(report.summary.total, report.checks.length);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.passed, report.checks.length);
  assert.equal(report.checks.every((item) => typeof item.name === 'string' && typeof item.ok === 'boolean' && typeof item.detail === 'string'), true);
  assert.equal(check(report.checks, 'version.package').detail, '1.2.3');
  assert.equal(check(report.checks, 'ci.workflow_permissions').ok, true);
  assert.equal(check(report.checks, 'ci.dependabot').ok, true);

  const brokenRoot = makeFixture();
  fs.rmSync(path.join(brokenRoot, 'docs', 'release-notes-v1.2.3.md'));
  const failing = captureCli(['--root', brokenRoot, '--skip-commands', '--json']);
  assert.equal(failing.code, 1);
  assert.equal(failing.stderr, '');
  const failReport = JSON.parse(failing.stdout) as typeof report;
  assert.equal(failReport.schemaVersion, 1);
  assert.equal(failReport.ok, false);
  assert.equal(failReport.version, '1.2.3');
  assert.equal(failReport.summary.failed, 3);
  assert.equal(failReport.summary.passed, failReport.summary.total - 3);
  assert.equal(failReport.checks.filter((item) => !item.ok).length, 3);
  assert.equal(check(failReport.checks, 'release_notes.file').ok, false);

  const human = captureCli(['--root', root, '--skip-commands']);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /Release verification results:/);
  assert.equal(human.stdout.includes('"schemaVersion"'), false);

  const bad = captureCli(['--json', '--bogus']);
  assert.equal(bad.code, 2);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /unknown verify:release option/);
});

test('verify-release JSON Schema contract matches emitted reports', () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../docs/verify-release.schema.json', import.meta.url), 'utf8')) as JsonSchemaShape & {
    $schema: string;
    $id: string;
    title: string;
  };
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.match(schema.title, /verify:release --json report/);
  assert.equal(schema.additionalProperties, false);

  const root = makeFixture();
  const passing = captureCli(['--root', root, '--skip-commands', '--json']);
  assert.equal(passing.code, 0, passing.stderr);
  const passReport = JSON.parse(passing.stdout) as { ok: boolean; summary: { total: number; passed: number; failed: number }; checks: Array<{ ok: boolean }> };
  assert.deepEqual(validateAgainstSchema(passReport, schema), []);
  assert.equal(passReport.summary.passed + passReport.summary.failed, passReport.summary.total);
  assert.equal(passReport.summary.failed, passReport.checks.filter((item) => !item.ok).length);
  assert.equal(passReport.ok, true);

  const brokenRoot = makeFixture();
  fs.rmSync(path.join(brokenRoot, 'docs', 'release-notes-v1.2.3.md'));
  const failing = captureCli(['--root', brokenRoot, '--skip-commands', '--json']);
  assert.equal(failing.code, 1);
  const failReport = JSON.parse(failing.stdout) as typeof passReport;
  assert.deepEqual(validateAgainstSchema(failReport, schema), []);
  assert.equal(failReport.ok, false);
  assert.equal(failReport.summary.failed, 3);

  // package.json missing -> version null; schema still validates, and extra/missing fields are rejected.
  const missingPkgRoot = makeFixture();
  fs.rmSync(path.join(missingPkgRoot, 'package.json'));
  const nullVersion = captureCli(['--root', missingPkgRoot, '--skip-commands', '--json']);
  assert.equal(nullVersion.code, 1);
  const nullReport = JSON.parse(nullVersion.stdout) as { version: unknown };
  assert.equal(nullReport.version, null);
  assert.deepEqual(validateAgainstSchema(nullReport, schema), []);

  assert.ok(validateAgainstSchema({ ...passReport, schemaVersion: 2 }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, extra: true }, schema).length > 0);
  // Inherited property names are not schema properties: extra own constructor/toString/__proto__ must fail.
  assert.ok(validateAgainstSchema({ ...passReport, constructor: 'x' }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, toString: 'x' }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, ['__proto__']: true }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, checks: [{ name: 'x', ok: true, detail: 'x', constructor: 'x' }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, checks: [{ name: 'x', ok: true, detail: 'x', ['__proto__']: true }] }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, summary: { total: 1, passed: 1 } }, schema).length > 0);
  assert.ok(validateAgainstSchema({ ...passReport, checks: [{ name: '', ok: true, detail: 'x' }] }, schema).length > 0);
});

test('docs.schemas enforces published JSON Schema contract metadata', () => {
  const okDetail = '4 schema contract(s) valid: verify-release.schema.json, doctor.schema.json, appimage-inspect.schema.json, appimage-diff.schema.json';
  assert.equal(check(runStaticReleaseChecks(makeFixture()), 'docs.schemas').detail, okDetail);
  const cases: Array<{ name: string; mutate: (root: string) => void; expect: RegExp }> = [
    {
      name: 'missing schema file',
      mutate: (root) => fs.rmSync(path.join(root, 'docs', 'appimage-diff.schema.json')),
      expect: /docs\/appimage-diff\.schema\.json: missing/,
    },
    {
      name: 'invalid JSON',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', '{not json'),
      expect: /docs\/doctor\.schema\.json: invalid JSON/,
    },
    {
      name: 'non-object root',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', []),
      expect: /root must be a JSON object/,
    },
    {
      name: 'wrong draft',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), $schema: 'http://json-schema.org/draft-07/schema#' }),
      expect: /\$schema must be draft 2020-12/,
    },
    {
      name: 'wrong $id',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), $id: 'https://example.test/doctor.schema.json' }),
      expect: /\$id must match repo docs URL/,
    },
    {
      name: 'missing description',
      mutate: (root) => {
        const { description: _description, ...schema } = fixtureSchema('doctor.schema.json');
        writeFixtureSchema(root, 'doctor.schema.json', schema);
      },
      expect: /missing description/,
    },
    {
      name: 'wrong type',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), type: 'array' }),
      expect: /type must be object/,
    },
    {
      name: 'non-strict additionalProperties',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), additionalProperties: true }),
      expect: /additionalProperties must be false/,
    },
    {
      name: 'empty required and properties',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), required: [], properties: {} }),
      expect: /properties must be a non-empty object, required must be a non-empty string array/,
    },
    {
      name: 'required property missing from properties',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), required: ['ok', 'missing'] }),
      expect: /required property missing missing from properties/,
    },
    {
      name: 'schemaVersion not required',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), required: ['ok'] }),
      expect: /schemaVersion must be required with const 1/,
    },
    {
      name: 'schemaVersion property missing',
      mutate: (root) => writeFixtureSchema(root, 'doctor.schema.json', { ...fixtureSchema('doctor.schema.json'), properties: { ok: { type: 'boolean' } } }),
      expect: /schemaVersion property must have type number and const 1/,
    },
    {
      name: 'schemaVersion wrong const',
      mutate: (root) =>
        writeFixtureSchema(root, 'doctor.schema.json', {
          ...fixtureSchema('doctor.schema.json'),
          properties: { schemaVersion: { type: 'number', const: 2 }, ok: { type: 'boolean' } },
        }),
      expect: /schemaVersion property must have type number and const 1/,
    },
    {
      name: 'schemaVersion wrong type',
      mutate: (root) =>
        writeFixtureSchema(root, 'doctor.schema.json', {
          ...fixtureSchema('doctor.schema.json'),
          properties: { schemaVersion: { type: 'string', const: 1 }, ok: { type: 'boolean' } },
        }),
      expect: /schemaVersion property must have type number and const 1/,
    },
  ];
  for (const item of cases) {
    const root = makeFixture();
    item.mutate(root);
    const result = check(runStaticReleaseChecks(root), 'docs.schemas');
    assert.equal(result.ok, false, item.name);
    assert.match(result.detail, item.expect, item.name);
  }
});

test('docs.verification requires one non-empty versioned record linked from README', () => {
  const okDetail = 'verification record: docs/verification/v1.2.3-test.md (linked from README)';
  assert.equal(check(runStaticReleaseChecks(makeFixture()), 'docs.verification').detail, okDetail);
  const cases: Array<{ name: string; mutate: (root: string) => void; expect: RegExp }> = [
    {
      name: 'missing record',
      mutate: (root) => fs.rmSync(path.join(root, 'docs', 'verification', 'v1.2.3-test.md')),
      expect: /missing docs\/verification\/v1\.2\.3-\*\.md/,
    },
    {
      name: 'empty record',
      mutate: (root) => writeFile(root, 'docs/verification/v1.2.3-test.md', '   '),
      expect: /v1\.2\.3-test\.md: empty/,
    },
    {
      name: 'heading without version',
      mutate: (root) => writeFile(root, 'docs/verification/v1.2.3-test.md', '# Release verification record\n\nText.'),
      expect: /first heading must be a '#' heading mentioning v1\.2\.3/,
    },
    {
      name: 'first line is not a heading',
      mutate: (root) => writeFile(root, 'docs/verification/v1.2.3-test.md', 'v1.2.3 verification record without heading.'),
      expect: /first heading must be a '#' heading mentioning v1\.2\.3/,
    },
    {
      name: 'heading with longer version',
      mutate: (root) => writeFile(root, 'docs/verification/v1.2.3-test.md', '# v1.2.31 — verification record\n\nText.'),
      expect: /first heading must be a '#' heading mentioning v1\.2\.3/,
    },
    {
      name: 'heading with prerelease suffix',
      mutate: (root) => writeFile(root, 'docs/verification/v1.2.3-test.md', '# v1.2.3-rc.1 — verification record\n\nText.'),
      expect: /first heading must be a '#' heading mentioning v1\.2\.3/,
    },
    {
      name: 'multiple records',
      mutate: (root) => writeFile(root, 'docs/verification/v1.2.3-extra.md', '# v1.2.3 — extra verification record'),
      expect: /multiple verification records: docs\/verification\/v1\.2\.3-extra\.md, docs\/verification\/v1\.2\.3-test\.md/,
    },
    {
      name: 'not linked from README',
      mutate: (root) => {
        const readmePath = path.join(root, 'README.md');
        fs.writeFileSync(readmePath, fs.readFileSync(readmePath, 'utf8').replace(' and [verification](docs/verification/v1.2.3-test.md)', ''));
      },
      expect: /v1\.2\.3-test\.md: not linked from README\.md/,
    },
    {
      name: 'README plain code path is not a link',
      mutate: (root) => {
        const readmePath = path.join(root, 'README.md');
        fs.writeFileSync(readmePath, fs.readFileSync(readmePath, 'utf8').replace('[verification](docs/verification/v1.2.3-test.md)', '`docs/verification/v1.2.3-test.md`'));
      },
      expect: /v1\.2\.3-test\.md: not linked from README\.md/,
    },
    {
      name: 'README external URL containing path is not a link to the record',
      mutate: (root) => {
        const readmePath = path.join(root, 'README.md');
        fs.writeFileSync(
          readmePath,
          fs.readFileSync(readmePath, 'utf8').replace('[verification](docs/verification/v1.2.3-test.md)', '[verification](https://example.test/docs/verification/v1.2.3-test.md)'),
        );
      },
      expect: /v1\.2\.3-test\.md: not linked from README\.md/,
    },
  ];
  for (const item of cases) {
    const root = makeFixture();
    item.mutate(root);
    const result = check(runStaticReleaseChecks(root), 'docs.verification');
    assert.equal(result.ok, false, item.name);
    assert.match(result.detail, item.expect, item.name);
  }
});

test('docs.gate_counts catches stale or missing documented static/full counts', () => {
  assert.equal(check(runStaticReleaseChecks(makeFixture()), 'docs.gate_counts').detail, 'documented gate counts match: 25 static / 36 full');
  const baseDoc = '# CI\n\nStatic checks now total **25**; with default gate commands, pack checks and AppImage checks the\nfull gate is **36** checks.';
  const cases: Array<{ name: string; doc: string; expect: RegExp }> = [
    {
      name: 'stale static count',
      doc: baseDoc.replace('**25**', '**24**'),
      expect: /docs\/ci\.md documents 24 static \/ 36 full; actual 25 static \/ 36 full/,
    },
    {
      name: 'stale full count',
      doc: baseDoc.replace('**36** checks', '**35** checks'),
      expect: /docs\/ci\.md documents 25 static \/ 35 full; actual 25 static \/ 36 full/,
    },
    {
      name: 'both counts stale',
      doc: baseDoc.replace('**25**', '**23**').replace('**36** checks', '**34** checks'),
      expect: /docs\/ci\.md documents 23 static \/ 34 full; actual 25 static \/ 36 full/,
    },
    {
      name: 'missing count sentence',
      doc: '# CI\n\nNo counts documented here.',
      expect: /docs\/ci\.md missing documented count sentence \(expected Static checks now total \*\*25\*\* and full gate is \*\*36\*\* checks\.\)/,
    },
    {
      name: 'missing docs/ci.md',
      doc: '',
      expect: /docs\/ci\.md missing documented count sentence/,
    },
  ];
  for (const item of cases) {
    const root = makeFixture();
    if (item.doc === '') fs.rmSync(path.join(root, 'docs', 'ci.md'));
    else fs.writeFileSync(path.join(root, 'docs', 'ci.md'), `${item.doc}\n`);
    const result = check(runStaticReleaseChecks(root), 'docs.gate_counts');
    assert.equal(result.ok, false, item.name);
    assert.match(result.detail, item.expect, item.name);
  }
});
