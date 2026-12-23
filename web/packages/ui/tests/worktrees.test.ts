import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanedText, worktreeSizeText } from '../src/lib/worktrees.ts';

test('the clean-up says what it removed and how many stay', () => {
  assert.equal(cleanedText({ worktrees: 6, branches: 9, stay: 3 }), 'Removed 6 worktrees and 9 branches. 3 stay.');
  assert.equal(cleanedText({ worktrees: 1, branches: 1, stay: 1 }), 'Removed 1 worktree and 1 branch. 1 stays.');
  assert.equal(cleanedText({ worktrees: 0, branches: 2, stay: 0 }), 'Removed 2 branches.');
  assert.equal(cleanedText({ worktrees: 0, branches: 0, stay: 4 }), 'Nothing merged to remove. 4 stay.');
  assert.equal(cleanedText({ worktrees: 0, branches: 0, stay: 0 }), 'Nothing merged to remove.');
  assert.equal(
    cleanedText({ worktrees: 1, branches: 2, stay: 3, remote: 1 }),
    'Removed 1 worktree and 2 branches. 3 stay. Now deleting 1 branch on origin.',
  );
});

test('a tiny worktree is never 0 MB', () => {
  assert.deepEqual([0, 5, 4096, 1024 ** 2, 3 * 1024 ** 3].map(worktreeSizeText), [
    '0 B',
    '< 1 KB',
    '4 KB',
    '1 MB',
    '3.0 GB',
  ]);
});
