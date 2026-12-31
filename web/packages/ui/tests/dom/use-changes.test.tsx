// When the page reads the list of changed files: once for each `files` event, as it comes back to the front, and once a
// minute while Changes is open.
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, type Changes, type SessionDetail } from '../../src/api';
import { SLOW_LOOK_MS, useChanges } from '../../src/components/changes/useChanges';
import { Page } from '../../src/lib/page';
import { createPageStore, type PageStore } from '../../src/state/pageStore';
import { initialState, type Connection } from '../../src/state';

const list = (n: number) =>
  ({
    scope: 'task',
    label: '',
    supported: true,
    files: [{ path: `${n}.go`, status: 'modified', additions: n, deletions: 0 }],
  }) as Changes;

/** The answers that the page waits for, in the order in which it asked. */
let asked: { signal?: AbortSignal; answer: (n: number) => Promise<void>; fail: () => Promise<void> }[] = [];
let visible: DocumentVisibilityState = 'visible';
let page: PageStore;
beforeEach(() => {
  page = createPageStore(initialState, { append: () => {}, set: () => {}, delete: () => {} });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-31T00:00:00Z'));
  asked = [];
  visible = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
  vi.spyOn(api, 'changes').mockImplementation(
    (_id, _scope, signal) =>
      new Promise((resolve, reject) => {
        asked.push({
          signal,
          answer: (n) => act(async () => resolve(list(n))),
          fail: () => act(async () => reject(new Error('offline'))),
        });
      }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const look = async (state: DocumentVisibilityState) => {
  visible = state;
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
};
const connection = (status: Connection) => act(async () => page.dispatch({ type: 'connection', status }));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function thread(first: Partial<{ at: string; live: boolean; open: boolean }> = {}) {
  const view = renderHook(
    ({ at, live = false, open = false }: Partial<{ at: string; live: boolean; open: boolean }>) =>
      useChanges({ id: 't1', files_at: at } as SessionDetail, live, open),
    {
      initialProps: first,
      wrapper: ({ children }: { children: ReactNode }) => <Page.Provider value={page}>{children}</Page.Provider>,
    },
  );
  // The answers of a Thread that opens show in one picture (lib/arrive).
  await asked[0].answer(1);
  await wait(1000);
  expect(asked).toHaveLength(1);
  return {
    ...view,
    shown: () => view.result.current.changes?.files[0].path,
    props: async (next: Parameters<typeof view.rerender>[0]) => {
      await act(async () => view.rerender(next));
    },
  };
}

test('one read for each event, one at a time, and what changes during one is read after it', async () => {
  const t = await thread({ at: 'a' });
  expect(t.shown()).toBe('1.go');
  await t.props({ at: 'a', live: true });
  await wait(10 * SLOW_LOOK_MS);
  expect(asked, 'a closed list is not read without an event').toHaveLength(1);
  await t.props({ at: 'b', live: true });
  expect(asked).toHaveLength(2);
  await t.props({ at: 'c', live: true });
  await t.props({ at: 'd', live: true });
  expect(asked, 'the read that runs goes on').toHaveLength(2);
  expect(asked[1].signal?.aborted).toBe(false);
  await asked[1].answer(2);
  expect(t.shown()).toBe('2.go');
  expect(asked, 'and one follows it').toHaveLength(3);
  await asked[2].answer(3);
  expect(t.shown()).toBe('3.go');
  expect(asked).toHaveLength(3);
});

test('a page in the back asks nothing, and once as it comes to the front', async () => {
  const t = await thread({ at: 'a', open: true });
  await look('hidden');
  for (const at of ['b', 'c', 'd']) await t.props({ at, open: true });
  await wait(3 * SLOW_LOOK_MS);
  expect(asked).toHaveLength(1);
  await look('visible');
  expect(asked).toHaveLength(2);
  await asked[1].answer(2);
  expect(t.shown()).toBe('2.go');
  // Closed, it asks only when an event came.
  await t.props({ at: 'd', open: false });
  await look('hidden');
  await look('visible');
  expect(asked).toHaveLength(2);
  await look('hidden');
  await t.props({ at: 'e', open: false });
  await look('visible');
  expect(asked).toHaveLength(3);
});

test('open Changes is never older than a minute', async () => {
  const t = await thread({ at: 'a', open: true });
  // Its list came 100 ms after the start (lib/arrive), 900 ms ago.
  await wait(SLOW_LOOK_MS - 901);
  expect(asked).toHaveLength(1);
  await wait(2);
  expect(asked).toHaveLength(2);
  await wait(5 * SLOW_LOOK_MS);
  expect(asked, 'a slow read is not asked for again').toHaveLength(2);
  await asked[1].answer(2);
  // An event starts the minute again.
  await wait(SLOW_LOOK_MS - 10);
  await t.props({ at: 'b', open: true });
  await asked[2].answer(3);
  await wait(SLOW_LOOK_MS - 10);
  expect(asked).toHaveLength(3);
  await t.props({ at: 'b', open: false });
  await wait(5 * SLOW_LOOK_MS);
  expect(asked).toHaveLength(3);
  await t.props({ at: 'b', open: true });
  await wait(0);
  expect(asked, 'an old list is read as Changes opens').toHaveLength(4);
});

test('Refresh and a revert get a list of now, and no old one replaces it', async () => {
  const t = await thread({ at: 'a', open: true });
  await t.props({ at: 'b', open: true });
  await act(async () => t.result.current.refreshChanges());
  expect(asked).toHaveLength(3);
  expect(asked[1].signal?.aborted).toBe(true);
  await asked[2].answer(3);
  await asked[1].answer(2);
  expect(t.shown()).toBe('3.go');
});

test('open Changes keeps its list under the error of a failed read, and a closed one has none', async () => {
  const t = await thread({ at: 'a', open: true });
  await t.props({ at: 'b', open: true });
  await asked[1].fail();
  expect([t.shown(), t.result.current.changesError]).toEqual(['1.go', 'offline']);
  await t.props({ at: 'c', open: false });
  await asked[2].fail();
  expect([t.shown(), t.result.current.changesError]).toEqual([undefined, 'offline']);
  await t.props({ at: 'd', open: false });
  await asked[3].answer(4);
  expect([t.shown(), t.result.current.changesError]).toEqual(['4.go', null]);
});

test('a read that failed is done again when the connection is back, also with Changes closed', async () => {
  const t = await thread({ at: 'a' });
  await connection('reconnecting');
  await t.props({ at: 'b' });
  await asked[1].fail();
  await connection('connected');
  expect(asked).toHaveLength(3);
  await asked[2].answer(3);
  expect([t.shown(), t.result.current.changesError]).toEqual(['3.go', null]);
  await connection('offline');
  await connection('connected');
  await wait(3 * SLOW_LOOK_MS);
  expect(asked, 'a list without an error needs no other').toHaveLength(3);
});

test('a read that failed is done again a minute later, and as the page comes to the front', async () => {
  const t = await thread({ at: 'a' });
  await t.props({ at: 'b' });
  await asked[1].fail();
  await wait(SLOW_LOOK_MS - 10);
  expect(asked).toHaveLength(2);
  await wait(10);
  await asked[2].fail();
  await look('hidden');
  await look('visible');
  await asked[3].answer(4);
  expect(t.shown()).toBe('4.go');
  await wait(3 * SLOW_LOOK_MS);
  expect(asked).toHaveLength(4);
});

test('with an older service, which sends no event, the start and the end of a turn are the sign', async () => {
  const t = await thread();
  await t.props({ live: true });
  await asked[1].answer(2);
  await t.props({ live: false });
  await asked[2].answer(3);
  expect(t.shown()).toBe('3.go');
});

test('a list that says the same stays the same object, so nothing draws again', async () => {
  const t = await thread({ at: 'a' });
  const before = t.result.current.changes;
  await t.props({ at: 'b' });
  await asked[1].answer(1);
  expect(asked).toHaveLength(2);
  expect(t.result.current.changes).toBe(before);
});

test('a Thread that goes away stops its read', async () => {
  const t = await thread({ at: 'a' });
  await t.props({ at: 'b' });
  t.unmount();
  expect(asked[1].signal?.aborted).toBe(true);
});
