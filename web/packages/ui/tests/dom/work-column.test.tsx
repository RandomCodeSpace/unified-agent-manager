// The work column (DESIGN.md Work column): Todos with open work first and the done rows folded, a row that opens in its
// place, and the page of all todos by message; Agents, Changes and the checks and links, each only when it has
// something; and each section rendering on its own.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, type ReactNode } from 'react';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import * as mockData from '../../src/mock/data';
import {
  api,
  type Changes,
  type ChildEvent,
  type ChildThread,
  type SessionDetail,
  type Subagent,
  type Todo,
  type TodoHistory,
  type TodoView,
  type TurnTiming,
  type TurnEvidence,
} from '../../src/api';
import { SubagentScope } from '../../src/components/Subagents';
import { ChangesSection } from '../../src/components/workColumn/changes';
import { TodosSection, openTodos } from '../../src/components/workColumn/todos';
import { TodosPage } from '../../src/components/workColumn/TodosPage';
import { useCurrentTodos } from '../../src/components/workColumn/useTodos';
import { about } from './about';
import { firstLine, landedAt, openerOf } from './details';
import { openChanges, openMenu, openTask, openWork, wide } from './render';

/** The words of `el`, one space between two. */
const said = (el: Element) => el.textContent.replaceAll(/\s+/g, ' ').replaceAll(' ,', ',').trim();
const start = Date.parse('2026-09-28T12:00:00Z');
const at = (m: number) => new Date(start - m * 60_000).toISOString();
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const timing = {
  id: 'turn',
  user_item_id: 'u1',
  state: 'working',
  started_at: new Date(start).toISOString(),
} as TurnTiming;
/** After the work nothing of it runs any more. */
const atRest = { subagents: [{ id: 'sub-1', name: 'Index page writer', status: 'completed' } as Subagent] };
// The page keeps what is unfolded for each Thread: every test has its own.
let thread = 0;
beforeEach(() => {
  thread++;
  opened.mockClear();
});
const task = (extra: Partial<SessionDetail> = {}) =>
  ({
    id: `t-${thread}`,
    state: 'working',
    items: [],
    interactions: [],
    subagents: [{ id: 'sub-1', name: 'Index page writer', status: 'running' } as Subagent],
    turn_timings: [timing],
    ...extra,
  }) as SessionDetail;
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
const withTodos = (todos: TodoView, extra: Partial<SessionDetail> = {}) =>
  task({ turn_activity: { intent: 'Working on the site', todos }, ...extra });
const unread = () => Promise.reject(new Error('offline'));

function Todos({ session }: Readonly<{ session: SessionDetail }>) {
  const todos = useCurrentTodos(session);
  const working = session.state === 'working';
  return (
    <TodosSection sessionId={session.id} plan={working && !!session.turn_activity?.plan} working={working} {...todos} />
  );
}
type Read = (id: string, signal?: AbortSignal) => Promise<TodoHistory>;
const nothing = () => {};
const opened = vi.fn();
/** `children` with the kept lists and the actions of the thread. */
function inThread(session: SessionDetail, todoHistory: Read, children: ReactNode) {
  return (
    <ApiContext.Provider value={{ ...api, todoHistory }}>
      <SubagentScope
        session={session}
        agents={{}}
        agentSteps={{}}
        snapshotSeq={0}
        onLocate={nothing}
        onJumpToReply={nothing}
        onShow={nothing}
        onOpen={opened}
      >
        {children}
      </SubagentScope>
    </ApiContext.Provider>
  );
}
const draw = (session: SessionDetail, todoHistory: Read = unread) =>
  inThread(session, todoHistory, <Todos session={session} />);
/** The page Todos of the thread, opened at a turn. */
function TodosOf({ session, turn }: Readonly<{ session: SessionDetail; turn?: string }>) {
  const { view, timings, names } = useCurrentTodos(session);
  const opener = useRef<HTMLElement>(null);
  return (
    <TodosPage
      sessionId={session.id}
      todos={{ view, timings, names }}
      working={session.state === 'working'}
      turn={turn}
      onBack={nothing}
      opener={opener}
    />
  );
}
const drawPage = (session: SessionDetail, todoHistory: Read, turn?: string) =>
  inThread(session, todoHistory, <TodosOf session={session} turn={turn} />);
/** The groups of the page, each with its rows. */
const taskWords = (row: HTMLElement) =>
  [within(row).queryByRole('img')?.getAttribute('aria-label'), said(row)].filter(Boolean).join(': ');
const groups = () =>
  within(screen.getByRole('region', { name: 'Todos' }))
    .getAllByRole('region')
    .map((g) => [g.getAttribute('aria-label'), ...within(g).getAllByRole('listitem').map(taskWords)]);
const head = () => screen.getByRole('heading', { level: 3 });
/** The rows of the list in their order, as a screen reader says them. */
const rowNames = () =>
  within(screen.getByRole('list', { name: 'Todos' }))
    .getAllByRole('listitem')
    .map(taskWords);

// happy-dom reports the `finished` promise of a cancelled animation as unhandled; a browser does not.
const cancel = Animation.prototype.cancel;
Animation.prototype.cancel = function (this: Animation) {
  void this.finished.catch(() => {});
  cancel.call(this);
};

/** The Work sheet of a narrow window while it is open, also under a reader; closed, its box stays but is no dialog. */
const workSheet = () => document.querySelector('[role="dialog"][aria-label="Work"]');

test('Todos: the count in the head, the done rows in one, those that run with one mark and strong, then the others with why they wait', async () => {
  const user = userEvent.setup();
  render(draw(withTodos(listOf(rows()))));
  expect(said(head())).toBe('Todos 1 of 4. Show every todo');
  // The rows that run look the same; a blocked one says why under it.
  expect(rowNames()).toEqual([
    '1 done',
    'Running: Build the index page',
    'Running: Build the about page',
    'Waiting: Sign in to the registry No token on this machine',
  ]);
  const fold = screen.getByRole('button', { name: '1 done' });
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Plan the pages')).toBeNull();
  await user.click(fold);
  expect(rowNames()[1]).toMatch(/^Done: Plan the pages/);
});

test('a row that waits for a failed agent names the agent: its reason stands at the agent', () => {
  const failed = { id: 'sub-2', name: 'Registry check', status: 'failed', error: 'No token on this machine\nat login' };
  render(draw(withTodos(listOf(rows()), { subagents: [failed as Subagent] })));
  expect(rowNames().at(-1)).toBe('Waiting: Sign in to the registry Agent failed: Registry check');
  // Two agents failed with the same words: nothing tells which one it waited for.
  const other = { ...failed, id: 'sub-3', name: 'Mirror check' };
  cleanup();
  render(draw(withTodos(listOf(rows()), { subagents: [failed, other] as Subagent[] })));
  expect(rowNames().at(-1)).toBe('Waiting: Sign in to the registry No token on this machine');
});

test('a row that waits for another one names it, and one that a turn left in progress is open again', () => {
  const list = listOf(rows([{}, {}, {}, { note: '', depends_on: ['a', 'c'] }]));
  const { rerender } = render(draw(withTodos(list)));
  expect(screen.getByText('Waits for: Build the about page')).toBeTruthy();
  expect(screen.queryByText('Not finished when the turn ended')).toBeNull();
  const ended = { state: 'completed', turn_timings: [{ ...timing, ended_at: timing.started_at }] } as const;
  rerender(draw(withTodos(list, { ...ended })));
  // Its agent goes on in the background.
  expect(rowNames().slice(1, 3)).toEqual(['Running: Build the index page', 'Not started: Build the about page']);
  expect(screen.getByText('Not finished when the turn ended')).toBeTruthy();
  rerender(draw(withTodos(listOf(rows([{}, {}, { status: 'done' }, { status: 'done' }])), { ...ended })));
  expect(rowNames()).toEqual(['3 done', 'Running: Build the index page']);
  expect(screen.queryByText('Not finished when the turn ended')).toBeNull();
  rerender(draw(withTodos(list, { ...ended, ...atRest })));
  expect(rowNames().slice(1, 3)).toEqual(['Not started: Build the index page', 'Not started: Build the about page']);
  expect(screen.getByText('Not finished when the turn ended')).toBeTruthy();
});

test('the open rows put the row the work is at first, then the others that run', () => {
  expect(openTodos(listOf(rows(), { now: 'c' })).map((t) => t.id)).toEqual(['c', 'b', 'd']);
  expect(openTodos(listOf(rows(), { now: undefined })).map((t) => t.id)).toEqual(['b', 'c', 'd']);
});

test('a row opens in its place: the words of the agent, what it waits for by name, and Escape closes it', async () => {
  const user = userEvent.setup();
  const list = rows([{}, { note: 'One page, with the list.' }, {}, { depends_on: ['b'] }]);
  render(draw(withTodos(listOf(list))));
  const row = screen.getByRole('button', { name: /^Waiting Sign in to the registry/ });
  expect(row.getAttribute('aria-expanded')).toBe('false');
  await user.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByRole('dialog')).toBeNull();
  // The reason is in the open row, said once.
  expect(screen.getAllByText('No token on this machine')).toHaveLength(1);
  const waits = within(screen.getByRole('list', { name: 'Waits for' }));
  await user.click(waits.getByRole('button', { name: /^Running Build the index page$/ }));
  // One row is open at a time.
  expect(row.getAttribute('aria-expanded')).toBe('false');
  const index = screen.getByRole('button', { name: /^Running Build the index page/ });
  expect(index.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('One page, with the list.')).toBeTruthy();
  expect(
    within(screen.getByRole('list', { name: 'Then comes' }))
      .getAllByRole('listitem')
      .map(taskWords),
  ).toEqual(['Waiting: Sign in to the registry']);
  expect(screen.getByRole('button', { name: 'Open its agent Index page writer' })).toBeTruthy();
  await user.click(index);
  await user.click(index);
  await user.keyboard('{Escape}');
  expect(index.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(index);
});

test('a native plan names the list "Plan" while it runs', () => {
  render(
    draw(
      withTodos(listOf(rows()), {
        turn_activity: { plan: true, intent: 'Implementing the plan', todos: listOf(rows()) },
      }),
    ),
  );
  expect(said(head())).toBe('Plan 1 of 4. Show every todo');
});

test('a closed Thread shows the last list uam kept; the page has every todo of the kept lists by message, the ones taken off too', async () => {
  const user = userEvent.setup();
  const t1 = {
    id: 'turn-1',
    user_item_id: 'u1',
    state: 'completed',
    started_at: at(60),
    ended_at: at(50),
    todo: { done: 1, total: 2, pending: 1, open: 1 },
  } as TurnTiming;
  const t2 = {
    id: 'turn-2',
    user_item_id: 'u2',
    state: 'completed',
    started_at: at(40),
    ended_at: at(30),
    todo: { done: 1, total: 3, in_progress: 1, blocked: 1, open: 1 },
  } as TurnTiming;
  const live = listOf(
    [
      { id: 'a', title: 'Plan the pages', status: 'done', changed_at: at(55) },
      { id: 'b', title: 'Build the index page', status: 'in_progress', agent_id: 'sub-1', changed_at: at(35) },
      {
        id: 'd',
        title: 'Sign in to the registry',
        status: 'blocked',
        note: 'No token on this machine',
        changed_at: at(33),
      },
    ],
    { touched: false, now: undefined },
  );
  const history: TodoHistory = {
    live,
    turns: [
      {
        timing_id: 'turn-1',
        ended_at: at(50),
        counts: t1.todo!,
        todos: [
          { id: 'a', title: 'Plan the pages', status: 'done', changed_at: at(55) },
          { id: 'b', title: 'Build the index page', status: 'pending' },
        ],
      },
      {
        timing_id: 'turn-2',
        ended_at: at(30),
        counts: t2.todo!,
        todos: [
          {
            id: 'd',
            title: 'Sign in to the registry',
            status: 'blocked',
            note: 'No token on this machine',
            changed_at: at(33),
          },
          {
            id: 'b',
            title: 'Build the index page',
            status: 'in_progress',
            agent_id: 'sub-1',
            agent: 'Index page writer',
            changed_at: at(35),
          },
          { id: 'c', title: 'Write the README', status: 'done', changed_at: at(34) },
        ],
      },
    ],
  };
  const todoHistory = vi.fn(async () => history);
  const closed = task({
    ...atRest,
    state: 'completed',
    turn_timings: [
      t1,
      t2,
      { id: 'turn-3', user_item_id: 'u3', state: 'completed', started_at: at(20), ended_at: at(10) } as TurnTiming,
    ],
    turn_activity: { todos: { known: false, touched: false, todos: [], counts: {} } },
  });
  const { rerender } = render(draw(closed, todoHistory));
  // With no conversation open the list is not known: the column reads the last one uam kept, once.
  await waitFor(() => expect(said(head())).toBe('Todos 1 of 3. Show every todo'));
  expect(todoHistory).toHaveBeenCalledTimes(1);
  // Idle, no row is the one the work is at.
  expect(screen.queryByRole('img', { name: 'Running' })).toBeNull();
  // The earlier turns: the lists before the last one, on the page.
  const earlier = screen.getByRole('button', { name: /^Earlier turns/ });
  expect(said(earlier)).toBe('Earlier turns 1 list. Show every todo');
  await user.click(earlier);
  expect(opened).toHaveBeenCalledWith({ kind: 'todos' });
  rerender(drawPage(closed, todoHistory));
  // Newest message first; in it what runs or waits, then what is done, then what was taken off.
  await waitFor(() =>
    expect(groups()).toEqual([
      [
        'An earlier message',
        'Waiting: Sign in to the registry No token on this machine',
        `Not started: Write the README Taken off the list`,
      ],
      ['An earlier message', 'Not started: Build the index page', `Done: Plan the pages ${clock(at(55))}`],
    ]),
  );
  const counts = within(screen.getByRole('group', { name: 'Show only' }));
  expect(counts.getAllByRole('button').map(said)).toEqual(['1 waits', '1 to do', '1 done', '1 taken off']);
  await user.click(counts.getByRole('button', { name: '1 taken off' }));
  expect(groups()).toEqual([['An earlier message', 'Not started: Write the README Taken off the list']]);
  await user.click(screen.getByRole('button', { name: /^Not started Write the README/ }));
  expect(screen.getByText(`Done ${clock(at(34))}`)).toBeTruthy();
});

test('while a turn runs, Earlier turns counts every finished turn that changed the list, the last one too', () => {
  const ended = (id: string, m: number) =>
    ({
      id,
      user_item_id: `u-${id}`,
      state: 'completed',
      started_at: at(m),
      ended_at: at(m - 5),
      todo: { done: 1, total: 1 },
    }) as TurnTiming;
  render(draw(withTodos(listOf(rows()), { turn_timings: [ended('turn-1', 40), ended('turn-2', 30), timing] })));
  expect(said(screen.getByRole('button', { name: /^Earlier turns/ }))).toBe('Earlier turns 2 lists. Show every todo');
});

describe('the page Todos', () => {
  const finished = (id: string, m: number, extra: Partial<TurnTiming>) =>
    ({
      id,
      user_item_id: `u-${id}`,
      state: 'completed',
      started_at: at(m),
      ended_at: at(m - 5),
      ...extra,
    }) as TurnTiming;
  const plan = finished('turn-1', 40, { todo: { done: 1, total: 4 } });
  const fix = finished('turn-2', 30, { todo: { done: 1, total: 1 } });
  const [a, b, c, d] = rows();
  const history: TodoHistory = {
    live: null,
    turns: [
      {
        timing_id: 'turn-1',
        ended_at: at(35),
        prompt: 'Make the site\nwith two pages',
        counts: { ...plan.todo, omitted: 2 },
        todos: [{ ...d, note: 'No token here.\nAsk for one.' }, { ...b, status: 'done' }, a],
      },
      { timing_id: 'turn-2', ended_at: at(25), prompt: 'Finish the index', counts: fix.todo!, todos: [b, c] },
    ],
  };
  const idle = (extra: Partial<SessionDetail> = {}) =>
    withTodos(listOf([a, b, c, d]), { ...atRest, state: 'completed', turn_timings: [plan, fix], ...extra });

  test('has the todos below the message that added them, with what a list left out; a todo open again says so', async () => {
    const user = userEvent.setup();
    render(drawPage(idle(), async () => history));
    await waitFor(() =>
      expect(groups()).toEqual([
        ['“Finish the index”', 'Not started: Build the about page'],
        [
          '“Make the site”',
          'Not started: Build the index page Opened again once',
          'Waiting: Sign in to the registry No token on this machine',
          'Done: Plan the pages',
        ],
      ]),
    );
    expect(screen.getByText('2 more not kept')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Not started Build the index page/ }));
    expect(
      screen.getByText(`Opened again once. Done ${clock(at(35))}, in progress since ${clock(at(25))}`),
    ).toBeTruthy();
    expect(screen.getByText(/^As the last turn left it, \d/).textContent).not.toContain('write to the agent');
    expect(await about(user, 'Todos')).toBe('The agent keeps this list. To change it, write to the agent.');
  });

  test('comes into view at the turn that a press asked for: its own group, else the first todo that it changed', async () => {
    const seen: (string | null)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.getAttribute('data-message') ?? this.getAttribute('data-nd-stop'));
    };
    onTestFinished(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));
    const first = render(drawPage(idle(), async () => history, 'turn-1'));
    await waitFor(() => expect(seen).toEqual(['u-turn-1']));
    first.unmount();
    seen.length = 0;
    const last = finished('turn-3', 20, { todo: { done: 1, total: 1 } });
    const again: TodoHistory = {
      ...history,
      turns: [
        ...history.turns,
        { timing_id: 'turn-3', ended_at: at(15), counts: {}, todos: [{ ...c, status: 'done', changed_at: at(16) }] },
      ],
    };
    const session = idle({ turn_timings: [plan, fix, last] });
    session.turn_activity!.todos = listOf([a, b, { ...c, status: 'done', changed_at: at(16) }, d]);
    render(drawPage(session, async () => again, 'turn-3'));
    await waitFor(() => expect(seen).toEqual(['c']));
  });

  test('says when the lists could not be read, with the current list below', async () => {
    render(drawPage(idle(), unread));
    expect((await screen.findByRole('alert')).textContent).toContain('offline');
    expect(groups()).toHaveLength(1);
  });
});

test('each section renders on its own: a frame that changes nothing it shows renders it not again', () => {
  // Each section reads what it shows during its render: a count of those reads is a count of its renders.
  const renders = { todos: 0, changes: 0 };
  const changes = (n: number) =>
    ({
      scope: 'task',
      label: '',
      get supported() {
        renders.changes++;
        return true;
      },
      files: Array.from({ length: n }, (_, i) => ({
        path: `f${i}.go`,
        status: 'modified',
        additions: 1,
        deletions: 0,
      })),
    }) as Changes;
  const open = () => {};
  const names = new Map([['sub-1', 'Index page writer']]);
  // The section reads its kept lists each time that it is drawn.
  const records = {
    id: 't',
    want: '',
    get data() {
      renders.todos++;
      return undefined;
    },
  };
  const frame = (view: TodoView, files: Changes) => (
    <ApiContext.Provider value={{ ...api, todoHistory: unread }}>
      <TodosSection sessionId="t" view={view} plan={false} working records={records} readRecords={open} names={names} />
      <ChangesSection changes={files} onOpen={open} />
    </ApiContext.Provider>
  );
  const listed = changes(1);
  const view = render(frame(listOf(rows()), listed));
  const first = { ...renders };
  expect(first.todos).toBeGreaterThan(0);
  expect(first.changes).toBeGreaterThan(0);
  // A streamed frame rebuilds the list object with the same rows, and Changes is the same read: neither renders.
  view.rerender(frame(listOf(rows()), listed));
  expect(renders).toEqual(first);
  // A row done renders Todos alone.
  view.rerender(frame(listOf(rows([{}, { status: 'done' }])), listed));
  expect(renders.todos).toBeGreaterThan(first.todos);
  expect(renders.changes).toBe(first.changes);
});

test('Changes shows eight files, then the others at a press; the head opens Changes on its first file, a row on that file', async () => {
  const user = userEvent.setup();
  const opened: (string | undefined)[] = [];
  const files = Array.from({ length: 12 }, (_, i) => ({
    path: `src/f${i}.ts`,
    status: 'modified',
    additions: i,
    deletions: i % 2,
  }));
  render(
    <ChangesSection
      changes={{ scope: 'task', label: '', supported: true, files } as Changes}
      onOpen={(path) => opened.push(path)}
    />,
  );
  const section = within(screen.getByRole('region', { name: 'Changes' }));
  const all = section.getByRole('button', { name: /^Changes 12 files 66 added, 6 removed ?\. Show them$/ });
  expect(said(all)).toContain('+66−6');
  const listed = () => section.getAllByRole('listitem').filter((row) => /^f\d+\.ts/.test(said(row)));
  expect(listed()).toHaveLength(8);
  await user.click(section.getByRole('button', { name: /^f3\.ts src\// }));
  await user.click(section.getByRole('button', { name: 'Show 4 more' }));
  expect(listed()).toHaveLength(12);
  await user.click(section.getByRole('button', { name: /^Changes 12 files .*Show them$/ }));
  expect(opened).toEqual(['src/f3.ts', undefined]);
});

test('Agents: failed first with its reason, then the running ones, the finished ones folded; a row opens the agent in its place, the head every agent', async () => {
  wide();
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: /^Agents/ }));
  const head = agents.getByRole('button', { name: /Show every agent$/ });
  expect(said(head)).toBe('Agents 3 running, 1 failed. Show every agent');
  const names = agents.getAllByRole('button', { name: /, (running|failed)$/ }).map(said);
  expect(names).toHaveLength(4);
  for (const [i, name] of [
    /^Run the accessibility linter axe-core is not installed in this project\. .*, failed$/,
    /^Survey templates for missing alt text and labels .*, running$/,
    /^Check contrast of the theme tokens .*, running$/,
    /^Verify store callers .*, running$/,
  ].entries())
    expect(names[i]).toMatch(name);
  expect(agents.getByText('axe-core is not installed in this project.')).toBeTruthy();
  expect(agents.getByRole('button', { name: '1 finished' }).getAttribute('aria-expanded')).toBe('false');
  const row = agents.getByRole('button', { name: /^Verify store callers/ });
  await user.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  await user.click(agents.getByRole('button', { name: 'Open the conversation' }));
  expect(await screen.findByRole('region', { name: /^Transcript of Verify store callers/ })).toBeTruthy();
  await user.click(head);
  const counts = () => document.querySelector<HTMLElement>('.nd-pane-page [aria-label="Show only"]');
  await waitFor(() => expect(counts()?.textContent).toMatch(/failed/));
  // What was open in Work is there again after the page.
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(row.getAttribute('aria-expanded')).toBe('true');
});

test('a background command shows its output, and the count line opens Work over the page at a section on a narrow screen', async () => {
  const { user } = await openTask('t1');
  expect(document.querySelector('[data-work-column]')).toBeNull();
  const work = await openWork(user, 'commands');
  expect(await screen.findByRole('dialog', { name: 'Work' })).toBeTruthy();
  await user.click(work.getByRole('button', { name: /^Repeat the redraw tests .*background command, running$/ }));
  expect(workSheet()).not.toBeNull();
  await user.click(work.getByRole('button', { name: 'Show the output' }));
  // What opens a panel takes the place of Work.
  await waitFor(() => expect(workSheet()).toBeNull());
  const output = await screen.findByRole('dialog', { name: 'Terminal' });
  expect(await within(output).findByRole('heading', { level: 2, name: /Repeat the redraw tests/ })).toBeTruthy();
  await user.click(within(output).getByRole('button', { name: 'Close terminal' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Terminal' })).toBeNull());
  await openChanges(user);
  expect(await screen.findByRole('dialog', { name: 'Changes' })).toBeTruthy();
});

test('over the page a fold and a row keep Work, and what leads into the conversation closes it', async () => {
  const { user } = await openTask('t8');
  const work = await openWork(user, 'todos');
  await screen.findByRole('dialog', { name: 'Work' });
  const agents = within(work.getByRole('region', { name: 'Agents' }));
  await user.click(agents.getByRole('button', { name: '1 finished' }));
  expect(workSheet()).not.toBeNull();
  await user.click(agents.getByRole('button', { name: /, finished$/ }));
  expect(workSheet()).not.toBeNull();
  await user.click(agents.getByRole('button', { name: 'Open the conversation' }));
  expect(await screen.findByRole('group', { name: 'State: Finished' })).toBeTruthy();
  await waitFor(() => expect(workSheet()).toBeNull());
});

test('a subagent that fails is said once in a live region, also while the work column is closed', async () => {
  wide();
  localStorage.setItem('uam.workColumn', 'false');
  const { mock } = await openTask('t8');
  expect(document.querySelector('aside[data-work-column]')).toBeNull();
  const seeded = mockData
    .seed()
    .tasks.find((t) => t.id === 't8')!
    .subagents.find((s) => s.id === 'a1')!;
  const said = 'Subagent Survey templates for missing alt text and labels failed.';
  act(() =>
    mock.broadcast('subagent', { session_id: 't8', subagent: { ...seeded, status: 'failed', error: 'It broke.' } }),
  );
  const region = await screen.findByText(said);
  expect(region.closest('[role="status"]')).not.toBeNull();
  // Another frame about the same subagent says nothing new.
  act(() =>
    mock.broadcast('subagent', { session_id: 't8', subagent: { ...seeded, status: 'failed', error: 'It broke.' } }),
  );
  expect(screen.getAllByText(said)).toHaveLength(1);
});

test('on a narrow window a todo and the page stay in the sheet; what leads into the conversation closes it', async () => {
  const { user } = await openTask('t8');
  const work = await openWork(user, 'todos');
  const sheet = await screen.findByRole('dialog', { name: 'Work' });
  await user.click(work.getByRole('button', { name: /^Waiting Run the accessibility linter/ }));
  // What it waits for opens in its own row.
  await user.click(
    within(work.getByRole('list', { name: 'Waits for' })).getByRole('button', {
      name: /^Not started Install axe-core/,
    }),
  );
  expect(work.getByRole('button', { name: /^Not started Install axe-core/ }).getAttribute('aria-expanded')).toBe(
    'true',
  );
  await user.click(work.getByRole('button', { name: /^Todos .* Show every todo$/ }));
  const page = within(await within(sheet).findByRole('region', { name: 'Todos' }));
  await user.click((await page.findAllByRole('button', { name: /Go to the message$/ }))[0]);
  await waitFor(() => expect(workSheet()).toBeNull());
});

test("a subagent's row in the column is named by its words: its name, what it does or needs, or its error, and no running clock; a finished one is its name and time", async () => {
  wide();
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: 'Agents' }));
  agents.getByRole('button', {
    name: /^Run the accessibility linter axe-core is not installed in this project\. .*, failed$/,
  });
  const running = await agents.findByRole('button', {
    name: /^Survey templates for missing alt text and labels\D+, running$/,
  });
  expect([...running.querySelectorAll('[aria-hidden="true"]')].at(-1)?.textContent).toMatch(/\d+m$/);
  await user.click(agents.getByRole('button', { name: '1 finished' }));
  const finished = agents.getByRole('button', { name: /, finished$/ });
  expect(finished.querySelectorAll('.text-meta')).toHaveLength(0);
});

test('the fold of the ended agents says how each ended', async () => {
  wide();
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  const ended = task.subagents.find((s) => s.status === 'completed')!;
  task.subagents = [...task.subagents, { ...ended, id: 'cut', status: 'cancelled' }];
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: 'Agents' }));
  await user.click(agents.getByRole('button', { name: '1 finished, 1 stopped' }));
  await user.click(agents.getByRole('button', { name: /, finished$/ }));
  await user.click(agents.getByRole('button', { name: 'Open the conversation' }));
  // The one word for its state, in the column and in its view.
  expect(await screen.findByRole('group', { name: 'State: Finished' })).toBeTruthy();
});

test('subagents and commands have a section each, and the head of each opens its page', async () => {
  wide();
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  const command = (id: string, status: 'running' | 'completed') => ({ id, command: `sleep ${id}`, status });
  task.background_tasks = { known: true, tasks: [command('40', 'running'), command('10', 'completed')] };
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: 'Agents' }));
  const commands = within(screen.getByRole('region', { name: 'Commands' }));
  const head = commands.getByRole('button', { name: /Show every command$/ });
  expect(said(head)).toBe('Commands 1 running. Show every command');
  expect(agents.queryByText(/^sleep/)).toBeNull();
  expect(agents.getByRole('button', { name: '1 finished' })).toBeTruthy();
  expect(commands.getByRole('button', { name: '1 finished' })).toBeTruthy();

  await user.click(head);
  const page = within(await screen.findByRole('region', { name: 'Commands' }));
  await waitFor(() => expect(page.getAllByRole('button', { name: /, background command, / })).toHaveLength(2));
  await user.click(page.getByRole('button', { name: 'Search the commands' }));
  await user.keyboard('sleep 10');
  expect(page.getAllByRole('button', { name: /, background command, / }).map(said)).toEqual([
    'sleep 10, background command, finished',
  ]);
  await user.click(page.getByRole('button', { name: 'Back' }));
  await user.click(agents.getByRole('button', { name: /Show every agent$/ }));
  const all = within(await screen.findByRole('region', { name: 'Agents' }));
  expect((await all.findByRole('group', { name: 'Show only' })).textContent).toBe('3 running1 failed1 ended');
});

test('the threads that this one started have a section of their own, with their state; one that waits has its question and Answer', async () => {
  wide();
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't2')!;
  const started = (id: string, name: string, ...events: ChildEvent[]): ChildThread => ({
    id,
    name,
    events: [{ at: at(9), kind: 'started' }, ...events],
  });
  Object.assign(task, { subagents: [], background_tasks: undefined, model: 'gpt-6-luna' });
  task.child_threads = [
    started('done', 'Write the notes', { at: at(5), kind: 'end', end: 'completed' }),
    started('asks', 'Check the installer', { at: at(4), kind: 'ask', ix: 'a', ask: 'Which system?' }),
    started('works', 'Move the port'),
    started('broken', 'Build the site', { at: at(3), kind: 'end', end: 'failed' }),
    started('cut', 'Read the log', { at: at(2), kind: 'end', end: 'owner' }),
  ];
  // The one that asks is in the list too: the page leaves a thread that is not there, and its address goes with it.
  state.tasks.push({ ...state.tasks.find((t) => t.id === 't6')!, id: 'asks', name: 'Check the installer' });
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = await openTask('t2');
  // The sidebar is named "Threads" too: this is the section of the work column.
  const work = within(await screen.findByRole('complementary', { name: 'Work' }));
  const threads = within(await work.findByRole('region', { name: 'Threads' }));
  expect(screen.queryByRole('region', { name: 'Agents' })).toBeNull();
  // The sheet lists no threads, so the head opens nothing.
  expect(said(threads.getByRole('heading', { level: 3 }))).toBe('Threads 2 running');
  expect(threads.queryByRole('button', { name: /Show the/ })).toBeNull();
  const rows = () => threads.getAllByRole('button', { name: /Open it( |$)/ }).map(said);
  expect(rows()).toEqual([
    // A row reads its name, its second line, its time and what a press does.
    expect.stringMatching(/^Check the installer Which system\? .*, thread, Waiting for you\. Open it$/),
    'Build the site Failed 6m. Open it',
    expect.stringMatching(/^Move the port Working .*\. Open it$/),
  ]);
  await user.click(threads.getByRole('button', { name: '1 finished, 1 stopped' }));
  expect(rows()).toContain('Write the notes Completed 4m. Open it');
  expect(rows()).toContain('Read the log Stopped by you 7m. Open it');
  await user.click(threads.getByRole('button', { name: 'Answer in Check the installer' }));
  expect(window.location.hash).toBe('#task=asks');
});

describe('a folder without git', () => {
  const noGit = (evidence: () => Promise<TurnEvidence>) => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't20')!;
    state.projects.find((p) => p.id === task.project_id)!.no_git = 'not_repository';
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    vi.spyOn(api, 'evidence').mockImplementation(evidence);
    onTestFinished(() => vi.restoreAllMocks());
  };
  const claim = { text: 'The tests pass.', verified: false, detail: 'Not verified · no test run in this turn' };
  test.each([
    ['claims only', async () => ({ checks: [], claims: [claim], files: [] }) as TurnEvidence, '1 claim not verified'],
    [
      'edited files only',
      async () => ({ checks: [], claims: [], files: [{ path: 'a.md' }, { path: 'b.md' }] }) as TurnEvidence,
      '2 files edited',
    ],
    ['a failed read', () => Promise.reject(new Error('The service is away.')), 'Evidence not loaded'],
  ])(
    'a finished turn with %s has a row that opens the evidence, and the menu has Evidence',
    async (_name, read, words) => {
      noGit(read as () => Promise<TurnEvidence>);
      wide();
      const { user } = await openTask('t20');
      const row = await screen.findByRole('button', { name: new RegExp(`^${words}.*Show the evidence$`) });
      await user.click(row);
      expect(await screen.findByRole('tabpanel', { name: /^Changes/ })).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Close the panel' }));
      const menu = await openMenu(user, 'Thread actions');
      expect(menu.getByRole('menuitem', { name: 'Evidence' })).toBeTruthy();
    },
  );
});

test('without a current list the last turn that kept one is an earlier turn too', async () => {
  const kept = {
    id: 'turn-1',
    user_item_id: 'u1',
    state: 'completed',
    started_at: at(30),
    ended_at: at(20),
    todo: { done: 1, total: 1 },
  } as TurnTiming;
  const todoHistory = vi.fn(async (): Promise<TodoHistory> => ({
    live: null,
    turns: [{ timing_id: 'turn-1', ended_at: at(20), todos: [rows()[0]], counts: { done: 1, total: 1 } }],
  }));
  render(
    draw(
      task({
        state: 'completed',
        turn_timings: [kept],
        turn_activity: { todos: { known: false, touched: false, todos: [], counts: {} } },
      }),
      todoHistory,
    ),
  );
  // Until UAM has said that it holds no current list, only the head leads to the page.
  expect(said(head())).toBe('Todos 1 of 1. Show every todo');
  expect(screen.queryByRole('button', { name: /^Earlier turns/ })).toBeNull();
  expect(await screen.findByRole('button', { name: /^Earlier turns/ })).toBeTruthy();
});

describe('a failed subagent in the live region', () => {
  const failAt = (seed: ReturnType<typeof mockData.seed>, id: string) =>
    seed.tasks.find((t) => t.id === 't8')!.subagents.find((s) => s.id === id)!;
  test('a background subagent is said by the count line, not by the agents', async () => {
    const state = mockData.seed();
    failAt(state, 'a1').background = true;
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { mock } = await openTask('t8');
    const a1 = failAt(state, 'a1');
    act(() =>
      mock.broadcast('subagent', { session_id: 't8', subagent: { ...a1, status: 'failed', error: 'It broke.' } }),
    );
    // While the turn runs, the count line says it, and so does its live region.
    await waitFor(() =>
      expect(document.querySelector('[data-count-line]')?.textContent).toContain(
        'Survey templates for missing alt text and labels failed',
      ),
    );
    expect(screen.queryByText(/^Subagent .* failed\.$/)).toBeNull();
  });

  test('two failures under the same name are both said', async () => {
    const state = mockData.seed();
    const name = 'Same name';
    for (const id of ['a1', 'a2']) Object.assign(failAt(state, id), { label: name, name });
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { mock } = await openTask('t8');
    const fail = (id: string) =>
      act(() =>
        mock.broadcast('subagent', {
          session_id: 't8',
          subagent: { ...failAt(state, id), status: 'failed', error: 'x' },
        }),
      );
    fail('a1');
    const first = await screen.findByText(`Subagent ${name} failed.`);
    fail('a2');
    // A node of its own: a screen reader hears the second as a change.
    await waitFor(() => expect(screen.getByText(`Subagent ${name} failed.`)).not.toBe(first));
  });
});

describe("the todos link in a turn's details", () => {
  const LINK = 'Todos 3 of 6 done in this turn. Show them';
  const openDetails = async () => {
    const { user } = await openTask('t3');
    await waitFor(() => expect(firstLine()).toBeTruthy());
    await user.click(openerOf(firstLine()));
    return { user, link: await screen.findByRole('button', { name: LINK }) };
  };

  test('opens the page Todos at that turn, in a column that comes with it and goes with it', async () => {
    wide();
    localStorage.setItem('uam.workColumn', 'false');
    const { user, link } = await openDetails();
    expect(said(link)).toBe('Todos 3 of 6');
    expect(document.querySelector('aside[data-work-column]')).toBeNull();
    await user.click(link);
    const page = within(await screen.findByRole('region', { name: 'Todos' }));
    const turn = within(await page.findByRole('region', { name: /^“Add a line to uam doctor/ }));
    expect(turn.getAllByRole('listitem')).toHaveLength(6);
    await user.click(page.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(document.querySelector('aside[data-work-column]')).toBeNull());
    expect(document.activeElement).toBe(link);
  });

  test('fills the window on a narrow one; the message there leads back into the conversation', async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    const { user, link } = await openDetails();
    await user.click(link);
    const sheet = await screen.findByRole('dialog', { name: 'Work' });
    await user.click(
      await within(sheet).findByRole('button', { name: /^“Add a line to uam doctor.*Go to the message$/ }),
    );
    await waitFor(() => expect(workSheet()).toBeNull());
    await waitFor(() => expect(landedAt()).toBe('i1'));
  });
});
