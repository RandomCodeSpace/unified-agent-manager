import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, uncommittedRefusal } from '../src/api.ts';

const files = [{ path: 'a.go', status: 'modified' }];

test('a refusal over files not committed names them; an older service says only how many', () => {
  const refused = (code: string, body: object) => uncommittedRefusal(new ApiError(409, 'no', { code, ...body }));
  const pending = { git_pending: { uncommitted: 3, unpushed: 1 }, refs: ['a.go'] };
  assert.deepEqual(refused('unsaved_work', { ...pending, uncommitted: { total: 4, files } }), { total: 4, files });
  assert.deepEqual(refused('unsaved_work', pending), { total: 3, files: [] });
  assert.deepEqual(refused('worktree_unsaved', { refs: ['2'], uncommitted: { total: 2, files } }), { total: 2, files });
  assert.deepEqual(refused('worktree_unsaved', { refs: ['2'] }), { total: 2, files: [] });
});

test('another failure is no such refusal', () => {
  for (const e of [
    new ApiError(409, 'busy', { code: 'git_busy' }),
    new ApiError(404, 'gone'),
    new Error('offline'),
    null,
  ])
    assert.equal(uncommittedRefusal(e), null);
});
