// The equal parts that CI runs the component tests and the browser pack in (web/scripts/parts.ts).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { PLAYWRIGHT_CASE, VITEST_FILE, split, timesIn } from '../../../scripts/parts.ts';

const web = new URL('../../../', import.meta.url);

test('each file is in one part, and the parts take about the same time', () => {
  const seconds: Record<string, number> = { a: 40, b: 30, c: 20, d: 20, e: 10, f: 0 };
  const parts = split(Object.keys(seconds), (f) => seconds[f], 3);
  assert.deepEqual(parts.flat().sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(parts.map((p) => p.reduce((sum, f) => sum + seconds[f], 0)).sort(), [40, 40, 40]);
  // A part that has other work gets less.
  assert.deepEqual(split(['x', 'y'], () => 5, 2, [10])[0], []);
  assert.deepEqual(
    split([], () => 1, 2),
    [[], []],
  );
});

test('the parts of the browser pack are all of its specs, each once', () => {
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/e2e-part.ts', ...args], {
      cwd: web,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split(' ');
  const all = readdirSync(new URL('e2e/', web)).filter((f) => f.endsWith('.spec.ts'));
  const parts = [1, 2, 3, 4, 5, 6].map((n) => run(`${n}/6`));
  assert.deepEqual(parts.flat().sort(), all.map((f) => `e2e/${f}`).sort());
  assert.deepEqual(run('1/1', 'e2e/changes.spec.ts', 'e2e/sign-in.spec.ts').sort(), [
    'e2e/changes.spec.ts',
    'e2e/sign-in.spec.ts',
  ]);
  // Never an empty list: Playwright would then run every spec.
  assert.throws(() => run('2/2', 'e2e/changes.spec.ts'));
  assert.throws(() => run('3/2'));
});

test('the times come from the lines that Vitest and Playwright write', () => {
  const vitest = [
    '2026 \u001b[32m ✓\u001b[39m packages/ui/tests/dom/mcp.test.tsx (9 tests) 6038ms',
    '2026    ✓ a public callback finishes in its own tab 1444ms',
    '2026  ❯ packages/ui/tests/dom/app.test.tsx (12 tests | 1 failed) 2500ms',
  ].join('\n');
  assert.deepEqual(
    [...timesIn([vitest, vitest.replace('6038', '8000')], VITEST_FILE)],
    [
      ['mcp.test.tsx', 6.038],
      ['app.test.tsx', 2.5],
    ],
  );
  const playwright = [
    '2026   ✓   78 [chromium] › e2e/changes.spec.ts:6:1 › files (created and edited) are listed (3.4s)',
    '2026   ✓   79 [chromium] › e2e/changes.spec.ts:64:1 › a linked file counts (600ms)',
    '2026   ✘   80 [chromium] › e2e/sign-in.spec.ts:9:1 › fails first (20.0s)',
    '2026   ✓   81 [chromium] › e2e/sign-in.spec.ts:9:1 › fails first (retry #1) (1.1m)',
  ].join('\n');
  assert.deepEqual(
    [...timesIn([playwright], PLAYWRIGHT_CASE)],
    [
      ['changes.spec.ts', 4],
      ['sign-in.spec.ts', 66],
    ],
  );
});
