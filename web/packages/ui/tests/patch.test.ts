// The rows of a diff come in slices: a slice reads the lines near it and says what the whole hunk would.
import assert from 'node:assert/strict';
import test from 'node:test';
import { changedWords, numbersAt, type DiffHunk } from '../src/components/changes/patch.ts';

/** A hunk whose signs are `signs`, each line with a word of its own. */
const hunk = (signs: string): DiffHunk => ({
  oldStart: 11,
  newStart: 21,
  oldLines: [...signs].filter((s) => s === '-' || s === ' ').length,
  newLines: [...signs].filter((s) => s === '+' || s === ' ').length,
  lines: [...signs].map((sign, i) => `${sign}same words ${i}`),
});
const shapes = [
  '  --++  -+-+ \\-+  ',
  `${'-'.repeat(12)}${'+'.repeat(9)} ${'+'.repeat(7)}-+`,
  // Runs too long to compare, on each side.
  ` ${'-'.repeat(45)}${'+'.repeat(3)} -+`,
  `-${'+'.repeat(60)}-+`,
  `${'-'.repeat(40)}${'+'.repeat(40)}`,
];

test('the changed words of a slice are those of the whole hunk', () => {
  for (const signs of shapes) {
    const h = hunk(signs);
    const whole = changedWords(h, 0, h.lines.length);
    for (let from = 0; from < h.lines.length; from++)
      for (const to of [from + 1, from + 5, from + 50]) {
        const part = changedWords(h, from, to);
        for (let i = from; i < Math.min(to, h.lines.length); i++)
          assert.deepEqual(part.get(i), whole.get(i), `${signs} [${from}, ${to}) line ${i}`);
      }
  }
});

test('a slice deep in a long hunk reads only the lines near it', () => {
  const read = new Set<number>();
  const h = hunk('-+ '.repeat(600));
  h.lines = new Proxy(h.lines, {
    get: (lines, key) => {
      if (typeof key === 'string' && /^\d+$/.test(key)) read.add(Number(key));
      return Reflect.get(lines, key) as unknown;
    },
  });
  changedWords(h, 1500, 1550);
  assert.ok(Math.min(...read) >= 1498 && Math.max(...read) <= 1552, `${Math.min(...read)} to ${Math.max(...read)}`);
});

test('the numbers at a line count the lines before it', () => {
  const h = hunk('  --++\\ -+ ');
  let [old, now] = [11, 21];
  for (const [i, line] of h.lines.entries()) {
    assert.deepEqual(numbersAt(h, i), [old, now]);
    if (line[0] === ' ' || line[0] === '-') old++;
    if (line[0] === ' ' || line[0] === '+') now++;
  }
});
