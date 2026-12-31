// The work column (DESIGN.md Work column): Todos with open work first and the done rows and earlier turns folded, the
// rows opening the list's reader on their detail; Agents, Changes and the checks and links, each only when it has
// something; and each section rendering on its own.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
import { ChangesSection } from '../../src/components/workColumn/changes';
import { TodosSection, openTodos } from '../../src/components/workColumn/todos';
import { useCurrentTodos } from '../../src/components/workColumn/useTodos';
import { openChanges, openMenu, openTask, openWork, wide } from './render';

/** The words of `el`, one space between two. */
const said = (el: Element) => el.textContent.replaceAll(/\s+/g, ' ').trim();
const start = Date.parse('2026-09-28T12:00:00Z');
const at = (m: number) => new Date(start - m * 60_000).toISOString();
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const timing = {
  id: 'turn',
  user_item_id: 'u1',
  state: 'working',
  started_at: new Date(start).toISOString(),
} as TurnTiming;
// The page keeps what is unfolded for each Thread: every test has its own.
let thread = 0;
beforeEach(() => void thread++);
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
function draw(
  session: SessionDetail,
  todoHistory: (id: string, signal?: AbortSignal) => Promise<TodoHistory> = unread,
) {
  return (
    <ApiContext.Provider value={{ ...api, todoHistory }}>
      <Todos session={session} />
    </ApiContext.Provider>
  );
}
const head = () => screen.getByRole('heading', { level: 3 });
const rowNames = () =>
  screen.getAllByRole('button', { name: /Show its detail/ }).map((b) => b.querySelector('.nd-row-title')!.textContent);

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
  expect(said(head())).toBe('Todos 1 of 4');
  expect(rowNames()).toEqual(['Build the index page', 'Build the about page', 'Sign in to the registry']);
  const now = screen.getByRole('button', {
    name: /^Build the index page ?, now, by Index page writer\. Show its detail$/,
  });
  expect(now.hasAttribute('data-now')).toBe(true);
  // Two rows that run look the same.
  for (const row of [now, screen.getByRole('button', { name: /^Build the about page ?, in progress\. Show/ })]) {
    expect(row.querySelector('.font-semibold')).toBeTruthy();
    expect(row.closest('.nd-row')!.querySelectorAll('[data-working]')).toHaveLength(1);
  }
  // A blocked row says why under it, quietly.
  expect(
    within(screen.getByRole('button', { name: /^Sign in to the registry/ })).getByText('No token on this machine'),
  ).toBeTruthy();
  const fold = screen.getByRole('button', { name: '1 done' });
  expect(fold.closest('.nd-row')?.getAttribute('data-look')).toBe('quiet');
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  // It is before the rows that run.
  expect(fold.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText('Plan the pages')).toBeNull();
  await user.click(fold);
  expect(screen.getByText('Plan the pages')).toBeTruthy();
});

test('a row that waits for another one names it, and one that a turn left in progress is open again', () => {
  const list = listOf(rows([{}, {}, {}, { note: '', depends_on: ['a', 'c'] }]));
  const { rerender } = render(draw(withTodos(list)));
  expect(screen.getByText('Waits for: Build the about page')).toBeTruthy();
  expect(screen.queryByText('Not finished when the turn ended')).toBeNull();
  rerender(draw(withTodos(list, { state: 'completed', turn_timings: [{ ...timing, ended_at: timing.started_at }] })));
  expect(document.querySelector('[data-working]')).toBeNull();
  expect(screen.getByText('Not finished when the turn ended')).toBeTruthy();
});

test('the open rows put the row the work is at first, then the others that run', () => {
  expect(openTodos(listOf(rows(), { now: 'c' })).map((t) => t.id)).toEqual(['c', 'b', 'd']);
  expect(openTodos(listOf(rows(), { now: undefined })).map((t) => t.id)).toEqual(['b', 'c', 'd']);
});

test('a row opens the list in a reader beside it with its detail open: sections by state, read only; Esc gives focus back', async () => {
  const user = userEvent.setup();
  render(draw(withTodos(listOf(rows()))));
  const row = screen.getByRole('button', { name: /^Sign in to the registry/ });
  expect(row.getAttribute('aria-haspopup')).toBe('dialog');
  await user.click(row);
  const reader = await screen.findByRole('dialog', { name: 'Todos' });
  expect(within(reader).getByRole('heading', { name: 'Todos' })).toBeTruthy();
  await waitFor(() => expect(reader.contains(document.activeElement)).toBe(true));
  // The meter and count stand beside the title on one line; the key hint and read-only note stand in the foot.
  const head = within(reader).getByRole('heading', { name: 'Todos' }).parentElement!;
  expect(within(head).getByText('1 done').parentElement!.textContent).toBe('1 done of 4');
  expect(head.querySelector('[data-todo-meter]')).toBeTruthy();
  expect(within(reader).getByText('Esc')).toBeTruthy();
  expect(within(reader).getByText('Read only · to change it, ask in the chat')).toBeTruthy();
  expect(
    within(reader)
      .getAllByRole('region')
      .map((r) => r.getAttribute('aria-label')),
  ).toEqual(['In progress', 'Blocked', 'Done']);
  // The row that opened it shows its detail without a raised card box: its description, then when it was added.
  const detail = within(reader).getByRole('button', { name: /^Sign in to the registry/ });
  expect(detail.getAttribute('aria-expanded')).toBe('true');
  expect(detail.closest('li')!.querySelector('dl')).toBeTruthy();
  expect(detail.closest('li')!.querySelector('.nd-card')).toBeNull();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(row);
});

test('a native plan names the list "Plan" while it runs', async () => {
  const user = userEvent.setup();
  render(
    draw(
      withTodos(listOf(rows()), {
        turn_activity: { plan: true, intent: 'Implementing the plan', todos: listOf(rows()) },
      }),
    ),
  );
  expect(said(head())).toBe('Plan 1 of 4');
  await user.click(screen.getByRole('button', { name: /^Build the about page/ }));
  expect(
    within(await screen.findByRole('dialog', { name: 'Plan' })).getByRole('heading', { name: 'Plan' }),
  ).toBeTruthy();
});

test('a phone gets the reader as a sheet, modal, with a close button and no key hints', async () => {
  wide(390, 844);
  const user = userEvent.setup();
  render(draw(withTodos(listOf(rows()))));
  await user.click(screen.getByRole('button', { name: /^Build the about page/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Todos' });
  // Modal: the page behind is out of a screen reader's reach, and the focus is in the sheet.
  expect(screen.queryAllByRole('heading', { level: 3 }).filter((h) => !sheet.contains(h))).toEqual([]);
  await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
  expect(within(sheet).queryByText('Esc')).toBeNull();
  await user.click(within(sheet).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a closed Thread shows the last list uam kept; History, among the earlier turns, opens the ledger: every row with its stamp, the removed ones marked', async () => {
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
    state: 'completed',
    turn_timings: [
      t1,
      t2,
      { id: 'turn-3', user_item_id: 'u3', state: 'completed', started_at: at(20), ended_at: at(10) } as TurnTiming,
    ],
    turn_activity: { todos: { known: false, touched: false, todos: [], counts: {} } },
  });
  render(draw(closed, todoHistory));
  // With no conversation open the list is not known: the column reads the last one uam kept, once.
  await waitFor(() => expect(said(head())).toBe('Todos 1 of 3'));
  expect(todoHistory).toHaveBeenCalledTimes(1);
  // Idle, no row is the one the work is at.
  expect(screen.queryByRole('button', { name: /, now/ })).toBeNull();
  // The earlier turns: the lists before the last one, folded.
  const earlier = screen.getByRole('button', { name: /^Earlier turns/ });
  expect(said(earlier)).toBe('Earlier turns 1 list');
  await user.click(earlier);
  expect(said(screen.getByRole('button', { name: /^Turn at / }))).toBe(`${clock(at(60))} 1 of 2`);
  const ledger = screen.getByRole('button', {
    name: 'Todo history: 2 turns changed the list. Show the history',
  });
  await user.click(ledger);
  const reader = await screen.findByRole('dialog', { name: 'Todo history' });
  expect(todoHistory).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(within(reader).getByText('4 rows · 2 turns')).toBeTruthy());
  expect(document.getElementById(reader.getAttribute('aria-describedby')!)?.textContent).toContain(
    'Every row the agents kept',
  );
  // The parts of a row stand apart, so a space can come before a comma.
  expect(
    within(reader)
      .getAllByRole('listitem')
      .map((row) => said(row).replaceAll(' ,', ',')),
  ).toEqual([
    `Sign in to the registryNo token on this machineblocked ${clock(at(33))} · turn 2, Blocked`,
    `Write the READMEdone ${clock(at(34))} · turn 2 · removed from the list since, Done`,
    `Build the index pagein progress since ${clock(at(35))} · turn 2, by Index page writer, In progress`,
    `Plan the pagesdone ${clock(at(55))} · turn 1, Done`,
  ]);
  expect(within(reader).getByText('Kept by UAM when each turn ended')).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(ledger);
});

test('while a turn runs, Earlier turns lists every finished turn that changed the list, the last one too', async () => {
  const user = userEvent.setup();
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
  const fold = screen.getByRole('button', { name: /^Earlier turns/ });
  expect(said(fold)).toBe('Earlier turns 2 lists');
  await user.click(fold);
  // Without its prompt a turn is known by its time.
  expect(screen.getAllByRole('button', { name: /^Turn at / }).map(said)).toEqual([
    `${clock(at(30))} 1 of 1`,
    `${clock(at(40))} 1 of 1`,
  ]);
});

/** The rows of the earlier turn unfolded in the column. */
const keptRows = () =>
  within(screen.getByRole('list', { name: 'Todos as this turn left them' }))
    .getAllByRole('listitem')
    .map(said);

describe('an earlier turn', () => {
  const finished = (id: string, m: number, extra: Partial<TurnTiming>) =>
    ({
      id,
      user_item_id: `u-${id}`,
      state: 'completed',
      started_at: at(m),
      ended_at: at(m - 5),
      ...extra,
    }) as TurnTiming;
  const plan = finished('turn-1', 40, { todo: { done: 1, total: 4, blocked: 1, in_progress: 1, pending: 1, open: 2 } });
  const fix = finished('turn-2', 30, { todo: { done: 1, total: 1 } });
  const history: TodoHistory = {
    live: null,
    turns: [
      {
        timing_id: 'turn-1',
        ended_at: at(35),
        prompt: 'Make the site\nwith two pages',
        counts: plan.todo!,
        todos: [
          { id: 'd', title: 'Sign in to the registry', status: 'blocked', note: 'No token here.\nAsk for one.' },
          { id: 'b', title: 'Build the index page', status: 'in_progress' },
          { id: 'c', title: 'Build the about page', status: 'pending' },
          { id: 'a', title: 'Plan the pages', status: 'done' },
        ],
      },
      {
        timing_id: 'turn-2',
        ended_at: at(25),
        prompt: 'Finish the index',
        counts: { ...fix.todo, omitted: 2 },
        todos: [{ id: 'b', title: 'Build the index page', status: 'done' }],
      },
    ],
  };
  const idle = (extra: Partial<SessionDetail> = {}) =>
    withTodos(listOf(rows()), { state: 'completed', turn_timings: [plan, fix], ...extra });
  const row = (prompt: string) =>
    screen.getByRole('button', { name: new RegExp(`^(Turn at .*, “${prompt}”|“${prompt}”, turn at .*): `) });

  test('unfolds its list under its row, with the reason of a blocked row, one turn at a time', async () => {
    const user = userEvent.setup();
    const read = vi.fn(async () => history);
    render(draw(idle(), read));
    expect(read).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /^Earlier turns/ }));
    // The last turn changed one row of the four: its list is not the current one, so it is listed too. Newest first.
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^Turn at / }).map(said)).toEqual([
        '“Finish the index” 1 of 1',
        '“Make the site” 1 of 4',
      ]),
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(row('Make the site').getAttribute('aria-expanded')).toBe('false');
    await user.click(row('Make the site'));
    expect(row('Make the site').getAttribute('aria-expanded')).toBe('true');
    // The prompt is the title under it now; the name keeps the words on screen together.
    expect(said(row('Make the site'))).toBe(`${clock(at(40))} 1 of 4`);
    expect(row('Make the site').getAttribute('aria-label')).toContain(`${clock(at(40))}: 1 of 4`);
    expect(keptRows()).toEqual([
      'Sign in to the registry, blockedNo token here. Ask for one.',
      'Build the index page, in progress',
      'Build the about page, to do',
      'Plan the pages, done',
    ]);
    // It wrote the list: nothing says that there was more.
    expect(screen.queryByText('Changed in this turn')).toBeNull();
    await user.click(row('Finish the index'));
    expect(row('Make the site').getAttribute('aria-expanded')).toBe('false');
    expect(keptRows()).toEqual(['Build the index page, done']);
    expect(screen.getByText('Changed in this turn')).toBeTruthy();
    expect(screen.getByText('2 more not kept')).toBeTruthy();
    await user.click(row('Finish the index'));
    expect(screen.queryByRole('list', { name: 'Todos as this turn left them' })).toBeNull();
  });

  test('stays unfolded for its Thread while the page lives', async () => {
    const user = userEvent.setup();
    const session = idle();
    const first = render(draw(session, async () => history));
    await user.click(screen.getByRole('button', { name: /^Earlier turns/ }));
    await waitFor(() => row('Make the site'));
    await user.click(row('Make the site'));
    first.unmount();
    const other = render(draw({ ...session, id: `${session.id}-other` }, async () => history));
    expect(screen.queryByRole('button', { name: /^Turn at / })).toBeNull();
    other.unmount();
    render(draw(session, async () => history));
    await waitFor(() => expect(keptRows()).toHaveLength(4));
  });

  test("is the current list's own when it changed every row, and a turn the provider began on its own is its prompt's", async () => {
    const user = userEvent.setup();
    const whole = { done: 1, total: 4, blocked: 1, in_progress: 2, open: 2 };
    // A background subagent's result: no prompt, and the list of the whole turn.
    const woken = { ...finished('turn-2b', 20, { todo: whole }), user_item_id: undefined };
    render(draw(idle({ turn_timings: [plan, fix, woken] }), async () => history));
    const fold = screen.getByRole('button', { name: /^Earlier turns/ });
    expect(said(fold)).toBe('Earlier turns 1 list');
    await user.click(fold);
    expect(said(screen.getByRole('button', { name: /^Turn at / }))).toMatch(/1 of 4$/);
  });

  test('says when its list could not be read, and when it is no longer kept', async () => {
    const user = userEvent.setup();
    let answer: () => Promise<TodoHistory> = unread;
    render(draw(idle(), () => answer()));
    const fold = screen.getByRole('button', { name: /^Earlier turns/ });
    await user.click(fold);
    await user.click(screen.getAllByRole('button', { name: /^Turn at / })[0]);
    expect((await screen.findByText('offline')).getAttribute('role')).toBe('status');
    // The fold opened again reads again.
    answer = async () => ({ live: null, turns: [] });
    await user.click(fold);
    await user.click(fold);
    expect(await screen.findByText('The list of this turn is no longer kept.')).toBeTruthy();
  });
});

test('with the kept records a row opens the reader grouped by the turn that added each, its own turn unfolded', async () => {
  const user = userEvent.setup();
  const first = {
    id: 'turn-1',
    user_item_id: 'u0',
    state: 'completed',
    started_at: at(30),
    ended_at: at(20),
    todo: { done: 1, total: 1 },
  } as TurnTiming;
  const todos = rows();
  const todoHistory = vi.fn(async (): Promise<TodoHistory> => ({
    live: null,
    turns: [{ timing_id: 'turn-1', ended_at: at(20), prompt: 'Make the site', todos: [todos[0]], counts: {} }],
  }));
  render(draw(withTodos(listOf(todos), { turn_timings: [first, timing] }), todoHistory));
  await user.click(screen.getByRole('button', { name: '1 done' }));
  await user.click(screen.getByRole('button', { name: /^Plan the pages/ }));
  const reader = await screen.findByRole('dialog', { name: 'Todos' });
  await waitFor(() =>
    expect(
      within(reader)
        .getAllByRole('region')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual([`Turn 2 · ${clock(timing.started_at)}`, `Turn 1 · ${clock(first.started_at)}`]),
  );
  // Turn 1 is all done, but holds the row that opened the reader: it shows unfolded with that row's detail open.
  const folded = within(reader).getByRole('button', { name: /^Turn 1/ });
  expect(folded.getAttribute('aria-expanded')).toBe('true');
  expect(
    within(reader)
      .getByRole('button', { name: /^Plan the pages/ })
      .getAttribute('aria-expanded'),
  ).toBe('true');
  await user.click(folded);
  expect(folded.getAttribute('aria-expanded')).toBe('false');
});

test('each section renders on its own: a frame that changes nothing it shows renders it not again', () => {
  // Each section reads what it shows during its render: a count of those reads is a count of its renders.
  const renders = { todos: 0, changes: 0 };
  const names = new Map<string, string>();
  names.get = (id: string) => {
    renders.todos++;
    return id === 'sub-1' ? 'Index page writer' : undefined;
  };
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
  const folded = { open: false };
  const frame = (view: TodoView, files: Changes) => (
    <ApiContext.Provider value={{ ...api, todoHistory: unread }}>
      <TodosSection
        sessionId="t"
        view={view}
        plan={false}
        working
        records={null}
        readRecords={open}
        reading={false}
        names={names}
        earlierOpen={folded}
        onEarlierOpen={open}
      />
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

test('Changes shows at most eight files, then how many more; the head opens Changes on its first file, a row on that file', async () => {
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
  const all = section.getByRole('button', { name: /^Changes 66 added, 6 removed ?\. 12 files\. Show them$/ });
  expect(said(all)).toContain('+66−6');
  expect(section.getAllByRole('button', { name: /^src\// })).toHaveLength(8);
  // A side with no lines is left out; each file's icon stands in the row's mark slot.
  const firstRow = section.getByRole('button', { name: /^src\/f0\.ts/ });
  expect(firstRow.querySelector('.nd-row-mark svg')).toBeTruthy();
  const chip = firstRow.querySelector('[data-row-file]')!;
  expect([chip.firstElementChild?.textContent, chip.querySelector('[title]')?.getAttribute('title')]).toEqual([
    'f0.ts',
    'src/f0.ts',
  ]);
  await user.click(section.getByRole('button', { name: /^src\/f3\.ts/ }));
  await user.click(section.getByRole('button', { name: '4 more files' }));
  await user.click(section.getByRole('button', { name: /^Changes .*12 files\. Show them$/ }));
  expect(opened).toEqual(['src/f3.ts', undefined, undefined]);
});

test('Agents: failed first with its reason, then the running ones, the finished ones folded; a row opens the subagent, the head every agent', async () => {
  wide();
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: /^Agents/ }));
  const head = agents.getByRole('button', { name: /Show the subagents$/ });
  expect(said(head)).toBe('Agents 3 running. Show the subagents');
  const names = agents.getAllByRole('button', { name: /Show it( |$)/ }).map(said);
  expect(names).toHaveLength(4);
  for (const [i, name] of [
    /^Run the accessibility linter axe-core is not installed in this project\. .*, failed\. Show it$/,
    /^Survey templates for missing alt text and labels .*, running\. Show it( |$)/,
    /^Check contrast of the theme tokens .*, running\. Show it( |$)/,
    /^Verify store callers .*, running\. Show it( |$)/,
  ].entries())
    expect(names[i]).toMatch(name);
  expect(agents.getByText('axe-core is not installed in this project.')).toBeTruthy();
  expect(agents.getByRole('button', { name: '1 finished' }).getAttribute('aria-expanded')).toBe('false');
  await user.click(agents.getByRole('button', { name: /^Verify store callers/ }));
  expect(await screen.findByRole('region', { name: /^Transcript of Verify store callers/ })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /Show the subagents$/ }));
  expect(await screen.findByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
});

test("a background command opens its output, and the count line opens the column's sheet at a section on a narrow screen", async () => {
  const { user } = await openTask('t1');
  expect(document.querySelector('aside[data-work-column]')).toBeNull();
  const work = await openWork(user, /^Commands, /);
  expect(await screen.findByRole('dialog', { name: 'Work' })).toBeTruthy();
  await user.click(
    work.getByRole('button', { name: /^Repeat the redraw tests .*background command, running\. Show its output( |$)/ }),
  );
  // A row that opens a panel closes the sheet.
  await waitFor(() => expect(workSheet()).toBeNull());
  const output = await screen.findByRole('dialog', { name: 'Command output' });
  await user.click(within(output).getByRole('button', { name: 'Close command output' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Command output' })).toBeNull());
  await openChanges(user);
  expect(await screen.findByRole('dialog', { name: 'Changes' })).toBeTruthy();
});

test('in the sheet a row acts before it closes the sheet, and a fold keeps it', async () => {
  const { user } = await openTask('t8');
  const work = await openWork(user, /^Todos, /);
  await screen.findByRole('dialog', { name: 'Work' });
  const agents = within(work.getByRole('region', { name: 'Agents' }));
  await user.click(agents.getByRole('button', { name: '1 finished' }));
  expect(workSheet()).not.toBeNull();
  await user.click(agents.getByRole('button', { name: /, finished\. Show it$/ }));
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

test("on a narrow window a press in a reader the column's sheet opened keeps the sheet; Go to turn closes it", async () => {
  const { user } = await openTask('t8');
  const work = await openWork(user, /^Todos, /);
  const sheet = await screen.findByRole('dialog', { name: 'Work' });
  await user.click(work.getByRole('button', { name: /^Run the accessibility linter.*Show its detail( |$)/ }));
  const reader = await screen.findByRole('dialog', { name: 'Todos' });
  // What it waits on opens its own row in the reader: the sheet under it stays.
  const lint = await within(reader).findByRole('button', { name: /^Run the accessibility linter/, expanded: true });
  await user.click(within(lint.closest('li')!).getByRole('button', { name: /^Install axe-core/ }));
  expect(
    within(reader)
      .getByRole('button', { name: /^Install axe-core/ })
      .getAttribute('aria-expanded'),
  ).toBe('true');
  expect(workSheet()).toBe(sheet);
  // Go to turn lands in the conversation: the reader and the sheet make way.
  await user.click(within(reader).getAllByRole('button', { name: /^Go to turn/ })[0]);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Todos' })).toBeNull());
  await waitFor(() => expect(workSheet()).toBeNull());
});

test("a subagent's row in the column is named by its words: its name, what it does or needs, or its error, and no running clock; a finished one is its name and time", async () => {
  wide();
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: 'Agents' }));
  agents.getByRole('button', {
    name: /^Run the accessibility linter axe-core is not installed in this project\. .*, failed\. Show it$/,
  });
  const running = agents.getByRole('button', {
    name: /^Survey templates for missing alt text and labels\D+, running\. Show it\D*$/,
  });
  expect([...running.querySelectorAll('[aria-hidden="true"]')].at(-1)?.textContent).toMatch(/\d+m$/);
  await user.click(agents.getByRole('button', { name: '1 finished' }));
  const finished = agents.getByRole('button', { name: /, finished\. Show it$/ });
  expect(finished.querySelectorAll('.text-meta')).toHaveLength(0);
});

test('the fold of the ended agents says how each ended, as the agents sheet does', async () => {
  wide();
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  const ended = task.subagents.find((s) => s.status === 'completed')!;
  task.subagents = [...task.subagents, { ...ended, id: 'cut', status: 'cancelled' }];
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: 'Agents' }));
  await user.click(agents.getByRole('button', { name: '1 finished · 1 stopped' }));
  await user.click(agents.getByRole('button', { name: /, finished\. Show it$/ }));
  // The one word for its state, in the column and in its view.
  expect(await screen.findByRole('group', { name: 'State: Finished' })).toBeTruthy();
});

test('subagents and commands have a section each, and the head of one opens the sheet with its kind alone', async () => {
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
  const head = commands.getByRole('button', { name: /Show the commands$/ });
  expect(said(agents.getByRole('button', { name: /Show the subagents$/ }))).toBe(
    'Agents 3 running. Show the subagents',
  );
  expect(said(head)).toBe('Commands 1 running. Show the commands');
  expect(agents.queryByText(/^sleep/)).toBeNull();
  expect(agents.getByRole('button', { name: '1 finished' })).toBeTruthy();
  expect(commands.getByRole('button', { name: '1 finished' })).toBeTruthy();

  const kinds = async () => {
    const chips = within(
      await within(await screen.findByRole('dialog', { name: 'Agents and commands' })).findByRole('group', {
        name: 'Show by kind',
      }),
    );
    return chips.getAllByRole('button', { pressed: true }).map(said);
  };
  await user.click(head);
  expect(await kinds()).toEqual(['Commands 2']);
  const sheet = within(screen.getByRole('dialog', { name: 'Agents and commands' }));
  expect(sheet.getAllByRole('button', { name: /Show its output( |$)/ })).toHaveLength(1);
  // A search that finds only the other kind has no chip to change the kind with: it shows what it finds.
  const other = task.subagents.find((s) => s.status === 'running')!;
  await user.type(sheet.getByRole('searchbox'), other.name);
  await waitFor(() => expect(sheet.queryByRole('group', { name: 'Show by kind' })).toBeNull());
  expect(document.querySelector(`[data-subagent-row="${other.id}"]`)).toBeTruthy();
  await user.keyboard('{Escape}{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Agents and commands' })).toBeNull());

  await user.click(agents.getByRole('button', { name: /Show the subagents$/ }));
  expect(await kinds()).toEqual([expect.stringMatching(/^Subagents /)]);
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
  await user.click(threads.getByRole('button', { name: '1 finished · 1 stopped' }));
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
      expect(await screen.findByRole('complementary', { name: 'Changes' })).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Close changes' }));
      const menu = await openMenu(user, 'Thread actions');
      expect(menu.getByRole('menuitem', { name: 'Evidence' })).toBeTruthy();
    },
  );
});

test('without a current list the last turn that kept one is an earlier turn too', async () => {
  const user = userEvent.setup();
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
  // Until uam has said that it holds no current list, only the history is offered.
  expect(screen.getByRole('button', { name: 'Todo history: 1 turn changed the list. Show the history' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Earlier turns/ })).toBeNull();
  await user.click(await screen.findByRole('button', { name: /^Earlier turns/ }));
  await user.click(screen.getByRole('button', { name: /^Turn at / }));
  expect(keptRows()).toEqual(['Plan the pages, done']);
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
    const line = await waitFor(() => {
      const button = document.querySelector<HTMLElement>(
        '[data-reply="i1"] [data-turn-steps] > :first-child .nd-turn-line',
      );
      expect(button).not.toBeNull();
      return button!;
    });
    await user.click(line);
    return { user, link: await screen.findByRole('button', { name: LINK }) };
  };
  /** The Thread's list has a row the turn did not touch, so the turn's own list is another. */
  const seedLonger = () => {
    const state = mockData.seed();
    const kept = state.turnTodos['tt-t3'];
    const before = { id: 'before', title: 'From before', status: 'done', created_at: '2020-01-01T00:00:00Z' } as Todo;
    state.tasks.find((t) => t.id === 't3')!.turn_activity = {
      todos: { ...listOf([before, ...kept.todos]), touched: false, now: undefined },
    };
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
  };

  test('opens the work column with the turn unfolded and in focus; its title goes back to the turn', async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    wide();
    localStorage.setItem('uam.workColumn', 'false');
    seedLonger();
    const { user, link } = await openDetails();
    expect(said(link)).toBe('Todos 3 of 6');
    expect(document.querySelector('aside[data-work-column]')).toBeNull();
    await user.click(link);
    const turn = await screen.findByRole('button', { name: /turn at .*: 3 of 6 done, /i });
    expect(turn.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(turn));
    expect(screen.getByText('Changed in this turn')).toBeTruthy();
    expect(keptRows()).toHaveLength(6);
    await user.click(screen.getByRole('button', { name: /^Go to the turn “Add a line to `uam doctor`/ }));
    await waitFor(() =>
      expect(
        document.querySelector('[data-reply="i1"] [data-nd-flash], [data-reply="i1"][data-nd-flash]'),
      ).toBeTruthy(),
    );
    // Folded again, the same link unfolds it again.
    await user.click(turn);
    expect(turn.getAttribute('aria-expanded')).toBe('false');
    await user.click(link);
    await waitFor(() => expect(turn.getAttribute('aria-expanded')).toBe('true'));
  });

  test('shows the current list when that is what the turn left, in the sheet on a narrow window', async () => {
    const { user, link } = await openDetails();
    await user.click(link);
    const sheet = await screen.findByRole('dialog', { name: 'Work' });
    const todos = within(within(sheet).getByRole('region', { name: 'Todos' }));
    expect(said(todos.getByRole('heading'))).toBe('Todos 3 of 6');
    await waitFor(() => expect(document.activeElement).toBe(todos.getAllByRole('button')[0]));
    expect(todos.queryByRole('button', { name: /^Earlier turns/ })).toBeNull();
  });

  test('on a narrow window the turn unfolds in the sheet, which its title closes', async () => {
    seedLonger();
    const { user, link } = await openDetails();
    await user.click(link);
    const sheet = await screen.findByRole('dialog', { name: 'Work' });
    const turn = await within(sheet).findByRole('button', { name: /turn at .*: 3 of 6 done, /i });
    await waitFor(() => expect(document.activeElement).toBe(turn));
    // A fold keeps the sheet.
    await user.click(turn);
    await user.click(turn);
    expect(workSheet()).toBe(sheet);
    await user.click(within(sheet).getByRole('button', { name: /^Go to the turn/ }));
    await waitFor(() => expect(workSheet()).toBeNull());
  });
});
