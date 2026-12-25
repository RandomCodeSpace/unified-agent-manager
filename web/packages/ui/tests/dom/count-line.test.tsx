// The count line over the composer (DESIGN.md Count line): the work column's counts while the column is not on
// screen, and what is exceptional about the work (a stop, a paused Autopilot, a retry, ended background work). The
// live step and the turn's clock are in the transcript; the line's live region still says a turn started.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { CountLine, statusLine, type WorkCounts } from '../../src/components/StatusLine';
import { ApiContext } from '../../src/ApiContext';
import { api, type Interaction, type SessionDetail, type Todo, type TodoView, type TurnTiming } from '../../src/api';
import { shownState } from '../../src/lib/tasks';

afterEach(() => vi.useRealTimers());

const start = Date.parse('2026-09-28T12:00:00Z');
const timing = {
  id: 'turn',
  user_item_id: 'u1',
  state: 'working',
  started_at: new Date(start).toISOString(),
} as TurnTiming;
const task = (extra: Partial<SessionDetail> = {}) =>
  ({
    id: 't',
    state: 'working',
    items: [],
    interactions: [],
    subagents: [],
    turn_timings: [timing],
    ...extra,
  }) as SessionDetail;
const objective = {
  id: 1,
  objective: 'Notes',
  status: 'paused' as const,
  turn_count: 6,
  credits_used: 300,
  credit_limit: 300,
};

function draw(
  session: SessionDetail,
  {
    working = session.state === 'working',
    counts = {} as WorkCounts,
    showCounts = true,
    hidden = false,
    jump = false,
    onJump = () => {},
    onOpen = () => {},
  } = {},
) {
  return (
    <ApiContext.Provider value={api}>
      <CountLine
        line={statusLine(session, working, !!session.compacting, true)}
        session={session}
        counts={counts}
        showCounts={showCounts}
        hidden={hidden}
        jump={jump}
        onJump={onJump}
        onOpen={onOpen}
      />
    </ApiContext.Provider>
  );
}

/** What the line says that is exceptional, as a screen reader hears it, or null when it says nothing. */
const said = () => document.querySelector('[data-count-line] .sr-only')?.textContent ?? null;
/** The names of the line's buttons, in order. */
const names = () => screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label'));

test('the counts are plain text buttons, each only for what the column holds, and open the column at their section', () => {
  const onOpen = vi.fn();
  const counts: WorkCounts = {
    todos: { done: 3, total: 6 },
    agents: { running: true, subagents: 3, commands: 1 },
    changes: { files: 4, additions: 96, deletions: 12, known: true },
    links: true,
  };
  const view = render(draw(task(), { counts, onOpen }));
  expect(names()).toEqual([
    'Todos, 3 of 6 done. Show them',
    'Agents, 3 running · 1 command. Show them',
    'Changes, +96 −12, 4 files. Show them',
    'Links. Show the checks and links',
  ]);
  expect(screen.getByRole('button', { name: /^Todos/ }).textContent).toBe('Todos 3 of 6');
  expect(screen.getByRole('button', { name: /^Agents/ }).textContent).toBe('Agents 3');
  expect(screen.getByRole('button', { name: /^Changes/ }).textContent).toBe('Changes +96 −12');
  fireEvent.click(screen.getByRole('button', { name: /^Agents/ }));
  expect(onOpen).toHaveBeenCalledWith('agents', expect.any(HTMLElement));
  // Only what exists: no running agent counts them all, a side with no lines is left out.
  view.rerender(
    draw(task(), {
      counts: {
        agents: { running: false, subagents: 2, commands: 0 },
        changes: { files: 1, additions: 34, deletions: 0, known: true },
      },
    }),
  );
  expect(screen.getByRole('button', { name: /^Agents/ }).textContent).toBe('Agents 2');
  expect(screen.getByRole('button', { name: /^Changes/ }).textContent).toBe('Changes +34');
  // Commands alone are named: no agent runs.
  view.rerender(draw(task(), { counts: { agents: { running: true, subagents: 0, commands: 1 } } }));
  expect(names()).toEqual(['Agents, 1 command running. Show them']);
  expect(screen.getByRole('button', { name: /^Agents/ }).textContent).toBe('Agents 1 command');
  // So are the threads that this one started.
  view.rerender(draw(task(), { counts: { agents: { running: true, subagents: 0, commands: 0, threads: 2 } } }));
  expect(names()).toEqual(['Agents, 2 threads running. Show them']);
  expect(screen.getByRole('button', { name: /^Agents/ }).textContent).toBe('Agents 2 threads');
  // While the column is open it holds the counts: the line repeats none of them.
  view.rerender(draw(task(), { counts, showCounts: false }));
  expect(names()).toEqual([]);
  // Nothing in the line moves: no ring and no breathing dot.
  expect(document.querySelector('[data-spinner], [data-breathing-dot]')).toBeNull();
});

test('a working turn draws no live words or clock: the live step is in the transcript; a retry and background compaction are said', () => {
  const view = render(draw(task({ turn_activity: { intent: 'Building the index page', todos: { known: false } } })));
  expect(said()).toBeNull();
  expect(screen.queryByText('Building the index page')).toBeNull();
  view.rerender(
    draw(
      task({
        compacting_background: true,
        turn_activity: {
          intent: 'Building the index page',
          retry: { count: 1, status: 429, reason: 'rate_limited', at: timing.started_at },
          todos: { known: false },
        },
      }),
    ),
  );
  expect(screen.getByText('Retrying, attempt 2')).toBeTruthy();
  expect(screen.getByText('· HTTP 429 · rate limited')).toBeTruthy();
  expect(screen.getByText('Compacting in background')).toBeTruthy();
  expect(said()).toBe('Retrying, attempt 2: HTTP 429, rate limited. Compacting in background');
});

test("Jump to bottom is an arrow at the line's end on an opaque surface; hidden, the arrow stands alone", () => {
  const onJump = vi.fn();
  const counts: WorkCounts = { todos: { done: 1, total: 2 } };
  const view = render(draw(task(), { counts, jump: true, onJump }));
  expect(names()).toEqual(['Todos, 1 of 2 done. Show them', 'Jump to bottom']);
  const jump = screen.getByRole('button', { name: 'Jump to bottom' });
  expect(jump.className).toMatch(/(^| )bg-raised( |$)/);
  fireEvent.click(jump);
  expect(onJump).toHaveBeenCalledTimes(1);
  // Hidden (editing a message), the counts go with the rest; the arrow stays.
  view.rerender(draw(task(), { counts, jump: true, hidden: true }));
  expect(names()).toEqual(['Jump to bottom']);
});

test('after a stop that was not yours the line says why until the next turn; your own stop is on the turn alone, so no line', () => {
  const view = render(
    draw(
      task({
        state: 'cancelled',
        stop_reason: 'credit_limit',
        execution: { known: true, mode: 'autopilot', objective },
      }),
    ),
  );
  expect(screen.getByText('Stopped: credit limit')).toBeTruthy();
  expect(screen.getByText('Autopilot stopped: credit limit reached')).toBeTruthy();
  expect(said()).toBe('Autopilot stopped: credit limit reached, 300 of 300 credits used, 6 turns');
  view.rerender(
    draw(
      task({
        state: 'completed',
        execution: { known: true, mode: 'autopilot', objective: { ...objective, pause_reason: 'Waiting for a token' } },
      }),
    ),
  );
  expect(said()).toBe('Autopilot paused: Waiting for a token');
  for (const quiet of [
    task({ state: 'cancelled' }),
    task({ state: 'cancelled', stop_reason: 'owner' }),
    task({ state: 'completed' }),
    task({ state: 'cancelled', stop_reason: 'owner', stage: 'settled' }),
  ]) {
    view.rerender(draw(quiet));
    expect(said()).toBeNull();
  }
});

test('the live region speaks a turn start, a retry and a stop, at most one every 5s, never what was already shown', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  // Already working when it mounts: nothing to announce.
  const mounted = render(draw(task()));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  mounted.unmount();

  const view = render(draw(task({ state: 'idle' })));
  view.rerender(draw(task()));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Working');
  // The intent changing is not news.
  view.rerender(draw(task({ turn_activity: { intent: 'Reading', todos: { known: false } } })));
  act(() => vi.advanceTimersByTime(10));
  expect(region()).toBe('Working');
  // A retry waits for the slot.
  view.rerender(
    draw(
      task({
        turn_activity: {
          intent: 'Reading',
          retry: { count: 1, reason: 'rate_limited', at: '2026-09-28T12:00:01Z' },
          todos: { known: false },
        },
      }),
    ),
  );
  act(() => vi.advanceTimersByTime(4000));
  expect(region()).toBe('');
  act(() => vi.advanceTimersByTime(1000));
  expect(region()).toBe('Retrying: rate limited');
  // Back to work after the retry: "Working" is not said twice in a turn.
  view.rerender(draw(task({ turn_activity: { intent: 'Reading', todos: { known: false } } })));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  view.rerender(draw(task({ state: 'cancelled', stop_reason: 'remote' })));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Stopped: remote command');
});

const ask = (extra: Partial<Interaction>): Interaction => ({
  id: 'q1',
  kind: 'question',
  title: 'Question',
  state: 'pending',
  time: new Date(start).toISOString(),
  questions: [
    { id: 'answer', text: 'Which **format** should payouts use?\nThe folder is empty.', multiple: false, custom: true },
  ],
  ...extra,
});
const ended = { ...timing, state: 'completed', ended_at: new Date(start + 9000).toISOString() } as TurnTiming;

test('the live region says once that the turn finished, also when a message was edited after it', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  const done = task({ state: 'completed', turn_timings: [ended] });
  const view = render(draw(task()));
  view.rerender(draw(done));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Finished');
  // Editing a message hides the line; closing the editor is not news.
  view.rerender(draw(done, { hidden: true }));
  view.rerender(draw(task({ state: 'idle', turn_timings: [ended] })));
  expect(region()).toBe('');
  view.rerender(draw(done));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  view.unmount();

  // Finished when it mounts: nothing to announce. A turn that failed is announced by the transcript, and one your Deny ended did not finish.
  const mounted = render(draw(done));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  const turn_timings = [{ ...ended, id: 'next' }];
  for (const other of [{ state: 'failed' as const }, { state: 'completed' as const, denied: 'Write file' }]) {
    mounted.rerender(draw(task({ ...other, turn_timings })));
    act(() => vi.advanceTimersByTime(10_000));
    expect(region()).toBe('');
  }
});

test('a turn that runs again under the same timing says its end again, and a compaction after it does not', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  const done = task({ state: 'completed', turn_timings: [ended] });
  // The new turn's own timing has not come: the last one is still the one that ended.
  const again = task({ turn_timings: [ended] });
  const view = render(draw(task()));
  for (let run = 0; run < 2; run++) {
    view.rerender(draw(done));
    act(() => vi.advanceTimersByTime(0));
    expect(region()).toBe('Finished');
    view.rerender(draw(again));
    act(() => vi.advanceTimersByTime(0));
    expect(region()).toBe('Working');
  }
  view.rerender(draw(done));
  act(() => vi.advanceTimersByTime(0));
  view.rerender(draw(task({ turn_timings: [ended], compacting: true })));
  act(() => vi.advanceTimersByTime(0));
  view.rerender(draw(done));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
});

test('"Working" is said once in a turn: not again as its own timing comes or ends, but for the turn right after it', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const heard: string[] = [];
  const show = (extra: Partial<SessionDetail>) => {
    view.rerender(draw(task(extra)));
    act(() => vi.advanceTimersByTime(10_000));
    const text = screen.getByRole('status').textContent;
    if (text) heard.push(text);
  };
  const second = { ...timing, id: 'second' };
  const secondOver = { ...second, ended_at: ended.ended_at };
  const third = { ...timing, id: 'third' };
  const view = render(draw(task({ state: 'completed', turn_timings: [ended] })));
  // The turn starts while the last timing is still that of the turn before.
  show({ turn_timings: [ended] });
  show({ turn_timings: [ended, second] });
  expect(heard).toEqual(['Working']);
  // Its timing ends a moment before the state does. A queued message then starts the next turn without a pause.
  show({ turn_timings: [ended, secondOver] });
  expect(heard).toEqual(['Working']);
  show({ turn_timings: [ended, secondOver, third] });
  expect(heard).toEqual(['Working', 'Working']);
  // A stop ends it: the next turn is news again.
  show({
    state: 'cancelled',
    stop_reason: 'owner',
    turn_timings: [secondOver, { ...third, ended_at: ended.ended_at }],
  });
  show({ turn_timings: [secondOver, { ...third, ended_at: ended.ended_at }] });
  expect(heard.filter((text) => text === 'Working')).toHaveLength(3);
});

test('a request and the end of the turn do not wait for the slot', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  const view = render(draw(task({ state: 'idle' })));
  view.rerender(draw(task()));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Working');
  act(() => vi.advanceTimersByTime(1000));
  view.rerender(draw(task({ interactions: [ask({})] })));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Needs answer: Which format should payouts use?');
  act(() => vi.advanceTimersByTime(1000));
  view.rerender(draw(task({ state: 'completed', turn_timings: [ended] })));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Finished');
});

test('work that starts after the end is said at once, and again the next time', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  const done = task({ state: 'completed', turn_timings: [ended] });
  const compacting = task({ turn_timings: [ended], compacting: true });
  const view = render(draw(task()));
  view.rerender(draw(done));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Finished');
  for (let run = 0; run < 2; run++) {
    // A second after the turn's end, well inside the 5s: a short compaction would be over before the slot is free.
    act(() => vi.advanceTimersByTime(1000));
    view.rerender(draw(compacting));
    act(() => vi.advanceTimersByTime(0));
    expect(region()).toBe('Compacting the conversation');
    view.rerender(draw(done));
    act(() => vi.advanceTimersByTime(5000));
    expect(region()).toBe('');
  }
});

test('the live region says each request that waits on you once, and none that was there at load', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  const waiting = (interactions: Interaction[], state: SessionDetail['state'] = 'awaiting_answer') =>
    draw(
      task({
        state,
        interactions,
        turn_activity: {
          phase: { kind: 'waiting', by: 'question', since: ended.started_at },
        } as SessionDetail['turn_activity'],
      }),
      { working: false },
    );
  const write = ask({ id: 'p1', kind: 'permission', title: 'Write file', questions: undefined });
  const view = render(draw(task()));
  view.rerender(waiting([ask({})]));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Needs answer: Which format should payouts use?');
  // A permission ranks first.
  view.rerender(waiting([ask({}), write], 'awaiting_permission'));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Needs permission: Write file');
  // Back to the question, then to work: both were said, or never news.
  view.rerender(waiting([ask({})]));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  view.rerender(draw(task()));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  // One that uam answers itself does not wait on you; a plan hides the line, and is said all the same.
  view.rerender(waiting([ask({ id: 'p2', kind: 'permission', title: 'Fetch URL', auto: true })]));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  view.rerender(
    draw(task({ interactions: [ask({ id: 'plan', kind: 'plan_review', title: 'Plan', questions: undefined })] }), {
      hidden: true,
    }),
  );
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Needs answer: Plan ready');
  view.unmount();

  // Two requests and a running turn were there at load: answering them in turn says none of it.
  const loaded = render(waiting([ask({}), write], 'awaiting_permission'));
  loaded.rerender(waiting([ask({})]));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
  loaded.rerender(draw(task()));
  act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBe('');
});

const rows = (extra: Partial<Todo>[] = []): Todo[] =>
  [
    { id: 'a', title: 'Plan the pages', status: 'done' },
    { id: 'b', title: 'Build the index page', status: 'in_progress', agent_id: 'sub-1' },
    { id: 'c', title: 'Build the about page', status: 'in_progress' },
    { id: 'd', title: 'Sign in to the registry', status: 'blocked', note: 'No token on this machine' },
  ].map((row, i) => ({ ...row, ...extra[i] }) as Todo);
const listOf = (todos: Todo[], extra: Partial<TodoView> = {}): TodoView => ({
  known: true,
  touched: true,
  todos,
  counts: {
    total: todos.length,
    done: todos.filter((t) => t.status === 'done').length,
    blocked: todos.filter((t) => t.status === 'blocked').length,
    in_progress: todos.filter((t) => t.status === 'in_progress').length,
    pending: todos.filter((t) => t.status === 'pending').length,
    open: todos.filter((t) => t.status === 'pending' || t.status === 'in_progress').length,
  },
  now: 'b',
  ...extra,
});

test('the live region says a row done or newly blocked, at most one every 5s', () => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  const region = () => screen.getByRole('status').textContent;
  const at = (s: number) => new Date(start + s * 1000).toISOString();
  const withTodos = (todos: TodoView) => task({ turn_activity: { intent: 'Working on the site', todos } });
  const view = render(draw(task({ state: 'idle' })));
  view.rerender(draw(withTodos(listOf(rows(), { touched: false }))));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('Working');
  // Writing the list is not news; a row done is.
  view.rerender(draw(withTodos(listOf(rows()))));
  act(() => vi.advanceTimersByTime(6000));
  expect(region()).toBe('Working');
  view.rerender(draw(withTodos(listOf(rows([{ changed_at: at(7) }])))));
  act(() => vi.advanceTimersByTime(0));
  expect(region()).toBe('1 of 4 done, 2 in progress, 1 blocked');
  // A row blocked right after waits for the slot.
  view.rerender(draw(withTodos(listOf(rows([{ changed_at: at(7) }, {}, {}, { changed_at: at(8) }])))));
  act(() => vi.advanceTimersByTime(4000));
  expect(region()).toBe('');
  act(() => vi.advanceTimersByTime(1000));
  expect(region()).toBe('Blocked: Sign in to the registry');
});

test('the line stays while a subagent outlives the turn', () => {
  for (const state of ['idle', 'completed'] as const) {
    const line = (subagents_running: number) =>
      statusLine(
        task({
          state,
          subagents_running,
          turn_timings: [{ ...timing, ended_at: new Date(start + 9000).toISOString(), state: 'completed' }],
        }),
        shownState({ state, subagents_running }) === 'working',
        false,
      );
    expect(line(0)).toBeNull();
    expect(line(1)).toEqual({
      kind: 'working',
      compacting: false,
      retry: undefined,
    });
  }
});

test('a turn starting says nothing of the last one, and a turn a restart cut off gives the next one nothing of its own', () => {
  const before = {
    id: 'before',
    user_item_id: 'u0',
    state: 'cancelled',
    started_at: new Date(start - 30_000).toISOString(),
    ended_at: new Date(start - 10_000).toISOString(),
  } as TurnTiming;
  const next = { ...timing, user_item_id: undefined, started_at: new Date(start + 19_800).toISOString() };
  expect(statusLine(task({ turn_timings: [before, next] }), true, false)).toEqual({
    kind: 'working',
    compacting: false,
    retry: undefined,
  });
  // The service marks a turn a restart or close cut off unknown, without an end.
  const cut = { ...timing, user_item_id: 'u0', state: 'unknown' } as TurnTiming;
  expect(statusLine(task({ state: 'starting', turn_timings: [cut] }), true, false)).toEqual({
    kind: 'working',
    compacting: false,
  });
  // The page lost its stream and marked the running turn unknown itself: the turn may still run.
  expect(statusLine(task({ turn_timings: [cut] }), true, false, false)?.kind).toBe('working');
});

test('with Fusion turns and no agent the count line says "Agents" without a number, and opens the steps', () => {
  const onOpen = vi.fn();
  render(draw(task(), { counts: { agents: { running: 0, total: 0 } }, onOpen }));
  const agents = screen.getByRole('button', { name: 'Agents. Show the Fusion steps' });
  expect(agents.textContent?.trim()).toBe('Agents');
  fireEvent.click(agents);
  expect(onOpen).toHaveBeenCalledWith('agents', agents);
});
