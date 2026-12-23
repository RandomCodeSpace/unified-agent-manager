// Hide whitespace changes: what of a real diff still shows, and that a part with a Revert undoes just what it shows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPatch, parsePatch, reversePatch, structuredPatch } from 'diff';
import { numberedLines, withoutWhitespace, type DiffHunk } from '../src/components/changes/patch.ts';

const hunksOf = (before: string, after: string) =>
  structuredPatch('f', 'f', before, after, '', '', { context: 3 }).hunks;
const text = (h: DiffHunk) => h.lines.join('\n');
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);
const file = (...lines: string[]) => `${lines.join('\n')}\n`;

test('a line whose white space changed reads as unchanged, and the numbers of the rest stay real', () => {
  const before = file('if (a) {', '  one();', '  two();', '}', ...range(5, 20), 'last');
  const after = file('one();', '  two(); ', '', ...range(5, 20), 'the last');
  const q = withoutWhitespace(hunksOf(before, after));
  assert.equal(q.hides, true);
  assert.deepEqual(q.hunks.map(text), [
    '-if (a) {\n one();\n   two(); \n-}\n+\n line 5\n line 6\n line 7',
    ' line 18\n line 19\n line 20\n-last\n+the last',
  ]);
  assert.deepEqual(
    q.hunks.map((h) => [h.oldStart, h.oldLines, h.newStart, h.newLines]),
    [
      [1, 7, 1, 6],
      [18, 4, 17, 4],
    ],
  );
  // The part with the moved-in calls would undo half of what it shows; the other is a part of the real diff.
  assert.deepEqual([...q.mixed], [q.hunks[0]]);
  assert.deepEqual(q.after.size, 0);
  // A comment goes to the line the file has.
  const at = numberedLines(q.hunks[1]).filter((l) => l.changed);
  assert.deepEqual(at, [
    { side: 'old', line: 21, code: 'last', changed: true },
    { side: 'new', line: 20, code: 'the last', changed: true },
  ]);
});

test('a re-indented block leaves the real changes in it, each a part of its own', () => {
  const block = range(1, 40);
  const now = block.map((l, i) => (i === 19 ? '  other' : `  ${l}`));
  const q = withoutWhitespace(hunksOf(file(...block, 'end'), file(...now, 'the end')));
  assert.deepEqual(q.hunks.map(text), [
    '   line 17\n   line 18\n   line 19\n-line 20\n+  other\n   line 21\n   line 22\n   line 23',
    '   line 38\n   line 39\n   line 40\n-end\n+the end',
  ]);
  assert.deepEqual([...q.mixed], q.hunks);
  // What is between two parts says that it hides something.
  assert.deepEqual([...q.after], q.hunks);
});

test('a file with only whitespace changes has no part left', () => {
  for (const [before, after] of [
    ['a\n  b\n', 'a\n\tb\n'],
    ['a b\r\nc\r\n', 'ab\nc\n'],
    ['a\nb', 'a\nb\n'],
    ['x \nx\n', 'x\nx \n'],
  ]) {
    const q = withoutWhitespace(hunksOf(before, after));
    assert.deepEqual([q.hunks.length, q.hides], [0, true], JSON.stringify([before, after]));
  }
});

test('nothing hidden leaves the diff as it is', () => {
  const real = [
    ...hunksOf('a\nb\n', 'a\nc\n'),
    ...hunksOf('', 'a \n'),
    ...hunksOf('a\n', ''),
    // An added line of white space is an added line, and a space git does not ignore is a change.
    ...hunksOf('a\n', 'a\n   \n'),
    ...hunksOf('a b\n', 'a\u00a0b\n'),
  ];
  const q = withoutWhitespace(real);
  assert.equal(q.hides, false);
  assert.ok(q.hunks.every((h, i) => h === real[i]));
});

test('a part with a Revert undoes the changes it shows and no other', () => {
  // Deterministic edits of a file: lines changed, added, removed, and indented.
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let clean = 0,
    mixed = 0;
  for (let round = 0; round < 300; round++) {
    const was = Array.from({ length: 60 }, () => ['}', 'end', '', `call ${next(9)}`, `  x = ${next(9)}`][next(5)]);
    const now = was.flatMap((l) => {
      const dice = next(24);
      return dice < 3 ? [`  ${l}`] : dice === 3 ? [`new ${next(9)}`] : dice === 4 ? [] : dice === 5 ? [l, 'add'] : [l];
    });
    const [before, after] = [file(...was), file(...now)];
    const q = withoutWhitespace(hunksOf(before, after));
    for (const h of q.hunks) {
      const patch = { oldFileName: 'f', newFileName: 'f', oldHeader: '', newHeader: '', hunks: [h] };
      // The whole of what shows, reversed, fits the file as it is.
      const undone = applyPatch(after, reversePatch(patch), { fuzzFactor: 0 });
      assert.notEqual(undone, false);
      if (q.mixed.has(h)) {
        mixed++;
        continue;
      }
      clean++;
      // Its lines are the old file's lines there.
      const rest = file(
        ...now.slice(0, h.newStart - 1),
        ...was.slice(h.oldStart - 1, h.oldStart - 1 + h.oldLines),
        ...now.slice(h.newStart - 1 + h.newLines),
      );
      assert.equal(undone, rest);
    }
    // What does not show is white space.
    const shown = q.hunks.reduce((all, h) => all + h.lines.filter((l) => /^[-+]/.test(l)).length, 0);
    if (!shown) assert.equal(before.replace(/\s/g, ''), after.replace(/\s/g, ''));
  }
  assert.ok(clean > 100 && mixed > 100, `${clean} ${mixed}`);
});

test('a hunk of a patch text keeps its "No newline" marks', () => {
  const real = parsePatch(
    '--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n-  a\n+a\n b\n-c\n\\ No newline at end of file\n+d\n\\ No newline at end of file\n',
  )[0].hunks;
  const q = withoutWhitespace(real);
  assert.deepEqual(q.hunks.map(text), [' a\n b\n-c\n\\ No newline at end of file\n+d\n\\ No newline at end of file']);
});
