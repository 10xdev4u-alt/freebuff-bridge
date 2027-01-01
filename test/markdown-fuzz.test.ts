import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  diffAppImageReports,
  formatAppImageDiffMarkdown,
  formatAppImageMarkdown,
  type AppImageDiffChange,
  type AppImageDiffReport,
  type AppImageDiffSide,
  type AppImageDiffValue,
  type AppImageInspectReport,
  type AppMarkers,
} from '../src/appimage.js';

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

const MARKER_KEYS: Array<keyof AppMarkers> = [
  'healthzRoute',
  'launchTokenHeader',
  'apiLaunchTokenGuard',
  'orchestratorReadyLine',
  'legacyLaunchIdEnvRead',
  'localMcpBridge',
  'harnessMcpServer',
  'mcpConsentBridge',
  'nativeAcpMarkers',
];

const HOSTILE_FRAGMENTS = [
  // Controls, bidi and zero-width characters.
  '\u0000nul',
  '\u0007bell',
  '\u001b[31mred\u001b[0m',
  '\u007fdel',
  '\u0085nel',
  'bidi\u202etext',
  'lrm\u200ehere',
  'zw\u200bspace',
  'bom\ufeffmark',
  'line\u2028sep',
  'para\u2029sep',
  // Raw HTML/script injection.
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<svg/onload=alert(1)>',
  '</td></tr>',
  '<a href="https://evil.test">link</a>',
  // Markdown and table metacharacters.
  'a|b||c',
  '`code`',
  '*bold*',
  '_italic_',
  '~~strike~~',
  '[label](https://evil.test/x)',
  '![img](x)',
  '# heading',
  '- list',
  '> quote',
  '**strong**',
  '```fence```',
  // Quotes, @/prerelease/email-like values, URLs and www.
  `'single' "double"`,
  'foo@example.com',
  'pkg@1.2.3-beta',
  '@scope/pkg@0.11.0-rc.1',
  'https://evil.test/path?q=1&x=2#frag',
  'http://plain.test',
  'WWW.EVIL.TEST',
  'www.example.test/path',
  // Ampersands/entities and pseudo-schemes.
  '&amp; &lt; &#64; &#124;',
  'javascript:alert(1)',
  // Backslashes, literal open-box marker, and space runs.
  'back\\slash',
  'double\\\\slash',
  'space marker \u2423 here',
  'two  spaces   three',
  '  padded  ',
  'a \\| b',
  // Long strings crossing every sanitizer cap.
  'L'.repeat(700),
  'M'.repeat(2400),
];

function randomHostileString(rand: () => number, maxParts = 4): string {
  const count = 1 + Math.floor(rand() * maxParts);
  let out = '';
  for (let i = 0; i < count; i += 1) {
    out += pick(rand, HOSTILE_FRAGMENTS);
    if (rand() < 0.5) out += pick(rand, [' ', '|', '`', '\n', '\t', '\\', '\u2423', '\u202e', '']);
  }
  return out.slice(0, 4096);
}

function randomHex(rand: () => number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += '0123456789abcdef'[Math.floor(rand() * 16)]!;
  return out;
}

function randomScalar(rand: () => number): unknown {
  switch (Math.floor(rand() * 6)) {
    case 0:
      return null;
    case 1:
      return rand() < 0.5;
    case 2:
      return Math.floor(rand() * 2000) - 500;
    case 3:
      return Math.round(rand() * 1000) / 10;
    default:
      return randomHostileString(rand, 3);
  }
}

function randomBuildInfoValue(rand: () => number, depth = 0): unknown {
  if (depth >= 2) return randomScalar(rand);
  const choice = Math.floor(rand() * 10);
  if (choice < 6) return randomScalar(rand);
  if (choice < 8) {
    return Array.from({ length: 1 + Math.floor(rand() * 3) }, () => randomBuildInfoValue(rand, depth + 1));
  }
  const obj = Object.create(null) as Record<string, unknown>;
  const keys = ['note', 'site', 'contact', 'spaces', 'slashes', 'flag', 'absent', 'count', 'hostile|key', '<b>key</b>', 'k@x', '__proto__'];
  for (let i = 0; i < 1 + Math.floor(rand() * 4); i += 1) obj[pick(rand, keys)] = randomBuildInfoValue(rand, depth + 1);
  return obj;
}

function randomBuildInfoObject(rand: () => number): Record<string, unknown> {
  const obj = Object.create(null) as Record<string, unknown>;
  const keys = ['builtAt', 'commitSha', 'apiOrigin', 'note', 'nested', 'contact', 'slashes', 'spaces', 'hostile|key', 'k@x', '<b>key</b>'];
  for (let i = 0; i < 1 + Math.floor(rand() * 6); i += 1) {
    const key = pick(rand, keys);
    obj[key] =
      key === 'nested'
        ? { inner: randomBuildInfoValue(rand, 1), flag: rand() < 0.5, count: Math.floor(rand() * 10) }
        : randomBuildInfoValue(rand);
  }
  return obj;
}

/** Build a report with hostile strings in every untrusted field and occasional cast enum-like values. */
function makeRawReport(rand: () => number): AppImageInspectReport {
  const markers = {} as AppMarkers;
  for (const key of MARKER_KEYS) markers[key] = rand() < 0.5;
  const kindRoll = rand();
  const kind =
    kindRoll < 0.4
      ? 'appdir'
      : kindRoll < 0.8
        ? 'appimage'
        : (randomHostileString(rand, 2) as unknown as AppImageInspectReport['kind']);
  const resourceCount = rand() < 0.08 ? 105 : Math.floor(rand() * 4);
  const resources: AppImageInspectReport['resources'] = Array.from({ length: resourceCount }, () => {
    const dir = rand() < 0.4;
    const resourceKind =
      rand() < 0.15
        ? (randomHostileString(rand, 1) as unknown as 'dir')
        : dir
          ? 'dir'
          : 'file';
    const resource: AppImageInspectReport['resources'][number] = {
      path: randomHostileString(rand, 2),
      kind: resourceKind,
    };
    if (rand() < 0.7) resource.size = Math.floor(rand() * 1000);
    if (rand() < 0.7) resource.entries = Math.floor(rand() * 50);
    return resource;
  });
  const warnings: AppImageInspectReport['warnings'] = Array.from({ length: Math.floor(rand() * 3) }, () => ({
    level: (rand() < 0.2
      ? randomHostileString(rand, 1)
      : rand() < 0.5
        ? 'warn'
        : 'error') as AppImageInspectReport['warnings'][number]['level'],
    message: randomHostileString(rand, 3),
  }));
  const report: AppImageInspectReport = {
    ok: rand() < 0.7,
    kind,
    source: `/tmp/${randomHostileString(rand, 2)}`,
    identity: {
      ...(rand() < 0.9 ? { name: randomHostileString(rand, 2) } : {}),
      ...(rand() < 0.9 ? { version: randomHostileString(rand, 1) } : {}),
      ...(rand() < 0.8 ? { main: randomHostileString(rand, 2) } : {}),
    },
    hashes: {
      ...(rand() < 0.8 ? { appAsar: rand() < 0.6 ? randomHex(rand, 64) : randomHostileString(rand, 1) } : {}),
      ...(rand() < 0.8 ? { orchestrator: rand() < 0.6 ? randomHex(rand, 64) : randomHostileString(rand, 1) } : {}),
    },
    sizes: {
      ...(rand() < 0.5 ? { appAsar: Math.floor(rand() * 100_000) } : {}),
      ...(rand() < 0.5 ? { orchestrator: Math.floor(rand() * 100_000) } : {}),
    },
    markers,
    ...(rand() < 0.9 ? { buildInfo: randomBuildInfoObject(rand) } : {}),
    resources,
    warnings,
  };
  if (rand() < 0.8) {
    report.desktop = {
      ...(rand() < 0.8 ? { name: randomHostileString(rand, 1) } : {}),
      ...(rand() < 0.8 ? { exec: randomHostileString(rand, 2) } : {}),
      ...(rand() < 0.8 ? { appImageVersion: randomHostileString(rand, 1) } : {}),
    };
  }
  if (kind === 'appimage' || rand() < 0.2) {
    report.appimage = {
      size: Math.floor(rand() * 1_000_000),
      sha256: rand() < 0.7 ? randomHex(rand, 64) : randomHostileString(rand, 1),
      elf: rand() < 0.5,
      appImageMagic: rand() < 0.5,
      ...(rand() < 0.7 ? { runtimeVersion: randomHostileString(rand, 1) } : {}),
    };
  }
  if (rand() < 0.5) report.extractedDir = randomHostileString(rand, 2);
  return report;
}

// eslint-disable-next-line no-control-regex
const CONTROL_OR_BIDI = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2028\u2029\ufeff]/;

function assertSafeMarkdown(markdown: string, label: string): void {
  assert.equal(CONTROL_OR_BIDI.test(markdown), false, `${label}: raw control/bidi/zero-width remains`);
  assert.equal(markdown.includes('\t'), false, `${label}: raw tab remains`);
  assert.equal(markdown.includes('\r'), false, `${label}: raw carriage return remains`);
  assert.doesNotMatch(markdown, /https?:\/\//i, `${label}: raw http(s) URL remains`);
  assert.doesNotMatch(markdown, /\bwww\./i, `${label}: raw www. remains`);
  assert.equal(markdown.includes('@'), false, `${label}: raw @ remains`);
  // Only the static `<wbr>` inside `&#64;<wbr>` (used to break GFM mailto autolinks) may exist.
  const wbrCount = (markdown.match(/<wbr>/g) ?? []).length;
  const entityWbrCount = (markdown.match(/&#64;<wbr>/g) ?? []).length;
  assert.equal(wbrCount, entityWbrCount, `${label}: <wbr> must only appear as part of &#64;<wbr>`);
  const withoutStaticWbr = markdown.replaceAll('&#64;<wbr>', '');
  assert.equal(/[<>]/.test(withoutStaticWbr), false, `${label}: raw angle-bracket HTML/autolink syntax remains`);
  assert.match(markdown, /^## Freebuff AppImage (inspection|diff)\n/);
  assert.ok(markdown.endsWith('\n'), `${label}: output must end with newline`);

  let expectedPipes: number | undefined;
  let tableRows = 0;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('|')) {
      const pipes = (line.match(/\|/g) ?? []).length;
      if (expectedPipes === undefined) expectedPipes = pipes;
      assert.equal(pipes, expectedPipes, `${label}: inconsistent table row: ${line.slice(0, 160)}`);
      tableRows += 1;
    } else {
      expectedPipes = undefined;
    }
  }
  assert.ok(tableRows >= 4, `${label}: expected at least one Markdown table`);
}

function makeFuzzedDiff(rand: () => number, before: AppImageInspectReport, after: AppImageInspectReport): AppImageDiffReport {
  const diff = diffAppImageReports(before, after);
  const hostileBefore: AppImageDiffSide = {
    ...diff.before,
    kind: randomHostileString(rand, 2) as unknown as AppImageDiffSide['kind'],
  };
  const hostileAfter: AppImageDiffSide = {
    ...diff.after,
    kind: randomHostileString(rand, 2) as unknown as AppImageDiffSide['kind'],
  };
  const extraChanges: AppImageDiffChange[] = [
    {
      path: randomHostileString(rand, 2),
      before: randomHostileString(rand, 2),
      after: randomHostileString(rand, 2),
      expected: rand() < 0.5,
    },
    { path: 'buildInfo.typeMix', before: true, after: 'yes', expected: false },
    { path: 'buildInfo.absentMix', before: null, after: '(absent)', expected: false },
    { path: 'buildInfo.spaceMix', before: 'a b', after: 'a\u2423b', expected: false },
    { path: 'buildInfo.slashMix', before: 'x\\y', after: 'x\\\\y', expected: false },
  ];
  return {
    ...diff,
    before: hostileBefore,
    after: hostileAfter,
    changed: true,
    changes: [...diff.changes, ...extraChanges],
    notes: [...diff.notes, randomHostileString(rand, 3)],
    warnings: [
      ...diff.warnings,
      {
        level: randomHostileString(rand, 1) as unknown as AppImageInspectReport['warnings'][number]['level'],
        message: randomHostileString(rand, 3),
      },
    ],
  };
}

test('Markdown fuzz: hostile inspect/diff reports render deterministic safe GFM tables', () => {
  const rand = mulberry32(0x4d2a9f11);
  const cases: Array<{ inspect: AppImageInspectReport; diff: AppImageDiffReport }> = [];
  for (let i = 0; i < 32; i += 1) {
    const before = makeRawReport(rand);
    const after = makeRawReport(rand);
    cases.push({ inspect: before, diff: makeFuzzedDiff(rand, before, after) });
  }

  // Deterministic PRNG: the same seed produces the same reports.
  const replayRand = mulberry32(0x4d2a9f11);
  const replayFirst = makeRawReport(replayRand);
  assert.deepEqual(replayFirst, cases[0]!.inspect, 'fixed seed must reproduce the first report');

  const started = Date.now();
  for (const [index, entry] of cases.entries()) {
    const inspectMd = formatAppImageMarkdown(entry.inspect);
    assert.equal(formatAppImageMarkdown(entry.inspect), inspectMd, `inspect markdown not deterministic for case ${index}`);
    assertSafeMarkdown(inspectMd, `inspect case ${index}`);

    const diffMd = formatAppImageDiffMarkdown(entry.diff);
    assert.equal(formatAppImageDiffMarkdown(entry.diff), diffMd, `diff markdown not deterministic for case ${index}`);
    assertSafeMarkdown(diffMd, `diff case ${index}`);
    assert.match(diffMd, /\| Side \| Source \| Kind \| Identity \| Result \|/);
    assert.match(diffMd, /\| Field \| Before \| After \| Expected \|/);
    assert.match(inspectMd, /\| Field \| Value \|/);
    assert.match(inspectMd, /\| Marker \| Present \|/);
  }
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 300, `Markdown fuzz workload must stay under 300 ms (took ${elapsed} ms)`);

  // Every hostile fragment class appears in at least one generated input.
  const all = HOSTILE_FRAGMENTS.join(' | ');
  const classes: Array<[string, RegExp]> = [
    ['controls', /\u0000|\u001b|\u007f/],
    ['bidi/zero-width', /\u202e|\u200e|\u200b|\ufeff|\u2028/],
    ['raw HTML', /<script>|<img|<svg|<\/td>/i],
    ['pipes', /\|/],
    ['backticks', /`/],
    ['quotes', /['"]/],
    ['@/prerelease email', /foo@example\.com|pkg@1\.2\.3-beta|@scope\/pkg@0\.11\.0-rc\.1/],
    ['http(s) URLs', /https?:\/\//],
    ['www.', /www\./i],
    ['ampersand', /&/],
    ['backslash', /\\/],
    ['literal marker', /\u2423/],
    ['space runs', /  /],
    ['Markdown', /\[label\]|\*bold\*|~~strike~~|```/],
    ['long', /L{700}|M{2400}/],
  ];
  for (const [label, pattern] of classes) {
    assert.match(all, pattern, `hostile generator must cover ${label}`);
  }

  // A report containing every hostile fragment in every field, plus hostile enum-like casts.
  const coverRand = mulberry32(0xc0ffee42);
  const coverBefore = makeRawReport(coverRand);
  const coverAfter = makeRawReport(coverRand);
  coverBefore.source = all;
  coverBefore.kind = 'appimage|X\nY\u202e' as unknown as AppImageInspectReport['kind'];
  coverBefore.identity = { name: all, version: all, main: all };
  coverBefore.desktop = { name: all, exec: all, appImageVersion: all };
  coverBefore.warnings = [{ level: 'error|Z\nW\u202e' as unknown as 'warn', message: all }];
  coverBefore.resources = [
    { path: all, kind: 'file|Q\nR' as unknown as 'file', size: 7 },
    { path: all, kind: 'dir', entries: 3 },
  ];
  coverBefore.buildInfo = Object.assign(Object.create(null) as Record<string, unknown>, {
    all,
    slash: 'x\\y',
    space: 'a b',
    marker: 'a\u2423b',
    [all]: all,
  });
  coverBefore.appimage = { size: 1, sha256: all, elf: true, appImageMagic: false, runtimeVersion: all };
  coverBefore.extractedDir = all;

  const coverInspectMd = formatAppImageMarkdown(coverBefore);
  assertSafeMarkdown(coverInspectMd, 'coverage inspect');
  assert.match(coverInspectMd, /&#124;X Y/);
  const coverDiff = makeFuzzedDiff(coverRand, coverBefore, coverAfter);
  coverDiff.before = { ...coverDiff.before, kind: 'appimage|X\nY' as unknown as AppImageDiffSide['kind'] };
  coverDiff.after = { ...coverDiff.after, kind: 'appdir|A\nB' as unknown as AppImageDiffSide['kind'] };
  coverDiff.notes = [all];
  coverDiff.warnings = [{ level: 'warn|L\nM' as unknown as 'warn', message: all }];
  const coverDiffMd = formatAppImageDiffMarkdown(coverDiff);
  assertSafeMarkdown(coverDiffMd, 'coverage diff');

  // A >100 resource report is capped to 100 rows with a remainder note.
  const manyRand = mulberry32(0x1234abcd);
  const many = makeRawReport(manyRand);
  many.resources = Array.from({ length: 105 }, (_, index) => ({
    path: `res/${index}|<x>`,
    kind: index % 2 === 0 ? 'file' : 'dir',
    size: index,
    entries: index,
  }));
  const manyMd = formatAppImageMarkdown(many);
  assertSafeMarkdown(manyMd, 'many resources');
  assert.match(manyMd, /… and 5 more resources \(see --json\)\./);
});

test('Markdown fuzz: diff cells keep scalar types, spaces, markers and backslashes distinct', () => {
  const side: AppImageDiffSide = {
    source: '/tmp/a',
    kind: 'appdir',
    ok: true,
    identity: { name: 'pkg', version: '1.0.0' },
  };
  const makeDiff = (changes: AppImageDiffChange[]): AppImageDiffReport => ({
    ok: true,
    kind: 'appimage_diff',
    before: side,
    after: side,
    changed: changes.length > 0,
    changes,
    notes: [],
    warnings: [],
  });
  const beforeCell = (value: AppImageDiffValue): string => {
    const md = formatAppImageDiffMarkdown(makeDiff([{ path: 'buildInfo.value', before: value, after: true, expected: false }]));
    const row = md.split('\n').find((line) => line.startsWith('| buildInfo.value |'));
    assert.ok(row, `expected a change row for ${JSON.stringify(value)}`);
    const cells = row.split('|');
    assert.equal(cells.length, 6, `expected 4 table columns for ${JSON.stringify(value)}: ${row}`);
    return cells[2]!.trim();
  };

  const candidates: AppImageDiffValue[] = [
    null,
    true,
    false,
    0,
    1,
    -1.5,
    '(absent)',
    'yes',
    'no',
    '1',
    'true',
    '',
    '&',
    'a&amp;',
    'aamp;',
    'a&b',
    'ab',
    'plain',
    'a b',
    'a  b',
    'a\u2423b',
    'a\\b',
    'a\\\\b',
    'a b\u2423\\ c',
  ];
  const rendered = new Map<string, AppImageDiffValue>();
  for (const value of candidates) {
    const cell = beforeCell(value);
    assert.equal(
      rendered.has(cell),
      false,
      `collision: ${JSON.stringify(rendered.get(cell))} and ${JSON.stringify(value)} both render as ${cell}`,
    );
    rendered.set(cell, value);
  }
  assert.equal(rendered.get('(absent)'), null);
  assert.equal(rendered.get('yes'), true);
  assert.equal(rendered.get('no'), false);
  assert.equal(rendered.get('0'), 0);
  assert.equal(rendered.get('1'), 1);
  assert.equal(rendered.get('-1.5'), -1.5);
  assert.equal(rendered.get('"(absent)"'), '(absent)');
  assert.equal(rendered.get('"yes"'), 'yes');
  assert.equal(rendered.get('""'), '');
  assert.equal(rendered.get('"&amp;"'), '&');
  assert.equal(rendered.get('"a&amp;amp;"'), 'a&amp;');
  assert.equal(rendered.get('"aamp;"'), 'aamp;');
  assert.equal(rendered.get('"a&amp;b"'), 'a&b');
  assert.equal(rendered.get('"ab"'), 'ab');
  assert.equal(rendered.get('"a&#9251;b"'), 'a b');
  assert.equal(rendered.get('"a&#9251;&#9251;b"'), 'a  b');
  assert.equal(rendered.get('"a&#92;␣b"'), 'a\u2423b');
  assert.equal(rendered.get('"a&#92;&#92;b"'), 'a\\b');
  assert.equal(rendered.get('"a&#92;&#92;&#92;&#92;b"'), 'a\\\\b');

  // Randomized distinct strings over the tricky alphabet stay distinct after escaping.
  // No unique prefix is added: sanitization/escaping must preserve the actual content, so
  // distinct raw strings (without leading/trailing whitespace) must yield distinct cells.
  const rand = mulberry32(0x5eedf00d);
  const alphabet = ['a', 'b', ' ', '  ', '\u2423', '\\', '|', '`', '@', '<', '>', ':', '/', '&', 'amp;', ';', 'www.', 'http://'];
  const rawSeen = new Set<string>();
  const cellSeen = new Set<string>();
  let attempts = 0;
  while (rawSeen.size < 60 && attempts < 2000) {
    attempts += 1;
    let value = '';
    const parts = 1 + Math.floor(rand() * 6);
    for (let j = 0; j < parts; j += 1) value += pick(rand, alphabet);
    if (value !== value.trim() || rawSeen.has(value)) continue;
    rawSeen.add(value);
    const cell = beforeCell(value);
    assert.equal(cellSeen.has(cell), false, `randomized collision for ${JSON.stringify(value)} -> ${cell}`);
    cellSeen.add(cell);
    assert.equal(CONTROL_OR_BIDI.test(cell), false, `raw control/bidi in cell for ${JSON.stringify(value)}`);
    assert.equal(cell.includes('@'), false, `raw @ in cell for ${JSON.stringify(value)}`);
    assert.doesNotMatch(cell, /https?:\/\//i, `raw http(s) URL in cell for ${JSON.stringify(value)}`);
    assert.doesNotMatch(cell, /\bwww\./i, `raw www. in cell for ${JSON.stringify(value)}`);
    const withoutStaticWbr = cell.replaceAll('&#64;<wbr>', '');
    assert.equal(/[<>]/.test(withoutStaticWbr), false, `raw angle bracket in cell for ${JSON.stringify(value)}`);
  }
  assert.equal(rawSeen.size, 60, 'expected 60 distinct randomized fuzz strings');
});
