// The thread's menu (components/taskActions taskMenuItems): few rows, always in one order, with two submenus; and what a
// thread is asked seldom, each in its own place: the name's field, the state in the header, a page of the work column.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Menu } from '@nodaic/ui';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { InlineName } from '../../src/components/common';
import { SettleChip } from '../../src/components/task/SettleChip';
import { threadTip } from '../../src/components/sidebar/tip';
import { TaskActionsContext, type TaskActions } from '../../src/components/taskActions';
import { ActionItems, type ActionItem } from '../../src/components/ui/actions';
import { Button } from '../../src/components/ui/button';
import { PHONE } from '../../src/lib/phone';
import { api, type SessionSummary } from '../../src/api';
import * as data from '../../src/mock/data';
import { joinedWords } from './look';
import { fill, menuWords, off, openMenu, openSubmenu, openTask, sidebar, taskRow, wide, type User } from './render';

afterEach(() => vi.restoreAllMocks());

const rows = (menu: { getAllByRole: (role: string) => HTMLElement[] }) => menu.getAllByRole('menuitem').map(menuWords);

/** Changes the mock's thread `id` before the page opens. */
function seed(id: string, over: Partial<SessionSummary>) {
  const state = data.seed();
  Object.assign(
    state.tasks.find((t) => t.id === id)!,
    over,
  );
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

const onPhone = () => {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === PHONE
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : original(query),
  );
};

const MIDDLE = ['Changes', 'Files', 'Run again', 'Open on the web', 'Export as Markdown', 'Project settings…'];

test.each<[string, Partial<SessionSummary>, string[]]>([
  ['finished', {}, ['Pin', 'Rename', 'Group', ...MIDDLE, 'Settle', 'Archive']],
  ['pinned', { pinned: true }, ['Unpin', 'Rename', 'Group', ...MIDDLE, 'Settle', 'Archive']],
  [
    'with a subagent at work',
    { subagents_running: 1 },
    ['Pin', 'Rename', 'Group', ...MIDDLE, 'Settle subagents work', 'Archive'],
  ],
  ['settled', { stage: 'settled' }, ['Rename', ...MIDDLE, 'Reopen', 'Archive']],
  ['archived', { stage: 'archived' }, ['Rename', ...MIDDLE, 'Unarchive', 'Delete']],
])('a thread that is %s has the same rows in the same order', async (_what, over, want) => {
  wide();
  seed('t3', over);
  const { user } = await openTask('t3').catch(() => ({ user: userEvent.setup() }));
  const menu = await openMenu(user, 'Thread actions');
  expect(rows(menu)).toEqual(want);
  // Nothing in it is a sentence.
  expect(menu.queryByText(/\.$/, { ignore: '[hidden]' })).toBeNull();
});

test('the row of the sidebar has the same menu, without what only the open thread knows', async () => {
  wide();
  await openTask('t3');
  await sidebar();
  fireEvent.contextMenu(document.querySelector('[data-key="t3"]')!);
  expect(rows(within(await screen.findByRole('menu')))).toEqual([
    'Pin',
    'Rename',
    'Group',
    'Run again',
    'Export as Markdown',
    'Settle',
    'Archive',
  ]);
});

test('a thread on its own can start a group or join one; an archived one cannot', async () => {
  wide();
  const { user } = await openTask('t6');
  await openMenu(user, 'Thread actions');
  expect(rows(await openSubmenu(user, 'Group'))).toEqual(['Move to Doctor', 'New group…']);
});

/** The window that changes a group. */
const groupWindow = async (name: string) => within(await screen.findByRole('dialog', { name }));

test('Edit group changes the name and the threads at once; an empty name is the automatic one again', async () => {
  wide();
  const edit = vi.spyOn(api, 'editGroup');
  const { user } = await openTask('t3');
  const side = await sidebar();
  const open = async () => {
    await user.click(side.getByRole('button', { name: /^Group / }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit group…' }));
    return groupWindow('Edit group');
  };
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit group' })).toBeNull());
  const first = await open();
  const field = first.getByRole('textbox', { name: 'Name' });
  const save = first.getByRole('button', { name: 'Save' });
  expect(field.getAttribute('placeholder')).toBe('Doctor');
  expect(off(save)).toBe(true);
  await fill(user, field, '😀'.repeat(120));
  expect(off(save)).toBe(false);
  await user.keyboard('x');
  expect(off(save)).toBe(true);
  await user.clear(field);
  await fill(user, field, '  Terminal changes  ');
  await user.click(first.getByRole('button', { name: /^Remove Bump GitHub Actions pins/ }));
  await user.click(save);
  await closed();
  expect(edit).toHaveBeenCalledExactlyOnceWith({ id: 't3', name: 'Terminal changes', add: [], remove: ['t4'] });
  await waitFor(() => expect(side.getByRole('list', { name: 'Terminal changes' })).toBeTruthy());
  const list = side.getByRole('list', { name: 'Terminal changes' });
  expect(taskRow('t3', list)).toBeTruthy();
  expect(taskRow('t4', list)).toBeNull();

  const second = await open();
  const again = second.getByRole('textbox', { name: 'Name' });
  expect(again).toHaveProperty('value', 'Terminal changes');
  await user.clear(again);
  await user.click(second.getByRole('button', { name: 'Save' }));
  await closed();
  await waitFor(() => expect(side.getByRole('list', { name: 'Doctor' })).toBeTruthy());
});

test('the menu of a thread moves it to a group and takes it out; Ungroup keeps the threads', async () => {
  wide();
  const { user } = await openTask('t6');
  const side = await sidebar();
  await openMenu(user, 'Thread actions');
  await user.click((await openSubmenu(user, 'Group')).getByRole('menuitem', { name: 'Move to Doctor' }));
  const group = () => side.getByRole('list', { name: 'Doctor' });
  await waitFor(() => expect(taskRow('t6', group())).toBeTruthy());
  await openMenu(user, 'Thread actions');
  await user.click((await openSubmenu(user, 'Group')).getByRole('menuitem', { name: 'Remove from group' }));
  await waitFor(() => expect(taskRow('t6', group())).toBeNull());
  await user.click(side.getByRole('button', { name: /^Group / }));
  await user.click(await screen.findByRole('menuitem', { name: 'Ungroup' }));
  await waitFor(() => expect(side.queryByRole('list', { name: 'Doctor' })).toBeNull());
  expect(taskRow('t3')).toBeTruthy();
  expect(taskRow('t4')).toBeTruthy();
});

test.each([
  ['t5', 'Its 2 files are not sent again.'],
  ['t3', 'Its 3 files are not sent again.'],
  ['t6', null],
])('Run again with another model for %s says which files do not go along: %s', async (id, words) => {
  wide();
  const { user } = await openTask(id);
  await openMenu(user, 'Thread actions');
  await user.click((await openSubmenu(user, 'Run again')).getByRole('menuitem', { name: 'With another model…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Run again with another model' }));
  expect(dialog.getByRole('button', { name: 'Start thread' })).toBeTruthy();
  // Only a message with files has something that is lost: the line is there then, and not else.
  expect(dialog.queryByText(/not sent again\.$/)?.textContent ?? null).toBe(words);
});

test('Run again and the pages on the web are submenus, for the arrow keys too', async () => {
  wide();
  const { user } = await openTask('t3');
  const menu = await openMenu(user, 'Thread actions');
  expect(rows(await openSubmenu(user, 'Run again'))).toEqual(['With the same model', 'With another model…']);
  await user.keyboard('{ArrowLeft}');
  await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1));
  expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Run again' }));
  expect(rows(await openSubmenu(user, 'Open on the web'))).toEqual([
    'Branch feat/web-project-defaults-and-sidebar-revamp',
    'Project',
  ]);
});

test('on a phone the menu has Terminal, the page of the agent and the project settings, which have no button there', async () => {
  onPhone();
  const { user } = await openTask('t3');
  const menu = await openMenu(user, 'Thread actions');
  expect(rows(menu).slice(-6)).toEqual([
    'Export as Markdown',
    'Open terminal',
    'Agent and MCP servers',
    'Project settings…',
    'Settle',
    'Archive',
  ]);
  await user.click(menu.getByRole('menuitem', { name: 'Agent and MCP servers' }));
  expect(await screen.findByRole('button', { name: 'Close conversation…' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Thread actions'));
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Project settings…' }));
  expect(await screen.findByRole('region', { name: 'Edit project' })).toBeTruthy();
});

test('on a phone the menu always has what the work column holds: the row above the message box can be away', async () => {
  onPhone();
  seed('t20', { artifacts: 2 });
  const { user } = await openTask('t20');
  // That row opens the same things here.
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.getByRole('menuitem', { name: /^Files/ }).textContent).toContain('2 pages');
  // Within each part; the parts themselves are flex boxes, which a browser reads apart.
  expect(menu.getAllByRole('menuitem').flatMap((row) => [...row.children].flatMap(joinedWords))).toEqual([]);
});

test('on a phone a thread whose project is gone has no project settings', async () => {
  onPhone();
  seed('t3', { project_id: 'gone' });
  const { user } = await openTask('t3');
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.queryByRole('menuitem', { name: 'Project settings…' })).toBeNull();
});

test('beside a permission, whose row has no place for them, More actions opens the page Agent and MCP servers and the model menu', async () => {
  const { user } = await openTask('t6');
  const more = await openMenu(user, 'More actions');
  expect(rows(more)).toEqual(['Agent and MCP servers', 'Model and permissions']);
  await user.click(more.getByRole('menuitem', { name: 'Agent and MCP servers' }));
  const page = within(await screen.findByRole('region', { name: 'Agent and MCP servers' }));
  expect(await page.findByRole('region', { name: 'MCP servers' })).toBeTruthy();
});

async function show(items: ActionItem[]): Promise<{ user: User; menu: ReturnType<typeof within> }> {
  const user = userEvent.setup();
  render(
    <Menu trigger={<Button>Open</Button>}>
      <ActionItems items={items} />
    </Menu>,
  );
  return { user, menu: await openMenu(user, 'Open') };
}

test('a submenu of one entry is that entry, in its own words; one of none is no row, and its line stays', async () => {
  const run = vi.fn();
  const { user, menu } = await show([
    { key: 'a', label: 'First', onSelect: () => {} },
    { key: 'none', label: 'Nothing here', items: [], separator: true },
    { key: 'one', label: 'Pages', items: [{ key: 'p', label: 'Project', alone: 'Open project', onSelect: run }] },
    { key: 'plain', label: 'More', items: [{ key: 'q', label: 'Only this', onSelect: () => {} }] },
  ]);
  expect(rows(menu)).toEqual(['First', 'Open project', 'Only this']);
  // The line between the groups is above the first row that is left of its group.
  expect(menu.getAllByRole('separator')).toHaveLength(1);
  expect(menu.getByRole('separator').nextElementSibling!.textContent).toBe('Open project');
  await user.click(menu.getByRole('menuitem', { name: 'Open project' }));
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
});

test('Suggest a title ends the edit without a save, also of what is half typed; leaving the field and its button saves', async () => {
  const user = userEvent.setup();
  const calls = { save: vi.fn(), cancel: vi.fn(), suggest: vi.fn() };
  const field = (suggesting = false) => (
    <>
      <InlineName
        initial="Old name"
        onSave={calls.save}
        onCancel={calls.cancel}
        onSuggest={calls.suggest}
        suggesting={suggesting}
      />
      <button>Elsewhere</button>
    </>
  );
  const view = render(field());
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'half');
  await user.click(screen.getByRole('button', { name: 'Suggest a title' }));
  expect(calls.suggest).toHaveBeenCalledTimes(1);
  expect(calls.cancel).toHaveBeenCalledTimes(1);
  expect(calls.save).not.toHaveBeenCalled();
  view.unmount();

  // With the keyboard: Tab goes to the button and saves nothing; Enter there suggests; Tab past it saves.
  const second = render(field());
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Suggest a title' }));
  expect(calls.save).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  expect(calls.suggest).toHaveBeenCalledTimes(2);
  second.unmount();
  render(field(true));
  await user.clear(screen.getByRole('textbox', { name: 'Name' }));
  await user.keyboard('New name');
  // One is being made: the button does nothing, and the field keeps its focus.
  await user.click(screen.getByRole('button', { name: 'Suggest a title' }));
  expect(calls.suggest).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }));
  await user.tab();
  await user.tab();
  expect(calls.save).toHaveBeenCalledExactlyOnceWith('New name');
});

test('a tap on Suggest a title that takes the focus from the field before its click saves nothing (iOS)', () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const calls = { save: vi.fn(), cancel: vi.fn(), suggest: vi.fn() };
  const tap = (click: boolean) => {
    const view = render(
      <InlineName initial="Old name" onSave={calls.save} onCancel={calls.cancel} onSuggest={calls.suggest} />,
    );
    const button = screen.getByRole('button', { name: 'Suggest a title' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'half' } });
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    fireEvent.pointerUp(button, { pointerType: 'touch' });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Name' }), { relatedTarget: null });
    if (click) fireEvent.click(button);
    act(() => void vi.advanceTimersByTime(1000));
    view.unmount();
  };
  tap(true);
  expect(calls.suggest).toHaveBeenCalledTimes(1);
  expect(calls.cancel).toHaveBeenCalledTimes(1);
  expect(calls.save).not.toHaveBeenCalled();
  // A finger that left the button before it was lifted: the field was left, as by any other press.
  tap(false);
  expect(calls.suggest).toHaveBeenCalledTimes(1);
  expect(calls.save).toHaveBeenCalledExactlyOnceWith('half');
});

test('the row of the sidebar suggests a title in its own field', async () => {
  wide();
  // A new title moves the group to the top of the list. Keep that part of the list in view.
  const { user } = await openTask('t7');
  await sidebar();
  const row = document.querySelector<HTMLElement>('[data-key="t3"]')!;
  fireEvent.contextMenu(row);
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Rename' }));
  const list = await sidebar();
  await user.click(await list.findByRole('button', { name: 'Suggest a title' }));
  await waitFor(() => expect(list.queryByRole('textbox', { name: 'Thread name' })).toBeNull());
  await waitFor(() => expect(taskRow('t3')!.textContent).toContain('Regenerated title'), { timeout: 3000 });
});

test('the row asks for no second title while one is written, and says why', async () => {
  wide();
  seed('t3', { title_pending: true });
  const { user } = await openTask('t10');
  await sidebar();
  fireEvent.contextMenu(document.querySelector<HTMLElement>('[data-key="t3"]')!);
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Rename' }));
  const suggest = await (await sidebar()).findByRole('button', { name: 'Suggest a title' });
  expect(suggest.getAttribute('aria-disabled') ?? suggest.getAttribute('disabled')).not.toBeNull();
  await user.hover(suggest);
  expect(await screen.findByText('A title is being written')).toBeTruthy();
});

test.each<[string, Partial<SessionSummary>, string]>([
  ['no check', {}, 'Not checked yet.'],
  ['a reason', { settle_suggestion: 'The change is merged' }, 'Can settle: The change is merged'],
  [
    'a reason and its time',
    {
      settle_suggestion: 'The change is merged',
      settle_check: {
        choice: 'done',
        // The time of the drawing: on a busy computer the file can be a minute old by then.
        get at() {
          return new Date().toISOString();
        },
      },
    },
    'Last check: The change is merged · just now',
  ],
  ['a pick without a time', { settle_check: { choice: 'unfinished' } }, 'Last check: work left to do'],
  ['no pick', { settle_check: {} }, 'Last check: no clear answer'],
])('the settle check of a thread with %s, in one line', async (_what, over, line) => {
  const user = userEvent.setup();
  const actions = { busy: {}, checkSettle: vi.fn(), settleSuggestions: vi.fn() } as unknown as TaskActions;
  render(
    <TaskActionsContext value={actions}>
      <SettleChip session={{ id: 's1', ...over } as SessionSummary} phone={false}>
        Finished
      </SettleChip>
    </TaskActionsContext>,
  );
  await user.click(screen.getByRole('button', { name: 'Finished' }));
  expect(await screen.findByText(line)).toBeTruthy();
  await user.click(screen.getByRole('switch', { name: 'Suggest settling' }));
  expect(actions.settleSuggestions).toHaveBeenCalledWith('s1', false);
});

test('without a settle check the state in the header is text, as it is for a thread that is not finished', async () => {
  render(
    <TaskActionsContext value={{ busy: {} } as TaskActions}>
      <SettleChip session={{ id: 's1' } as SessionSummary} phone={false}>
        Finished
      </SettleChip>
    </TaskActionsContext>,
  );
  expect(screen.getByText('Finished')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

// What the service checks (internal/web settleQuietLocked): a completed thread that waits for nothing.
test.each<[string, Partial<SessionSummary>, boolean]>([
  ['Finished', {}, true],
  ['Can settle', { settle_suggestion: 'The change is merged' }, true],
  ['Budget reached', { budget: { spent: 5, reached: true } }, true],
  ['Stopped', { denied: 'rm -r build' }, true],
  ['Ship stuck', { ship: { state: 'needs_you', base: 'main' } as SessionSummary['ship'] }, true],
  ['Waiting to start', { waiting: { reason: 'limit', limit: 2 } }, false],
  ['Working', { subagents_running: 1 }, false],
  ['Error', { state: 'failed' }, false],
])('the state %s in the header opens the settle check only where there is one', async (word, over, button) => {
  seed('t3', over);
  await openTask('t3');
  const bar = within(document.querySelector<HTMLElement>('main header')!);
  // A thread at work says it only in the name of the bar: the live line shows it.
  expect(bar.getByRole('group', { name: new RegExp(`^State: ${word}`) })).toBeTruthy();
  expect(!!bar.queryByRole('button', { name: new RegExp(word) })).toBe(button);
});

test('archived Delete stands in its own danger section, and hover tips name failed child threads', async () => {
  wide();
  seed('t3', { stage: 'archived' });
  const { user } = await openTask('t3').catch(() => ({ user: userEvent.setup() }));
  const menu = await openMenu(user, 'Thread actions');
  const del = menu.getByRole('menuitem', { name: 'Delete' });
  expect(del.previousElementSibling?.getAttribute('role')).toBe('separator');
  const active = { ...data.seed().tasks.find((t) => t.id === 't3')!, stage: 'active' as const };
  const child = (id: string, state: 'failed' | 'completed') => ({ ...active, id, state, spawned_by: 't3' });
  const all = [active, child('c1', 'completed'), child('c2', 'failed'), { ...child('c3', 'failed'), spawned_by: 't1' }];
  const tip = render(<div>{threadTip(active, undefined, undefined, all)}</div>);
  expect(tip.getByText('2 threads: 1 failed, 1 done')).toBeTruthy();
});
