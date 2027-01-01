// The threads in the main pane (ThreadPanes): the one that is left while another is on its way, and one that comes back.
import { act, render } from '@testing-library/react';
import { useEffect, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SessionDetail, SessionSummary } from '../../src/api';
import { useDetailAgent } from '../../src/components/Details';
import { ThreadPanes } from '../../src/components/ThreadPanes';
import { Page } from '../../src/lib/page';
import { RecentTasks } from '../../src/lib/recentTasks';
import { initialState } from '../../src/state';
import { createPageStore } from '../../src/state/pageStore';

const drawn: string[] = [];
const effects: string[] = [];
let fails = '';
function Subagent() {
  useDetailAgent('a1', true);
  return null;
}
vi.mock('../../src/components/Task', () => ({
  Task: function Task({ session: { id, items } }: { session: SessionDetail }) {
    if (fails === id) throw new Error('broken');
    drawn.push(id);
    const [opened, open] = useState(false);
    useEffect(() => {
      effects.push(`${id} comes`);
      return () => void effects.push(`${id} goes`);
    }, [id]);
    return (
      <button data-thread={id} aria-expanded={opened} onClick={() => open(!opened)}>
        {items.map((item) => item.text).join(' ')}
        <Subagent />
      </button>
    );
  },
}));

vi.mock('../../src/components/task/PlainTask', () => ({
  PlainTask: ({ session }: { session: SessionDetail }) => `plain ${session.id}`,
}));

const streams: { url: string; closed: boolean }[] = [];
beforeEach(() => {
  streams.length = drawn.length = effects.length = 0;
  fails = '';
  vi.stubGlobal(
    'EventSource',
    class {
      static readonly CLOSED = 2;
      readonly stream: (typeof streams)[number];
      constructor(url: string) {
        streams.push((this.stream = { url, closed: false }));
      }
      addEventListener() {}
      close() {
        this.stream.closed = true;
      }
    },
  );
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const summary = (id: string) => ({ id, project_id: 'p1', name: id, state: 'completed' }) as unknown as SessionSummary;
const detail = (id: string, text = `words of ${id}`) =>
  ({
    ...summary(id),
    representation: 'compact-v1',
    epoch: 'e1',
    detail_stream: true,
    items: [{ id: `${id}-1`, kind: 'assistant', text }],
    interactions: [],
    subagents: [],
  }) as unknown as SessionDetail;

/** The page with `t1` on screen, as App.tsx has it: it remembers the thread that it leaves. */
function page() {
  const memory = new RecentTasks();
  const store = createPageStore(
    {
      ...initialState,
      loaded: true,
      connection: 'connected',
      sessions: ['t1', 't2'].map(summary),
      selectedId: 't1',
    },
    { append: () => {}, set: () => {}, delete: () => {} },
  );
  const none = () => {};
  const props = {
    memory,
    live: { resetHistory: none, onSessionUpdate: none, onInteractionUpdate: none },
    onAuthLost: none,
    changesRequest: null,
    leading: null,
    agentView: null,
    onSubagent: none,
    focusTask: { current: null },
  } as unknown as ComponentProps<typeof ThreadPanes>;
  render(
    <Page value={store}>
      <ThreadPanes {...props} />
    </Page>,
  );
  let seq = 0;
  const comes = (id: string, text?: string) => {
    act(() => store.dispatch({ type: 'thread', data: { seq: ++seq, session: detail(id, text) } }));
    act(() => vi.runOnlyPendingTimers());
  };
  comes('t1');
  return {
    memory,
    choose: (id: string) =>
      act(() => {
        const { detail: left, detailGeneration: generation, agentSteps } = store.now();
        if (left) memory.remember(left, { generation, agentSteps });
        store.dispatch({ type: 'select', id, cached: memory.get(id) });
      }),
    comes,
  };
}
const inPage = () => [...document.querySelectorAll<HTMLElement>('[data-thread]')];

test('a thread that is left is drawn no more, and ends as the other one comes', () => {
  const { choose, comes } = page();
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({ closed: false, url: expect.stringContaining('a1') });
  drawn.length = 0;
  choose('t2');
  expect(inPage().map((el) => el.dataset.thread)).toEqual(['t1']);
  expect(drawn).toEqual([]);
  expect(streams).toHaveLength(1);
  comes('t2');
  expect(inPage().map((el) => el.dataset.thread)).toEqual(['t2']);
  expect(new Set(drawn)).toEqual(new Set(['t2']));
  expect(effects).toEqual(['t1 comes', 't1 goes', 't2 comes']);
  expect(streams[0].closed).toBe(true);
});

test('a thread that comes back is there at once as it was, and its answer draws only what is new', () => {
  const { choose, comes } = page();
  const [first] = inPage();
  act(() => first.click());
  choose('t2');
  comes('t2');
  drawn.length = 0;
  choose('t1');
  expect(inPage()).toEqual([first]);
  expect(first.getAttribute('aria-expanded')).toBe('true');
  expect(effects.at(-1)).toBe('t1 comes');
  comes('t1');
  expect(drawn).toEqual([]);
  choose('t2');
  choose('t1');
  comes('t1', 'other words');
  expect(inPage()).toEqual([first]);
  expect(first.textContent).toBe('other words');
  expect(drawn).toEqual(['t1']);
});

test('a thread that the page forgot does not stay ready', () => {
  const { memory, choose, comes } = page();
  const [first] = inPage();
  choose('t2');
  comes('t2');
  memory.remove('t1');
  choose('t3');
  comes('t3');
  choose('t1');
  comes('t1');
  expect(inPage()).toHaveLength(1);
  expect(inPage()[0]).not.toBe(first);
});

test('a thread that cannot be shown fails alone, and is tried again at the next visit', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { choose, comes } = page();
  const [first] = inPage();
  choose('t2');
  fails = 't2';
  comes('t2');
  await act(() => vi.dynamicImportSettled());
  // The whole thread as plain text; its own test is undrawn.test.tsx.
  expect(document.body.textContent).toContain('plain t2');
  choose('t1');
  expect(inPage()).toEqual([first]);
  expect(document.body.textContent).not.toContain('plain t2');
  fails = '';
  comes('t1');
  choose('t2');
  comes('t2');
  expect(inPage().map((el) => el.dataset.thread)).toEqual(['t2']);
});
