import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  auditDependabotConfig,
  auditWorkflowPermissions,
  auditWorkflowText,
} from '../src/workflow-audit.js';

const WORKFLOW_REL = '.github/workflows/ci.yml';
const DEPENDABOT_REL = '.github/dependabot.yml';
const PINNED = '11d5960a326750d5838078e36cf38b85af677262';

function workflow(options: { top?: string; jobExtra?: string; jobBody?: string; trigger?: string } = {}): string {
  const top = options.top ?? 'permissions: read-all';
  const jobBody =
    options.jobBody ??
    `  test:\n    runs-on: ubuntu-latest\n${options.jobExtra ?? ''}    steps:\n      - uses: actions/checkout@${PINNED} # v7.0.1\n`;
  return `name: CI\n${options.trigger ?? 'on: [push]'}\n${top}\njobs:\n${jobBody}`;
}

function assertPass(issues: string[], label: string): void {
  assert.deepEqual(issues, [], `${label}: ${issues.join('; ')}`);
}

function assertFail(issues: string[], pattern: RegExp, label: string): void {
  assert.ok(issues.length > 0, `${label}: expected failures, got none`);
  assert.match(issues.join('; '), pattern, label);
}

test('permission audit conformance corpus', () => {
  const accepted: Array<[string, string]> = [
    ['block read scopes', workflow()],
    ['read-all', workflow({ top: 'permissions: read-all' })],
    ['double-quoted read-all', workflow({ top: 'permissions: "read-all"' })],
    ['single-quoted read-all', workflow({ top: "permissions: 'read-all'" })],
    ['empty mapping', workflow({ top: 'permissions: {}' })],
    ['spaced empty mapping', workflow({ top: 'permissions: { }' })],
    ['flow read mapping', workflow({ top: 'permissions: { contents: read, issues: none }' })],
    ['multiline flow mapping', workflow({ top: 'permissions: {\n  contents: read,\n  issues: none\n}' })],
    ['next-line flow mapping', workflow({ top: 'permissions:\n  { contents: read }' })],
    [
      'job-level narrow write',
      workflow({ jobExtra: '    permissions:\n      security-events: write\n' }),
    ],
    [
      'flow job narrow write',
      workflow({
        top: 'permissions: {}',
        jobBody:
          '  test: { runs-on: ubuntu-latest, permissions: { contents: read, security-events: write }, steps: [] }\n',
      }),
    ],
    [
      'job env permissions key ignored',
      workflow({ jobExtra: '    env:\n      permissions: arbitrary-value\n' }),
    ],
    [
      'flow job nested env permissions ignored',
      workflow({
        top: 'permissions: {}',
        jobBody:
          '  test: { runs-on: ubuntu-latest, env: { permissions: arbitrary-value }, permissions: read-all, steps: [] }\n',
      }),
    ],
  ];
  for (const [label, text] of accepted) assertPass(auditWorkflowPermissions(WORKFLOW_REL, text), label);

  // The step-with fixture above replaces the default steps block, so ensure it really has no duplicate key.
  const withText = `name: CI\non: [push]\npermissions: {}\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${PINNED} # v7.0.1\n        with:\n          permissions: arbitrary-value\n`;
  assertPass(auditWorkflowPermissions(WORKFLOW_REL, withText), 'step with permissions input ignored');

  const rejected: Array<[string, string, RegExp]> = [
    [
      'missing top-level permissions',
      `name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${PINNED} # v7.0.1\n`,
      /missing top-level permissions/,
    ],
    ['top-level block write', workflow({ top: 'permissions:\n  contents: write' }), /top-level permission contents must be read or none/],
    ['top-level flow write', workflow({ top: 'permissions: { contents: write }' }), /top-level permission contents must be read or none/],
    ['top-level write-all', workflow({ top: 'permissions: write-all' }), /write-all is forbidden/],
    ['quoted write-all', workflow({ top: 'permissions: "write-all"' }), /write-all is forbidden/],
    ['duplicate top-level block', workflow({ top: 'permissions: read-all\npermissions: read-all' }), /duplicate top-level permissions block/],
    ['empty top-level block', workflow({ top: 'permissions:' }), /top-level permissions block is empty/],
    ['malformed flow mapping', workflow({ top: 'permissions: { contents: read' }), /malformed permissions flow mapping/],
    ['missing flow access', workflow({ top: 'permissions: { contents: read, missing-colon }' }), /invalid scope or access/],
    ['invalid access', workflow({ top: 'permissions:\n  contents: admin' }), /invalid scope or access/],
    ['invalid scalar shape', workflow({ top: 'permissions: read' }), /permissions must be a mapping/],
    ['malformed block entry', workflow({ top: 'permissions:\n  contents:' }), /malformed permission entry/],
    [
      'job-level block write-all',
      workflow({ jobExtra: '    permissions: write-all\n' }),
      /write-all is forbidden/,
    ],
    [
      'job-level flow write-all',
      workflow({ jobExtra: '    permissions: "write-all"\n' }),
      /write-all is forbidden/,
    ],
    [
      'inline flow job write-all',
      workflow({
        top: 'permissions: {}',
        jobBody: '  test: { runs-on: ubuntu-latest, permissions: write-all, steps: [] }\n',
      }),
      /write-all is forbidden/,
    ],
    [
      'jobs flow map write-all',
      'name: CI\non: [push]\npermissions: {}\njobs: { test: { runs-on: ubuntu-latest, permissions: write-all, steps: [] } }\n',
      /write-all is forbidden/,
    ],
  ];
  for (const [label, text, pattern] of rejected) {
    assertFail(auditWorkflowPermissions(WORKFLOW_REL, text), pattern, label);
  }
});

test('unsupported YAML and workflow pin/trigger conformance corpus', () => {
  const accepted: Array<[string, string]> = [
    ['valid read-only workflow', workflow()],
    ['quoted globs and comments', workflow({ jobExtra: '    env: { GLOB: "*", PATTERN: "release/*" } # &decoy\n' })],
    [
      'shell-quoted decoys',
      workflow({
        jobBody:
          '  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \'<<: *decoy\' && echo "<<: *decoy" && echo Don\'t &anchor\n',
      }),
    ],
    ['plain scalar punctuation', workflow({ jobExtra: '    env: { PATTERN: feature-*suffix, NOTE: "a: &b" }\n' })],
    [
      'plain scalar continuation lines',
      workflow({ jobExtra: '    name: build\n      &test\n      permissions: write-all\n' }),
    ],
    [
      'multi-line quoted scalar with comment-like closing line',
      workflow({ top: 'permissions: read-all\nenv:\n  NOTE: "first\n    # "\n  OTHER: \'alpha\n    &anchor\n    omega\'' }),
    ],
    [
      'block scalar decoys with indicator orders',
      workflow({
        jobBody:
          '  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |+2\n          !!str decoy\n          %YAML 1.2\n          <<: *decoy\n          &anchor\n          ---\n      - run: |2+\n          <<: *decoy\n      - run: >+2\n          <<: *decoy\n      - run: >2+\n          &anchor\n',
      }),
    ],
    [
      'plain scalar tag-like text and quoted tags stay valid',
      workflow({ jobExtra: '    env: { TAGLIKE: echo ! important, TAGQUOTED: "!!str value", FLOWTAG: "!custom" }\n' }),
    ],
    [
      'implicit flow-sequence plain scalar colon is not a mapping separator',
      workflow({ jobExtra: '    strategy:\n      matrix:\n        value: [foo:!bar]\n' }),
    ],
    [
      'quoted flow scalar items and explicit quoted merge key',
      workflow({
        jobExtra:
          '    env: { "<<": quoted-key, A: "foo \'bar", B: value }\n    strategy:\n      matrix:\n        include: [ "os: &runner", \'a: *b\' ]\n',
      }),
    ],
  ];
  for (const [label, text] of accepted) {
    const state = auditWorkflowText(WORKFLOW_REL, text);
    assert.deepEqual(state.pinIssues, [], `${label}: pins`);
    assert.deepEqual(state.triggerIssues, [], `${label}: triggers`);
    assert.deepEqual(state.yamlIssues, [], `${label}: yaml`);
    assert.deepEqual(auditWorkflowPermissions(WORKFLOW_REL, text), [], `${label}: permissions`);
  }

  const rejected: Array<[string, string, RegExp]> = [
    ['document separator ---', `---\n${workflow()}`, /unsupported YAML document separator/],
    ['document separator ...', `${workflow()}...\n`, /unsupported YAML document separator/],
    [
      'block anchor/alias/merge',
      workflow({ top: 'permissions: read-all\nenv:\n  base: &perms\n    x: 1\n  copy: *perms', jobExtra: '    <<: *perms\n' }),
      /unsupported YAML (merge key|anchor\/alias token)/,
    ],
    [
      'flow merge/anchor',
      workflow({ jobExtra: '    env: { <<: *perms, base: &perms { permissions: write-all } }\n' }),
      /unsupported YAML merge key \(<<:\)/,
    ],
    [
      'explicit block key anchor',
      workflow({ top: 'permissions: read-all\nenv:\n  ? &base FOO\n  : value' }),
      /unsupported YAML anchor\/alias token \(&base\)/,
    ],
    [
      'explicit flow key anchor',
      workflow({ jobExtra: '    env: { ? &flow FOO : value }\n' }),
      /unsupported YAML anchor\/alias token \(&flow\)/,
    ],
    [
      'implicit flow sequence mapping anchors',
      workflow({ jobExtra: '    strategy:\n      matrix:\n        include: [ os: &runner ubuntu-latest, os: *runner ]\n' }),
      /unsupported YAML anchor\/alias token \(&runner\)/,
    ],
    [
      'implicit flow-sequence mapping with tag value',
      workflow({ jobExtra: '    strategy:\n      matrix:\n        include: [os: !!str x]\n' }),
      /unsupported YAML tag \(!!str\)/,
    ],
    [
      'explicit YAML tags in block and flow values',
      workflow({ jobExtra: '    env: { A: !!str value, B: !custom value }\n' }),
      /unsupported YAML tag \(!!str\)/,
    ],
    [
      'explicit YAML tag on block key',
      workflow({ top: 'permissions: read-all\n!!str key: value' }),
      /unsupported YAML tag \(!!str\)/,
    ],
    [
      'YAML directives',
      `%YAML 1.2\n%TAG !e! tag:example.com,2020:\n${workflow()}`,
      /unsupported YAML directive/,
    ],
    [
      'comment-like closing quote hides no anchored job',
      `name: CI\non: [push]\npermissions: read-all\nenv:\n  NOTE: "first\n    # "\njobs:\n  pinned:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${PINNED} # v7.0.1\n  hidden: &job { runs-on: ubuntu-latest, permissions: write-all, steps: [] }\n`,
      /unsupported YAML anchor\/alias token \(&job\)/,
    ],
  ];
  for (const [label, text, pattern] of rejected) {
    const state = auditWorkflowText(WORKFLOW_REL, text);
    assert.ok(state.yamlIssues.length > 0, `${label}: expected yaml issues`);
    assert.match(state.yamlIssues.join('; '), pattern, label);
    assertFail(auditWorkflowPermissions(WORKFLOW_REL, text), pattern, label);
  }

  // Pin and trigger conformance.
  const valid = auditWorkflowText(WORKFLOW_REL, workflow());
  assert.equal(valid.actionUses, 1);
  assert.deepEqual(valid.pinIssues, []);
  assert.deepEqual(valid.triggerIssues, []);

  for (const [label, stepLine, pattern] of [
    ['tag instead of SHA', '- uses: actions/checkout@v4 # v4.4.0', /must be pinned to a 40-hex commit SHA/],
    ['missing version comment', `- uses: actions/checkout@${PINNED}`, /missing version comment/],
    ['docker tag unpinned', '- uses: docker://ghcr.io/example/tool:1.2.3', /docker action must be pinned by digest/],
  ] as const) {
    const text = workflow({ jobExtra: `    steps:\n      ${stepLine}\n` });
    const state = auditWorkflowText(WORKFLOW_REL, text);
    assertFail(state.pinIssues, pattern, label);
  }
  for (const trigger of [
    'on: pull_request_target',
    'on: [push, pull_request_target]',
    'on: { push: {}, pull_request_target: {} }',
    'on:\n  pull_request_target:',
  ]) {
    const state = auditWorkflowText(WORKFLOW_REL, workflow({ trigger }));
    assert.ok(state.triggerIssues.length > 0, `trigger must fail: ${JSON.stringify(trigger)}`);
  }
  const blockDecoy = auditWorkflowText(
    WORKFLOW_REL,
    workflow({
      jobExtra:
        "    steps:\n      - run: |\n          uses: actions/checkout@v4\n          pull_request_target:\n          <<: *decoy\n",
    }),
  );
  assert.deepEqual(blockDecoy.pinIssues, []);
  assert.deepEqual(blockDecoy.triggerIssues, []);
  assert.deepEqual(blockDecoy.yamlIssues, []);
});

test('dependabot audit conformance corpus', () => {
  const valid = `version: 2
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
  const accepted: Array<[string, string]> = [
    ['valid standard', valid],
    ['same-indent sequence', valid.replace(/^  - /gm, '- ').replace(/^    /gm, '  ')],
    [
      'dash-alone entries and quoted values',
      `version: "2"
updates:
  -
    package-ecosystem: 'npm'
    target-branch: "dev"
  -
    package-ecosystem: "github-actions"
    target-branch: 'dev' # comment
`,
    ],
    ['missing directory remains valid', valid.replace(/^    directory: \/$/gm, '')],
    ['comments and quoted globs', valid.replace('version: 2', 'version: 2\n# &anchor *alias <<: *decoy')],
  ];
  for (const [label, text] of accepted) assertPass(auditDependabotConfig(DEPENDABOT_REL, text), label);

  const rejected: Array<[string, string, RegExp]> = [
    ['version 1', valid.replace('version: 2', 'version: 1'), /version must be 2/],
    ['missing version', valid.replace('version: 2\n', ''), /missing version: 2/],
    ['inline updates', 'version: 2\nupdates: []\n', /updates must be a block sequence/],
    ['empty updates', 'version: 2\nupdates:\n# none\n', /updates sequence is empty/],
    ['nested updates mapping', 'version: 2\nupdates:\n  nested:\n    - package-ecosystem: npm\n      target-branch: dev\n', /updates must be a sequence of mappings/],
    ['missing npm', valid.replace(/  - package-ecosystem: npm[\s\S]*?(?=  - package-ecosystem: github-actions)/, ''), /missing dependabot ecosystem npm/],
    ['missing github-actions', valid.replace(/  - package-ecosystem: github-actions[\s\S]*$/, ''), /missing dependabot ecosystem github-actions/],
    ['missing ecosystem field', 'version: 2\nupdates:\n  - directory: /\n    target-branch: dev\n', /updates entry missing package-ecosystem/],
    ['target main', valid.replace('target-branch: dev', 'target-branch: main'), /target-branch must be dev \(got main\)/],
    ['missing target branch', 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n  - package-ecosystem: github-actions\n    target-branch: dev\n', /missing target-branch: dev/],
    ['invalid ecosystem', 'version: 2\nupdates:\n  - package-ecosystem: NPM\n    target-branch: dev\n', /invalid dependabot ecosystem NPM/],
    ['document separator', `${valid}\n---\nsecond: true\n`, /unsupported YAML document separator/],
    ['anchor/alias', `${valid}\nshared: &common\n  target-branch: main\nother: *common\n`, /unsupported YAML anchor\/alias token \(&common\)/],
    ['merge key', `${valid}\nextra:\n  <<: *shared\n`, /unsupported YAML merge key \(<<:\)/],
    ['YAML tag', `${valid}\nextra: !!str value\n`, /unsupported YAML tag \(!!str\)/],
    ['YAML directive', `%TAG !e! tag:example.com,2020:\n${valid}`, /unsupported YAML directive/],
  ];
  for (const [label, text, pattern] of rejected) {
    assertFail(auditDependabotConfig(DEPENDABOT_REL, text), pattern, label);
  }
});
