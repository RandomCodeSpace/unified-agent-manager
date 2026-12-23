import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPlace, localWorktree, newWorktree, remoteWorktree } from '../src/lib/places.ts';

const project = { id: 'p1', name: 'p', dir: '/p', branch: 'feature', default_branch: 'main' } as never as Parameters<
  typeof newWorktree
>[0];
const remote = { mode: 'worktree', base: 'main', remote: true };
const folder = { mode: 'current' };

test('a new thread starts in a new worktree from the default branch of origin', () => {
  assert.deepEqual(defaultPlace(project, {}), remote);
  // Copilot's worktreeBaseRef: head starts it from what the folder has checked out.
  assert.deepEqual(defaultPlace({ ...project, worktree_from_head: true }, {}), { mode: 'worktree', base: 'feature' });
});

test('it starts in the Project folder where the setting says so, and where there is no remote or no git', () => {
  assert.deepEqual(defaultPlace(project, { threads_in_folder: true }), folder);
  for (const change of [
    { default_branch: undefined },
    { scratch: true },
    { unavailable: ['worktree_remote'] },
    { unavailable: ['worktree'] },
  ])
    assert.deepEqual(defaultPlace({ ...project, ...change } as typeof project, {}), folder, JSON.stringify(change));
});

test('New worktree, picked by hand, is from the folder where origin cannot be used', () => {
  assert.deepEqual(newWorktree(project), remote);
  assert.deepEqual(newWorktree({ ...project, default_branch: undefined }), { mode: 'worktree', base: 'feature' });
  assert.deepEqual(newWorktree({ ...project, branch: undefined, unavailable: ['worktree_remote'] }), {
    mode: 'worktree',
    base: 'HEAD',
  });
});

test("Local is the folder's branch and Remote the default branch of origin, or its copy of the folder's branch", () => {
  assert.deepEqual(localWorktree(project), { mode: 'worktree', base: 'feature' });
  assert.deepEqual(remoteWorktree({ ...project, worktree_from_head: true }), remote);
  assert.deepEqual(remoteWorktree({ ...project, default_branch: undefined }), { ...remote, base: 'feature' });
  assert.deepEqual(remoteWorktree({ ...project, default_branch: undefined, branch: undefined }), {
    mode: 'worktree',
    remote: true,
  });
});
