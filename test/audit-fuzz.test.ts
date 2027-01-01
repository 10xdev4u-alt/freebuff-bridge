import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  auditDependabotConfig,
  auditWorkflowPermissions,
  auditWorkflowText,
} from '../src/workflow-audit.js';

/** Deterministic 32-bit PRNG (mulberry32) so fuzz cases are reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}

const PINNED_SHA = '11d5960a326750d5838078e36cf38b85af677262';
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

function assertIssueList(issues: unknown, label: string): string[] {
  assert.ok(Array.isArray(issues), `${label}: expected array`);
  for (const issue of issues) {
    assert.equal(typeof issue, 'string', `${label}: issue must be a string`);
    assert.ok(issue.length > 0 && issue.length < 1000, `${label}: issue length out of bounds (${String(issue).length})`);
    assert.equal(CONTROL_CHARS.test(issue), false, `${label}: raw control char in issue`);
  }
  return issues as string[];
}

const BASE_WORKFLOW = `name: CI
on:
  push:
    branches: [main, dev]
  pull_request:
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      security-events: write
    steps:
      - uses: actions/checkout@${PINNED_SHA} # v7.0.1
      - name: Script
        run: |
          permissions: write-all
          permissions: { contents: write }
          <<: *decoy
          &anchor
          ---
          pull_request_target:
          uses: actions/checkout@v4 # v4.0.0
`;

const decoyFragments = [
  'permissions: write-all',
  'permissions: { contents: write }',
  '<<: *decoy',
  '&anchor',
  '*alias',
  '---',
  '...',
  'pull_request_target:',
  'uses: actions/checkout@v4 # v4.0.0',
  'name: Don\'t &anchor',
];

const REL = '.github/workflows/ci.yml';
const auditWorkflow = (text: string): ReturnType<typeof auditWorkflowText> => auditWorkflowText(REL, text);
const auditPermissions = (text: string): string[] => auditWorkflowPermissions(REL, text);

test('workflow audit fuzz: hostile/mutated workflows are deterministic, bounded and fail closed', () => {
  // Valid template with block-scalar and quoted-plain-scalar decoys passes cleanly.
  const baseAudit = auditWorkflow(BASE_WORKFLOW);
  assert.deepEqual(assertIssueList(baseAudit.pinIssues, 'base pins'), []);
  assert.deepEqual(assertIssueList(baseAudit.triggerIssues, 'base triggers'), []);
  assert.deepEqual(assertIssueList(baseAudit.yamlIssues, 'base yaml'), []);
  assert.equal(baseAudit.actionUses, 1);
  assert.deepEqual(auditPermissions(BASE_WORKFLOW), []);

  for (const [label, permBlock] of [
    ['read-all', 'permissions: read-all'],
    ['empty flow', 'permissions: {}'],
    ['block read/none', 'permissions:\n  contents: read\n  issues: none'],
    ['quoted read-all', 'permissions: "read-all"'],
    ['multiline flow', 'permissions: {\n  contents: read,\n  issues: none\n}'],
  ] as const) {
    const text = BASE_WORKFLOW.replace('permissions:\n  contents: read', permBlock);
    const state = auditWorkflow(text);
    assert.deepEqual(state.pinIssues, [], `${label}: pins`);
    assert.deepEqual(state.triggerIssues, [], `${label}: triggers`);
    assert.deepEqual(state.yamlIssues, [], `${label}: yaml`);
    assert.deepEqual(auditPermissions(text), [], `${label}: permissions`);
  }

  // Deterministic security injections must fail the relevant audit.
  const injections: Array<{ label: string; text: string; fails: 'permissions' | 'pins' | 'triggers' | 'yaml' }> = [
    {
      label: 'top-level write-all',
      text: BASE_WORKFLOW.replace('permissions:\n  contents: read', 'permissions: write-all'),
      fails: 'permissions',
    },
    {
      label: 'top-level write scope',
      text: BASE_WORKFLOW.replace('permissions:\n  contents: read', 'permissions:\n  contents: write'),
      fails: 'permissions',
    },
    {
      label: 'missing top-level permissions',
      text: BASE_WORKFLOW.replace('permissions:\n  contents: read\n', ''),
      fails: 'permissions',
    },
    {
      label: 'job flow write-all',
      text: `name: CI\non: [push]\npermissions: {}\njobs:\n  test: {runs-on: ubuntu-latest, permissions: write-all, steps: [{run: echo ok}]}`,
      fails: 'permissions',
    },
    {
      label: 'unpinned action',
      text: `${BASE_WORKFLOW}      - uses: actions/setup-node@v4 # v4.0.0\n`,
      fails: 'pins',
    },
    {
      label: 'pull_request_target trigger',
      text: BASE_WORKFLOW.replace('on:\n  push:\n    branches: [main, dev]\n  pull_request:', 'on: [push, pull_request_target]'),
      fails: 'triggers',
    },
    {
      label: 'merge key + alias',
      text: BASE_WORKFLOW.replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    <<: *perms\n'),
      fails: 'yaml',
    },
    {
      label: 'anchor',
      text: BASE_WORKFLOW.replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    env: &perms\n      note: x\n'),
      fails: 'yaml',
    },
    {
      label: 'document separator',
      text: `---\n${BASE_WORKFLOW}`,
      fails: 'yaml',
    },
  ];
  for (const injection of injections) {
    const state = auditWorkflow(injection.text);
    const issues = auditPermissions(injection.text);
    const failed =
      injection.fails === 'permissions'
        ? issues.length > 0
        : injection.fails === 'pins'
          ? state.pinIssues.length > 0
          : injection.fails === 'triggers'
            ? state.triggerIssues.length > 0
            : state.yamlIssues.length > 0;
    assert.ok(failed, `${injection.label}: expected ${injection.fails} failure; perms=${JSON.stringify(issues)} state=${JSON.stringify(state)}`);
    assert.deepEqual(auditWorkflow(injection.text), state, `${injection.label}: deterministic state`);
    assert.deepEqual(auditPermissions(injection.text), issues, `${injection.label}: deterministic permissions`);
    assertIssueList(state.pinIssues, `${injection.label} pins`);
    assertIssueList(state.triggerIssues, `${injection.label} triggers`);
    assertIssueList(state.yamlIssues, `${injection.label} yaml`);
    assertIssueList(issues, `${injection.label} permissions`);
  }

  const rand = mulberry32(0x157a0d17);
  const started = Date.now();

  // Random valid workflows with comments/quoted globs/block-scalar decoys always pass.
  for (let i = 0; i < 24; i += 1) {
    const comments = Array.from({ length: Math.floor(rand() * 3) + 1 }, () => `# ${pick(rand, decoyFragments)}`).join('\n');
    const body = Array.from({ length: Math.floor(rand() * 4) + 1 }, () => `          ${pick(rand, decoyFragments)}`).join('\n');
    const globEnv = `env:\n  GLOB: "*"\n  PATTERN: "release/*"\n  SHELL: "echo '<<: *decoy' && echo Don't &anchor"\n`;
    const text = `name: CI\non: [push]\npermissions: read-all\n${comments}\n${globEnv}jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${PINNED_SHA} # v7.0.1\n      - name: Quoted plain scalar\n        run: echo '<<: *decoy' && echo "<<: *decoy" && echo Don't &anchor\n      - name: Script\n        run: |\n${body}\n`;
    const state = auditWorkflow(text);
    assert.deepEqual(state.pinIssues, [], `decoy case ${i}: pins`);
    assert.deepEqual(state.triggerIssues, [], `decoy case ${i}: triggers`);
    assert.deepEqual(state.yamlIssues, [], `decoy case ${i}: yaml`);
    assert.equal(state.actionUses, 1);
    assert.deepEqual(auditPermissions(text), [], `decoy case ${i}: permissions`);
  }

  // Hostile/malformed workflow-like text never throws and stays deterministic/bounded.
  const linePool = [
    'name: CI',
    'on:',
    'on: [push, pull_request_target]',
    'permissions:',
    'permissions: write-all',
    'permissions: "read-all"',
    'permissions: { contents: write, missing-colon }',
    'permissions: {\n  contents: read',
    'jobs:',
    'jobs: { test: { permissions: write-all, steps: [{run: echo ok}] } }',
    '  test:',
    '    test: {runs-on: ubuntu-latest, permissions: read-all, steps: []}',
    '    runs-on: ubuntu-latest',
    '    <<: *p',
    '    env: &anchor',
    '    env: { <<: *p, base: &b { permissions: write-all } }',
    '    steps:',
    '      - uses: actions/checkout@v4 # v4.0.0',
    `      - uses: actions/checkout@${PINNED_SHA} # v7.0.1`,
    '      - run: |',
    '          permissions: write-all',
    '          <<: *decoy',
    '          ---',
    '---',
    '...',
    '# <<: *comment &anchor *alias ---',
    '  permissions: arbitrary-value',
    '    permissions: { contents: write }',
    '    permissions:',
    '      security-events: write',
    '    permissions: "write-all"',
    '    with:',
    '      permissions: arbitrary-value',
    '    env:',
    '      permissions: "GLOB: *"',
    '    steps: [{run: "echo \\"&a *b <<: *c\\""}]',
    '    uses: docker://ghcr.io/example/tool:1.2.3',
    '    unknown-key: [a, {b: c}]',
    '    long: "' + 'x'.repeat(600) + '"',
    '    name: \'unclosed quote &anchor',
    '    note: echo \'<<: *decoy\'',
  ];
  for (let i = 0; i < 60; i += 1) {
    const count = 1 + Math.floor(rand() * 9);
    const lines: string[] = [];
    for (let j = 0; j < count; j += 1) {
      const indent = pick(rand, ['', '  ', '    ', '      ', '        ']);
      lines.push(`${indent}${pick(rand, linePool)}`);
    }
    const text = `${lines.join('\n')}\n`;
    const state1 = auditWorkflow(text);
    const state2 = auditWorkflow(text);
    assert.deepEqual(state2, state1, `hostile case ${i}: state deterministic`);
    assert.ok(Number.isInteger(state1.actionUses) && state1.actionUses >= 0);
    assertIssueList(state1.pinIssues, `hostile case ${i} pins`);
    assertIssueList(state1.triggerIssues, `hostile case ${i} triggers`);
    assertIssueList(state1.yamlIssues, `hostile case ${i} yaml`);
    const perms1 = auditPermissions(text);
    const perms2 = auditPermissions(text);
    assert.deepEqual(perms2, perms1, `hostile case ${i}: permissions deterministic`);
    assertIssueList(perms1, `hostile case ${i} permissions`);
  }

  const elapsed = Date.now() - started;
  assert.ok(elapsed < 300, `workflow audit fuzz workload must stay under 300 ms (took ${elapsed} ms)`);
});

interface DependabotEntrySpec {
  ecosystem?: string;
  target?: string | null;
  omitDirectory?: boolean;
  groups?: boolean;
}

function quoteScalar(value: string, style: 'plain' | 'single' | 'double'): string {
  if (style === 'single') return `'${value.replaceAll("'", "''")}'`;
  if (style === 'double') return JSON.stringify(value);
  return value;
}

function buildDependabot(
  rand: () => number,
  specs: DependabotEntrySpec[],
  options: {
    version?: string | null;
    indent?: number;
    dashAlone?: boolean;
    comments?: boolean;
    style?: 'plain' | 'single' | 'double';
  } = {},
): string {
  const version = options.version === undefined ? '2' : options.version;
  const indent = options.indent ?? 2;
  const pad = ' '.repeat(indent);
  const fieldPad = ' '.repeat(indent + 2);
  const lines: string[] = [];
  if (version !== null) lines.push(`version: ${version}`);
  lines.push('updates:');
  for (const spec of specs) {
    const comment = options.comments ? ` # comment <<: *decoy &anchor ${pick(rand, decoyFragments)}` : '';
    const style = options.style ?? 'plain';
    if (options.dashAlone) {
      lines.push(`${pad}-${comment}`);
      if (spec.ecosystem !== undefined) lines.push(`${fieldPad}package-ecosystem: ${quoteScalar(spec.ecosystem, style)}${comment}`);
    } else if (spec.ecosystem !== undefined) {
      lines.push(`${pad}- package-ecosystem: ${quoteScalar(spec.ecosystem, style)}${comment}`);
    } else {
      lines.push(`${pad}-${comment}`);
    }
    if (!spec.omitDirectory) lines.push(`${fieldPad}directory: /${comment}`);
    if (spec.target !== null) lines.push(`${fieldPad}target-branch: ${quoteScalar(spec.target ?? 'dev', style)}${comment}`);
    if (spec.groups) {
      lines.push(`${fieldPad}groups:`);
      lines.push(`${fieldPad}  minor-patch:`);
      lines.push(`${fieldPad}    patterns:`);
      lines.push(`${fieldPad}      - "*"${comment}`);
    }
    lines.push(`${fieldPad}schedule:`);
    lines.push(`${fieldPad}  interval: weekly${comment}`);
  }
  return `${lines.join('\n')}\n`;
}

test('dependabot audit fuzz: valid variants pass; injections and unsupported constructs fail', () => {
  const rand = mulberry32(0xd3be5075);
  const validSpecs: DependabotEntrySpec[] = [
    { ecosystem: 'npm', target: 'dev', groups: true },
    { ecosystem: 'github-actions', target: 'dev' },
  ];
  assert.deepEqual(auditDependabotConfig('.github/dependabot.yml', buildDependabot(rand, validSpecs, { comments: true })), []);

  const started = Date.now();

  // Random valid Dependabot variants: indentation, same-indent sequences, dash-alone, quotes, comments, ordering.
  for (let i = 0; i < 30; i += 1) {
    const specs = rand() < 0.5 ? [...validSpecs] : [validSpecs[1]!, validSpecs[0]!];
    const text = buildDependabot(
      rand,
      specs.map((spec) => ({ ...spec, groups: rand() < 0.5 })),
      {
        indent: rand() < 0.5 ? 0 : 2,
        dashAlone: rand() < 0.25,
        comments: rand() < 0.5,
        style: pick(rand, ['plain', 'single', 'double'] as const),
      },
    );
    const first = auditDependabotConfig('.github/dependabot.yml', text);
    const second = auditDependabotConfig('.github/dependabot.yml', text);
    assert.deepEqual(second, first, `valid dependabot ${i}: deterministic`);
    assert.deepEqual(first, [], `valid dependabot ${i}: ${text}`);
  }

  // Deterministic invalid mutations must always return issues.
  const makeValid = (): string => buildDependabot(rand, validSpecs, { comments: true, style: 'plain' });
  const invalidCases: Array<{ label: string; text: string }> = [
    { label: 'version 1', text: buildDependabot(rand, validSpecs, { version: '1' }) },
    { label: 'missing version', text: buildDependabot(rand, validSpecs, { version: null }) },
    { label: 'missing npm', text: buildDependabot(rand, [{ ecosystem: 'github-actions', target: 'dev' }]) },
    { label: 'missing github-actions', text: buildDependabot(rand, [{ ecosystem: 'npm', target: 'dev' }]) },
    { label: 'target main', text: buildDependabot(rand, [{ ecosystem: 'npm', target: 'main' }, { ecosystem: 'github-actions', target: 'dev' }]) },
    { label: 'missing target', text: buildDependabot(rand, [{ ecosystem: 'npm', target: null }, { ecosystem: 'github-actions', target: 'dev' }]) },
    { label: 'missing ecosystem', text: buildDependabot(rand, [{ omitDirectory: false, target: 'dev' }, { ecosystem: 'github-actions', target: 'dev' }]) },
    { label: 'inline updates', text: 'version: 2\nupdates: []\n' },
    { label: 'empty updates', text: 'version: 2\nupdates:\n# none\n' },
    {
      label: 'nested updates mapping',
      text: 'version: 2\nupdates:\n  nested:\n    - package-ecosystem: npm\n      target-branch: dev\n    - package-ecosystem: github-actions\n      target-branch: dev\n',
    },
    { label: 'document separator', text: `${makeValid()}---\nsecond: true\n` },
    { label: 'anchor+alias appended', text: `${makeValid()}shared: &common\n  target-branch: main\nother: *common\n` },
    { label: 'merge key appended', text: `${makeValid()}extra:\n  <<: *shared\n` },
    { label: 'anchor on update item', text: `${makeValid().replace(/^(\s*)- package-ecosystem: npm/m, '$1- &base package-ecosystem: npm')}` },
  ];
  // `directory` is not required by the audit; omitting it stays valid.
  const missingDirectory = buildDependabot(rand, [
    { ecosystem: 'npm', target: 'dev', omitDirectory: true },
    { ecosystem: 'github-actions', target: 'dev', omitDirectory: true },
  ]);
  assert.deepEqual(auditDependabotConfig('.github/dependabot.yml', missingDirectory), []);

  for (const [index, invalid] of invalidCases.entries()) {
    const first = auditDependabotConfig('.github/dependabot.yml', invalid.text);
    const second = auditDependabotConfig('.github/dependabot.yml', invalid.text);
    assert.deepEqual(second, first, `${invalid.label}: deterministic`);
    assertIssueList(first, `${invalid.label} issues`);
    assert.ok(first.length > 0, `invalid case ${index} (${invalid.label}) must fail: ${invalid.text}`);
  }

  // Random hostile/mutated Dependabot-like text never throws and stays deterministic/bounded.
  const linePool = [
    'version: 2',
    'version: 1',
    'version: "2"',
    'version:',
    'updates:',
    'updates: []',
    'updates: { nested: [] }',
    '- package-ecosystem: npm',
    '- package-ecosystem: github-actions',
    '- package-ecosystem: "npm"',
    '- package-ecosystem: NPM',
    "- package-ecosystem: 'github-actions'",
    '- &anchor package-ecosystem: npm',
    '  - *alias',
    '  - package-ecosystem: docker',
    '  package-ecosystem: npm',
    '  target-branch: dev',
    '  target-branch: main',
    '  target-branch: "dev" # comment <<: *decoy',
    '  directory: /',
    '  <<: *shared',
    '  groups:',
    '    minor:',
    '      patterns:',
    '        - "*"',
    '        - "release/*"',
    '---',
    '...',
    '# &anchor *alias <<: *decoy',
    '  - { package-ecosystem: npm, target-branch: dev }',
    '  - package-ecosystem: npm # trailing',
    '  - package-ecosystem: ' + 'x'.repeat(500),
    '  target-branch: \'unclosed',
    '  note: echo \'<<: *decoy\'',
  ];
  for (let i = 0; i < 60; i += 1) {
    const count = 1 + Math.floor(rand() * 10);
    const lines: string[] = [];
    for (let j = 0; j < count; j += 1) {
      const indent = pick(rand, ['', '  ', '    ', '      ']);
      lines.push(`${indent}${pick(rand, linePool)}`);
    }
    const text = `${lines.join('\n')}\n`;
    const first = auditDependabotConfig('.github/dependabot.yml', text);
    const second = auditDependabotConfig('.github/dependabot.yml', text);
    assert.deepEqual(second, first, `hostile dependabot ${i}: deterministic`);
    assertIssueList(first, `hostile dependabot ${i}`);
  }

  const elapsed = Date.now() - started;
  assert.ok(elapsed < 300, `dependabot audit fuzz workload must stay under 300 ms (took ${elapsed} ms)`);
});
