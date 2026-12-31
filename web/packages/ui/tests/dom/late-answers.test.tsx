// Answers of the service that come late: one that waits as a thread opens (lib/arrive.ts) never goes over a newer one.
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ApiClient, Changes, GitLabPipelineState, SessionDetail, TodoHistory } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { useGitLabOrigin } from '../../src/components/GitLabStrip';
import { useTaskSidePanels } from '../../src/components/task/TaskSidePanels';
import { useTodoRecords } from '../../src/components/workColumn/useTodos';
import { threadOpened } from '../../src/lib/arrive';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  // What still waits goes with its test.
  act(() => void vi.runOnlyPendingTimers());
  vi.useRealTimers();
});
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A read of the service: each call waits until the test answers it. */
function held<T>() {
  const answers: ((value: T) => void)[] = [];
  const read = vi.fn(() => new Promise<T>((resolve) => answers.push(resolve)));
  return { read, answer: (n: number, value: T) => act(async () => answers[n](value)) };
}
const around = (api: Partial<Record<keyof ApiClient, unknown>>) => {
  const client = api as unknown as ApiClient;
  const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => (
    <ApiContext.Provider value={client}>{children}</ApiContext.Provider>
  );
  return { wrapper };
};

test('GitLab: a pipeline that waits does not go over the next one, nor over a Refresh', async () => {
  const { read, answer } = held<GitLabPipelineState>();
  const pipeline = (status: string) => ({ supported: true, pipeline: { status } }) as unknown as GitLabPipelineState;
  threadOpened();
  const { result, rerender } = renderHook(({ version }) => useGitLabOrigin('t1', false, version), {
    ...around({ gitlabPipeline: read }),
    initialProps: { version: 0 },
  });
  await answer(0, pipeline('running'));
  rerender({ version: 1 });
  await pass(150);
  expect(result.current[0]).toBeUndefined();
  await pass(800);
  await answer(1, pipeline('failed'));
  act(() => result.current[1](pipeline('success')));
  await pass(200);
  expect(result.current[0]).toEqual(pipeline('success'));
});

test('GitLab: a turn that starts while the first answer waits reads it again', async () => {
  const { read, answer } = held<GitLabPipelineState>();
  const state = { supported: true } as unknown as GitLabPipelineState;
  threadOpened();
  const { result, rerender } = renderHook(({ working }) => useGitLabOrigin('t1', working), {
    ...around({ gitlabPipeline: read }),
    initialProps: { working: false },
  });
  await answer(0, state);
  rerender({ working: true });
  expect(read).toHaveBeenCalledTimes(2);
  await answer(1, state);
  await pass(150);
  expect(result.current[0]).toEqual(state);
});

test('todos: the lists of the turn before do not put the newest back to loading', async () => {
  const { read, answer } = held<TodoHistory>();
  const lists = (n: number) => ({ turns: Array(n) }) as unknown as TodoHistory;
  threadOpened();
  const { result, rerender } = renderHook(({ want }) => useTodoRecords('t1', want), {
    ...around({ todoHistory: read }),
    initialProps: { want: '1' },
  });
  await pass(950);
  await answer(0, lists(1));
  rerender({ want: '2' });
  await pass(60);
  await answer(1, lists(2));
  await pass(200);
  expect(result.current.kept?.data).toEqual(lists(2));
  expect(result.current.reading).toBe(false);
});

test('changes: the open sheet waits with its own read until the first list is on the page', async () => {
  const { read, answer } = held<Changes>();
  const list = { supported: true, files: [] } as unknown as Changes;
  const session = { id: 't1', items: [], turn_timings: [] } as unknown as SessionDetail;
  const scrollerRef = { current: null };
  const onCover = () => {};
  threadOpened();
  const { result } = renderHook(
    () =>
      useTaskSidePanels({
        session,
        live: false,
        liveItems: session.items,
        active: true,
        expanded: false,
        onCover,
        sidePanelInline: true,
        scrollerRef,
      }),
    around({ changes: read }),
  );
  await answer(0, list);
  expect(result.current.changes).toBeNull();
  expect(result.current.isDefaultPending()).toBe(true);
  await pass(150);
  expect(result.current.changes).toBe(list);
  expect(result.current.isDefaultPending()).toBe(false);
});
