import assert from 'node:assert/strict';
import test from 'node:test';
import { api, errorCode } from '../src/api.ts';
import { revertsMock } from '../src/mock/reverts.ts';

const patch = '--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,1 @@\n-one\n+ONE\n@@ -9,1 +9,1 @@\n-nine\n+NINE\n';
const change = (path: string, more = {}) => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch,
  by: ['t1'],
  ...more,
});
const demo = () => {
  const state = { p1: [change('a.go'), change('b.go'), change('big.log', { large: true })] };
  return { state, ...revertsMock(() => state) };
};

test('the demo undoes two reverts of one file in reverse order, as the service does', () => {
  const { state, revert, undoRevert } = demo();
  const before = structuredClone(state.p1);
  const first = revert('t1', 'p1', { path: 'a.go', hunk: '@@ -1,1 +1,1 @@\n-one\n+ONE\n', undo: true });
  const second = revert('t1', 'p1', { path: 'a.go', undo: true });
  assert.deepEqual([first[0], second[0]], [200, 200]);
  assert.deepEqual(
    state.p1.map((f) => f.path),
    ['b.go', 'big.log'],
  );
  const [one, two] = [first, second].map(([, answer]) => (answer as { undo: string }).undo);
  const refused = undoRevert('t1', one);
  assert.equal(refused[0], 409);
  assert.deepEqual(refused[1], { error: 'Undo the later revert of a.go first.', code: 'undo_changed', refs: ['a.go'] });
  assert.equal(undoRevert('t2', two)[0], 410, 'no other thread undoes it');
  assert.deepEqual([undoRevert('t1', two)[0], undoRevert('t1', one)[0]], [204, 204]);
  assert.deepEqual(state.p1, before);
  assert.equal((undoRevert('t1', one)[1] as { code: string }).code, 'undo_gone');
});

test('the demo refuses a revert without undo where one was promised, and does it after a question', () => {
  const { state, revert } = demo();
  assert.equal((revert('t1', 'p1', { path: 'big.log', undo: true })[1] as { code: string }).code, 'no_undo');
  assert.equal(state.p1.length, 3);
  assert.deepEqual(revert('t1', 'p1', { path: 'big.log' }), [200, { ok: true }]);
  assert.equal(state.p1.length, 2);
});

test('the demo undoes the later revert first, also where both left the same text', () => {
  const { revert, undoRevert, state } = demo();
  const undos = ['a.go', 'a.go'].map((path) => {
    const [, answer] = revert('t1', 'p1', { path, undo: true });
    state.p1.push(change('a.go'));
    return (answer as { undo: string }).undo;
  });
  state.p1.pop();
  assert.equal(undoRevert('t1', undos[0])[0], 409);
  assert.equal(undoRevert('t1', undos[1])[0], 204);
});

test('the client sends that the page offers Undo, and the name of the undo', async () => {
  const sent: { url: string; body: unknown }[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return url.endsWith('/revert')
      ? Response.json({ ok: true, undo: 'u1' })
      : Response.json({ error: 'a.go changed after the revert.', code: 'undo_changed' }, { status: 409 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await api.revertChange('t 1', 'a.go', undefined, 'd1', 'old.go', true), { ok: true, undo: 'u1' });
    await assert.rejects(api.undoRevert('t 1', 'u1'), (e) => errorCode(e) === 'undo_changed');
  } finally {
    globalThis.fetch = before;
  }
  assert.deepEqual(sent, [
    {
      url: '/api/sessions/t%201/changes/revert',
      body: { path: 'a.go', digest: 'd1', old_path: 'old.go', undo: true },
    },
    { url: '/api/sessions/t%201/changes/undo', body: { undo: 'u1' } },
  ]);
});
