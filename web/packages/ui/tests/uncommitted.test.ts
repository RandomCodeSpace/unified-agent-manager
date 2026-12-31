import assert from 'node:assert/strict';
import test from 'node:test';
import { api, ApiError, uncommittedRefusal } from '../src/api.ts';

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

test('an older service names the files in its list of changes', async () => {
  const before = globalThis.fetch;
  const asks = async (first: Response) => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(url);
      if (asked.length === 1) return first;
      return Response.json({ scope: 'workspace', files: [{ ...files[0], additions: 1, deletions: 0 }] });
    }) as typeof fetch;
    return [await api.uncommitted('t1').catch((e: ApiError) => e.status), asked];
  };
  const both = ['/api/sessions/t1/uncommitted', '/api/sessions/t1/changes?scope=workspace'];
  try {
    for (const status of [404, 405])
      assert.deepEqual(await asks(new Response('no such page', { status })), [
        { total: 1, files: [{ ...files[0], old_path: undefined }] },
        both,
      ]);
    assert.deepEqual(await asks(Response.json({ total: 0, files: [] })), [{ total: 0, files: [] }, both.slice(0, 1)]);
    // This service has the page: it does not know the thread.
    const gone = Response.json({ error: 'no such thread', code: 'thread_gone' }, { status: 404 });
    assert.deepEqual(await asks(gone), [404, both.slice(0, 1)]);
  } finally {
    globalThis.fetch = before;
  }
});
