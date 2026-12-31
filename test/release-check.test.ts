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

function writeFile(root: string, rel: string, content: string): void {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${content}\n`);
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
  writeFile(root, 'docs/release-notes-v1.2.2.md', '# Freebuff Bridge v1.2.2 — previous\n');
  writeFile(
    root,
    'README.md',
    `# Freebuff Bridge\n\n> **Status: \`v${version}\` released (2026-01-02).**\n\n- **\`main\`** — production only. Currently \`v${version}\`.\n\nSee [docs](docs/cli.md) and [release notes](docs/release-notes-v${version}.md).`,
  );
  writeFile(
    root,
    'docs/cli.md',
    `# CLI\n\n\`\`\`text\nfreebuff-bridge ${version} doctor\n\`\`\`\n\n\`\`\`json\n{ "bridge": { "name": "freebuff-bridge", "version": "${version}" } }\n\`\`\`\n\nv${version} is not published to npm.\n\nSee [README](../README.md).`,
  );
  writeFile(root, 'test/cli.test.ts', `// bridge ${version}\nassert.equal(version.stdout, '${version}\\n');\nassert.equal(report.bridge.version, '${version}');`);
  writeFile(root, 'test/mcp-server.test.ts', `assert.match(textOf(result), /freebuff-bridge ${escapeRegex(version)}/);`);
  writeFile(root, 'AGENTS.md', '# Agents\n\nSee [README](README.md).');
  writeFile(
    root,
    '.github/workflows/ci.yml',
    'name: CI\non:\n  push:\n    branches: [main, dev]\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v7.0.1\n      - uses: ./.github/actions/local-helper',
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
