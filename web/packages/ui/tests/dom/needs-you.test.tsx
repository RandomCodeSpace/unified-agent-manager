// Unsettled Tasks share one activity list below the pins.
// Alt+J / Alt+K still visit only Tasks needing attention.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { isChosen, lineCount, rowWeight } from './look';
import {
  openProjects,
  openSearch,
  renderApp,
  sectionRows,
  seedUnread,
  sidebar,
  taskRow,
  threadRow,
  type User,
} from './render';

const row = (id: string) => within(threadRow(id));
/** The states that have a reason on the row. */
const STATE = /^(Needs answer|Needs permission|Starting|Working|Retrying|Finished|Error|Interrupted|Ship stuck),/;

/** The text of a row's tip (a styled tooltip, like the shelf rows', not a native title). */
async function tipOf(user: User, el: HTMLElement) {
  expect(el.hasAttribute('title')).toBe(false);
  await user.hover(el);
  const text = await waitFor(() => {
    const tip = document.querySelector('[role="tooltip"]');
    // The facts of the thread come with the code of the card; before it, only its name is there.
    expect(tip?.childElementCount).toBeGreaterThan(0);
    return tip!.textContent!;
  });
  await user.unhover(el);
  await waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull());
  return text;
}
const header = () => screen.getByRole('heading', { level: 1 });

afterEach(() => vi.restoreAllMocks());

describe('the Task list', () => {
  test('lists unsettled threads across projects by latest activity and keeps each status in the row', async () => {
    // Every ended Task is unread: t4 failed, t5 was interrupted, t3 finished.
    // Finished and unread also holds t-chart, the chart demo (mock/charts.ts), and t21, which called an MCP server's tools;
    // Working holds t22, whose subagents still run after its turn.
    seedUnread();
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    const you = within(list);
    expect(you.queryByRole('heading')).toBeNull();
    expect(
      you.getByRole('list', { name: 'Child threads of Doctor: add terminal line' }).querySelector('[data-key="t4"]'),
    ).not.toBeNull();
    expect(list.querySelectorAll('[data-key]')).toHaveLength(20);
    // Newest first; a card stands where its newest Thread does.
    const times = Array.from(list.querySelectorAll(':scope > li:not([data-kind]) time'), (time) =>
      time.getAttribute('datetime'),
    );
    expect(times.length).toBeGreaterThan(2);
    expect(times).toEqual([...times].sort().reverse());
    expect(you.getByRole('button', { name: /^Bump GitHub Actions pins.*Error/ })).toBeTruthy();
    expect(await tipOf(user, you.getByRole('button', { name: /^Tidy zsh startup.*Needs permission/ }))).toContain(
      'Needs permission to run a shell command',
    );
    expect(await tipOf(user, you.getByRole('button', { name: /^Doctor: add terminal line/ }))).toContain(
      'Finished, unread · Explained how a dumb terminal',
    );
    // Unread, its title is semibold.
    expect(rowWeight(threadRow('t3'))).toBe('strong');
    // The attention count stays separate from threads that are working.
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Bump dependencies'));
  });

  test('a collapsed parent keeps attention visible and opens on a search selection across projects', async () => {
    const state = data.seed();
    const child = state.tasks.find((t) => t.id === 't4')!;
    child.project_id = 'p2';
    child.state = 'awaiting_answer';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    // The search takes the place of this list, so the button is another one after it.
    const fold = () => screen.getByRole('button', { name: 'Child threads of Doctor: add terminal line' });
    await user.click(fold());
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(within(taskRow('t3')!).getByText(/^1 needs you/)).toBeTruthy();
    expect(side.queryByRole('button', { name: /Bump GitHub Actions pins/ })).toBeNull();
    const { box, page } = await openSearch(user);
    await user.type(box, 'Bump GitHub');
    await waitFor(() => expect(sectionRows('Threads')).not.toEqual([]));
    await user.click(page.getByRole('button', { name: /^Bump GitHub Actions pins/ }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t4'));
    await waitFor(() => expect(fold().getAttribute('aria-expanded')).toBe('true'));
    const parent = taskRow('t3');
    taskRow('t4')!.focus();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(parent);
    await user.keyboard('{ArrowLeft}');
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    await user.keyboard('{ArrowRight}');
    expect(fold().getAttribute('aria-expanded')).toBe('true');
  });

  test('a card says what the children of a thread need and how far they are, open and closed, and its bar has one part for each', async () => {
    const state = data.seed();
    const child = (id: string, change: Partial<(typeof state.tasks)[number]> = {}) =>
      Object.assign(
        state.tasks.find((t) => t.id === id)!,
        { spawned_by: 't3', unread: false },
        change,
      );
    child('t4');
    child('t6'); // Of the Project dotfiles; it needs a permission.
    child('t21');
    child('t17', { stage: 'settled', settled_at: state.tasks[0].updated_at });
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const card = side.getByRole('list', { name: 'Child threads of Doctor: add terminal line' });
    const head = taskRow('t3', card)!;
    // The settled child left the list and counts as done.
    expect(within(head).getByText('1 needs you, 1 failed, 2 of 4 done')).toBeTruthy();
    expect(head.dataset.tone).toBe('attention');
    expect(
      Array.from(head.querySelectorAll<HTMLElement>('.nd-segment-meter [data-tone]'), (part) => part.dataset.tone),
    ).toEqual(['success', 'attention', 'danger']);
    // The name reads the title, what the children need, the Project, how the thread itself is, the models and the time.
    expect(
      side.getByRole('button', {
        name: /^Doctor: add terminal line 1 needs you, 1 failed, 2 of 4 done, unified-agent-manager, Finished Claude \S+$/,
      }),
    ).toBe(head);
    // A child has one line without a tile; only one of another Project names it.
    const line = (id: string) => taskRow(id, card)!;
    for (const id of ['t4', 't6', 't21']) {
      expect(line(id).querySelector('.nd-tile')).toBeNull();
      expect(lineCount(line(id))).toBe(1);
    }
    expect(within(line('t6')).getByText('dotfiles')).toBeTruthy();
    expect(within(line('t4')).queryByText('unified-agent-manager')).toBeNull();
    expect(within(line('t6')).getByRole('img', { name: /^Needs permission/ })).toBeTruthy();
    // Closed, the head alone still says it.
    await user.click(side.getByRole('button', { name: 'Child threads of Doctor: add terminal line' }));
    expect(card.querySelectorAll('[data-key]')).toHaveLength(1);
    expect(within(head).getByText(/^1 needs you/)).toBeTruthy();
  });

  test('a card says that a child works, open and closed, and nothing in the list moves', async () => {
    const state = data.seed();
    state.tasks.find((t) => t.id === 't1')!.spawned_by = 't3';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const says = () => within(taskRow('t3')!).getByText('1 failed, 1 working, 0 of 2 done');
    expect(says()).toBeTruthy();
    expect(taskRow('t1')!.dataset.tone).toBe('work');
    expect(document.querySelector('nav [data-key] :is(.nd-spinner, .nd-dot[data-moving])')).toBeNull();
    await user.click(side.getByRole('button', { name: 'Child threads of Doctor: add terminal line' }));
    expect(taskRow('t1')).toBeNull();
    expect(says()).toBeTruthy();
  });

  test('with a Project filter a card counts the children it lists, settled ones too; a child with nothing sent has no check mark', async () => {
    const state = data.seed();
    const child = (id: string, change: Partial<(typeof state.tasks)[number]>) =>
      Object.assign(
        state.tasks.find((t) => t.id === id)!,
        { spawned_by: 't3', unread: false },
        change,
      );
    const settled = { stage: 'settled', settled_at: state.tasks[0].updated_at } as const;
    child('t4', { state: 'closed', not_started: true });
    child('t16', settled);
    child('t6', settled); // Of the Project dotfiles.
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    await sidebar();
    const done = () => taskRow('t3')!.textContent;
    expect(done()).toContain('2 of 3 done');
    expect(taskRow('t4')!.dataset.tone).toBeUndefined();
    await user.click((await openProjects(user)).getByRole('button', { name: /^unified-agent-manager / }));
    await waitFor(() => expect(done()).toContain('1 of 2 done'));
  });

  test('both sidebar widths list pins once and ignore previously folded projects', async () => {
    const state = data.seed();
    localStorage.setItem(
      'uam.collapsedProjects',
      JSON.stringify(Object.fromEntries(state.projects.map((p) => [p.id, true]))),
    );
    for (const id of ['t3', 't6']) state.tasks.find((t) => t.id === id)!.pinned = true;
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const pins = side.getByRole('list', { name: 'Pinned' });
    expect(pins.querySelectorAll('[data-key]')).toHaveLength(3);
    expect(
      within(pins)
        .getByRole('list', { name: 'Child threads of Doctor: add terminal line' })
        .querySelector('[data-key="t4"]'),
    ).not.toBeNull();
    // The mark of its Project, drawn the same in both lists.
    const icon = pins.querySelector('[data-key="t6"] .nd-tile')!.outerHTML.replace(/ data-nd-tip="[^"]*"/, '');
    expect(icon).toContain('<svg');
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    // The tray is a group at the head of that list: the rows outside it have no pinned Thread.
    const unpinned = [...list.querySelectorAll('[data-key]')].filter((el) => !pins.contains(el));
    expect(unpinned).toHaveLength(17);
    for (const id of ['t3', 't6']) {
      expect(unpinned.map((el) => el.getAttribute('data-key'))).not.toContain(id);
      expect(pins.querySelector(`[data-key="${id}"]`)).toBeTruthy();
    }
    await user.click(side.getByRole('button', { name: 'Hide sidebar' }));
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    const opener = rail.getByRole('button', { name: 'All threads' });
    await user.hover(opener);
    // The code of the popover came with the pointer; a browser tells the button again that the pointer is on it.
    await waitFor(() => expect(opener.isConnected).toBe(false));
    await user.hover(rail.getByRole('button', { name: 'All threads' }));
    const picker = within(await screen.findByRole('dialog', { name: 'All threads' }));
    const pinned = picker.getByRole('button', { name: /^Tidy zsh startup/ });
    expect(pinned.querySelector('.nd-tile')!.outerHTML.replace(/ data-nd-tip="[^"]*"/, '')).toBe(icon);
    const all = within(picker.getByRole('list', { name: 'All threads' }));
    const tray = all.getByRole('list', { name: 'Pinned' });
    // No list in it but the tray and what is in the tray.
    expect(all.queryAllByRole('list').filter((nested) => !tray.contains(nested))).toEqual([]);
    expect(all.getByRole('button', { name: /^Fix re-attach redraw regression/ })).toBeTruthy();
    expect(tray.contains(all.getByRole('button', { name: /^Tidy zsh startup/ }))).toBe(true);
    expect(picker.getAllByRole('button', { name: /^Tidy zsh startup/ })).toHaveLength(1);
    // Its title, the card of t3 and t6.
    expect(tray.children).toHaveLength(3);
  });

  test('a line above the list starts with Home, then counts the threads that need you and that work; a press on a count shows only these', async () => {
    const { user, unmount } = renderApp('#task=t3');
    const side = await sidebar();
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Doctor: add terminal line'));
    expect(side.getByRole('button', { name: 'Hide sidebar' }).textContent).toBe('');
    const tally = within(side.getByRole('group', { name: 'Show only' }));
    expect(tally.getAllByRole('button').map((button) => button.textContent.trim())).toEqual([
      'Home',
      '9 need you',
      '4 working',
    ]);
    const you = tally.getByRole('button', { name: '9 need you' });
    const work = tally.getByRole('button', { name: '4 working' });
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    const tones = () => new Set(Array.from(list.querySelectorAll<HTMLElement>('[data-key]'), (el) => el.dataset.tone));
    const shown = () => [...list.querySelectorAll('[data-key]')].length;
    expect(shown()).toBe(20);

    await user.click(you);
    expect(you.getAttribute('aria-pressed')).toBe('true');
    // The thread that started one of them stays as the head of its card.
    await waitFor(() => expect(shown()).toBeLessThan(12));
    expect(tones().has('work')).toBe(false);
    await user.click(work);
    expect([you, work].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    await waitFor(() => expect(tones()).toEqual(new Set(['work'])));
    expect(shown()).toBe(4);
    await user.click(work);
    // All threads again. How many of them stand in the page needs a layout: web/e2e/nav-sidebar.spec.ts counts them.
    await waitFor(() => expect(tones().size).toBeGreaterThan(2));

    // Home has the same list, with the same filter, and what each thread waits for.
    await user.click(you);
    await user.click(tally.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(header().textContent).toBe('9 threads need you'));
    expect(window.location.hash).toBe('');
    expect(screen.getAllByRole('navigation', { name: 'Threads' })).toHaveLength(1);
    unmount();
    // Only t10, which rests: nothing to count, and Home is still there.
    const state = data.seed();
    state.tasks = state.tasks.filter((t) => t.id === 't10');
    vi.spyOn(data, 'seed').mockReturnValue(state);
    renderApp('#task=t10');
    await screen.findByRole('button', { name: /^Bump dependencies/ });
    expect(
      within(screen.getByRole('group', { name: 'Show only' }))
        .getAllByRole('button')
        .map((button) => button.textContent.trim()),
    ).toEqual(['Home']);
  });

  test('the last working thread finishing clears the count and the title together, and the list shows all threads again', async () => {
    const state = data.seed();
    state.tasks = state.tasks.filter((t) => ['t1', 't10'].includes(t.id));
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { mock, user } = renderApp();
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: '1 working' }));
    await waitFor(() => expect(taskRow('t10')).toBeNull());
    expect(document.title).toBe('UAM · 1 working');
    const summary = state.tasks.find((t) => t.id === 't1')!;
    mock.broadcast('session', { session: { ...summary, state: 'completed', queued: 0 } });
    await waitFor(() => expect(document.title).toBe('UAM'));
    expect(nav.queryByRole('button', { name: /working$/ })).toBeNull();
    await waitFor(() => expect(taskRow('t10')).not.toBeNull());
    // The next working thread brings the count, not the choice.
    mock.broadcast('session', { session: { ...summary, state: 'working' } });
    expect((await nav.findByRole('button', { name: '1 working' })).getAttribute('aria-pressed')).toBe('false');
    expect(taskRow('t10')).not.toBeNull();
  });

  test('the header combines project filtering with Search and creation in one button', async () => {
    renderApp('#task=t10');
    const side = await sidebar();
    const search = side.getByRole('button', { name: 'Search threads' });
    const bar = within(search.closest('header')!);
    expect(search.textContent).toBe('Search');
    expect(bar.getByRole('button', { name: 'New thread' }).hasAttribute('aria-haspopup')).toBe(false);
    expect(bar.queryByRole('button', { name: /^(Add project|Project filter|Routines|Usage)/ })).toBeNull();
  });

  test('a Needs you row only says what it waits on; answering happens in the Task', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    for (const id of ['t17', 't6']) {
      expect(row(id).queryByRole('button', { name: /^(Answer|Reply…|Allow|Don’t allow|Don't allow)$/ })).toBeNull();
      expect(row(id).queryByRole('group')).toBeNull();
    }
    await user.click(row('t17').getByRole('button', { name: /^Set up the dependency lockfile/ }));
    await waitFor(() => expect(header().textContent).toBe('Set up the dependency lockfile'));
  });

  test('a thread has two lines: its title and its time, then why it is in its state, or its Project when it rests', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const rows = side
      .getByRole('list', { name: 'Unsettled threads' })
      .querySelectorAll<HTMLElement>(':scope > li:not([data-kind]) [data-key]');
    expect(rows.length).toBeGreaterThan(2);
    for (const button of rows) {
      expect(lineCount(button)).toBe(2);
      // The Project's mark is in its colour.
      expect(button.querySelector('.nd-tile[data-series]')).not.toBeNull();
      expect(button.querySelectorAll('time')).toHaveLength(1);
      const state = within(button).queryByRole('img', { name: STATE });
      // One of both: the reason in the tone of its state, or quiet words.
      expect(!!state).toBe(!!button.dataset.tone);
      expect(!!state).toBe(!button.querySelector('.nd-items-detail'));
      // The title is one line with an ellipsis; the full text is in the tip.
      expect(button.hasAttribute('title')).toBe(false);
    }
    // The name reads the title, the state with its reason, the Project, the models and the time.
    const named = (name: RegExp) => side.getByRole('button', { name });
    const example = named(
      /^Fix re-attach redraw regression Working, Running tests, go test .+, unified-agent-manager Claude, OpenAI \S+$/,
    );
    expect(example).toBe(taskRow('t1'));
    // A question itself stands on the row, and the todos of a thread at work.
    expect(within(taskRow('t19')!).getByText(/^Pick every platform the release should ship/)).toBeTruthy();
    expect(named(/^Accessibility pass on the post template Working, Thinking, notes-site 3 of 8, /)).toBeTruthy();
    expect(named(/^Tidy zsh startup Needs permission, Allow, chmod 0644 .+, dotfiles Microsoft \S+$/)).toBeTruthy();
    // At rest, its Project and how it ended.
    expect(named(/^Sign the release archives unified-agent-manager Finished Claude \S+$/)).toBeTruthy();
    expect(named(/^Draft release notes notes-site, stopped Kimi \S+$/)).toBeTruthy();
    // The full title and the branch are in the tip, not on the row.
    expect(within(example).queryByText('feat/web-project-defaults-and-sidebar-revamp')).toBeNull();
    const tip = await tipOf(user, example);
    expect(tip).toContain('Fix re-attach redraw regression');
    expect(tip).toContain('feat/web-project-defaults-and-sidebar-revamp');
    expect(await tipOf(user, taskRow('t19')!)).toMatch(
      /Needs answer: Pick every platform the release should ship\. Each one is a CI job/,
    );
  });

  test('a Thread’s branch is in its tip only, its worktree’s rather than the Project folder’s', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    const worktree = taskRow('t15')!;
    expect(within(worktree).queryByText('uam/remove-unused-exports')).toBeNull();
    const tip = await tipOf(user, worktree);
    expect(tip).toContain('uam/remove-unused-exports');
    expect(tip).not.toContain('feat/web-project-defaults-and-sidebar-revamp');
    const onDefault = taskRow('t17')!;
    expect(within(onDefault).queryByText('main')).toBeNull();
    expect(await tipOf(user, onDefault)).toContain('main');
  });

  test('a branch off the Project’s default stays off the row too', async () => {
    const state = data.seed();
    delete state.projects.find((p) => p.id === 'p1')!.branch;
    state.tasks.find((t) => t.id === 't19')!.branch = 'topic/off-default';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    await sidebar();
    expect(row('t19').queryByText('topic/off-default')).toBeNull();
    expect(await tipOf(user, row('t19').getByRole('button', { name: /^Cross-compile/ }))).toContain(
      'topic/off-default',
    );
  });

  test('the reason has the tone of its state; what waits on the owner and what is unread has a semibold title, a read rested Thread a normal one', async () => {
    seedUnread();
    const { user } = renderApp('#task=t10');
    await sidebar();
    const tone = (id: string) => taskRow(id)!.dataset.tone;
    const weight = (id: string) => rowWeight(threadRow(id));
    expect(tone('t1')).toBe('work');
    expect(weight('t1')).toBe('plain');
    for (const id of ['t19', 't6']) {
      expect(tone(id)).toBe('attention');
      expect(weight(id)).toBe('strong');
    }
    // An error waits on nobody: its reason in the error tone.
    expect(within(taskRow('t4')!).getByRole('img', { name: 'Error, Provider error' })).toBeTruthy();
    expect(tone('t4')).toBe('danger');
    // Finished and unread, until it was opened.
    expect([weight('t21'), tone('t21')]).toEqual(['strong', 'success']);
    await user.click(taskRow('t21')!);
    await user.click(taskRow('t17')!);
    await waitFor(() => expect([weight('t21'), tone('t21')]).toEqual(['plain', undefined]));
    expect(within(taskRow('t21')!).getByText('unified-agent-manager')).toBeTruthy();
  });

  test('a pinned row is like the others: its Project in the second line, or the reason of its state', async () => {
    const state = data.seed();
    for (const t of state.tasks) t.pinned = ['t6', 't17', 't21'].includes(t.id);
    vi.spyOn(data, 'seed').mockReturnValue(state);
    renderApp('#task=t10');
    const side = await sidebar();
    const pins = within(side.getByRole('list', { name: 'Pinned' }));
    expect(pins.getByRole('button', { name: /^Sign the release archives unified-agent-manager / })).toBeTruthy();
    expect(pins.getByRole('button', { name: /^Tidy zsh startup Needs permission, .*, dotfiles / })).toBeTruthy();
    for (const id of ['t6', 't17', 't21']) expect(lineCount(taskRow(id)!)).toBe(2);
  });

  test('the logo only hides and shows the sidebar: the working count is above the list, and on the rail', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const logo = side.getByRole('button', { name: 'Hide sidebar' });
    expect(logo.textContent).toBe('');
    expect(side.getByRole('button', { name: '4 working' }).closest('[role="group"]')).toBeTruthy();
    await user.click(logo);
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    expect((await rail.findByRole('button', { name: 'Show sidebar' })).textContent).toBe('');
    expect(rail.getByRole('button', { name: '4 working' })).toBeTruthy();
  });

  test('only the open thread has the selected background', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    await user.click(row('t17').getByRole('button', { name: /^Set up the dependency lockfile/ }));
    await waitFor(() => expect(header().textContent).toBe('Set up the dependency lockfile'));
    {
      const rows = side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll<HTMLElement>('[data-key]');
      expect(rows.length).toBeGreaterThan(0);
      expect([...rows].filter((el) => el.getAttribute('aria-current') === 'true')).toHaveLength(1);
      expect([...rows].filter((el) => isChosen(el.parentElement!))).toHaveLength(1);
    }
    expect(taskRow('t17')!.getAttribute('aria-current')).toBe('true');
    expect(isChosen(threadRow('t17'))).toBe(true);
  });

  test('Alt+J and Alt+K walk the Tasks that need you, in list order, and wrap; a key that types in a field is left alone', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const ids = Array.from(side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll('[data-key]'))
      .filter((el) =>
        within(el as HTMLElement).queryByRole('img', { name: /^(Needs (answer|permission)|Error|Interrupted)\b/ }),
      )
      .map((el) => el.getAttribute('data-key'));
    expect(ids.length).toBeGreaterThan(2);
    const press = (code: 'KeyJ' | 'KeyK', target: Element = document.body, key = code === 'KeyJ' ? 'j' : 'k') =>
      fireEvent.keyDown(target, { code, key, altKey: true });
    press('KeyJ');
    await waitFor(() => expect(window.location.hash).toBe(`#task=${ids[0]}`));
    press('KeyJ');
    await waitFor(() => expect(window.location.hash).toBe(`#task=${ids[1]}`));
    press('KeyK');
    press('KeyK');
    await waitFor(() => expect(window.location.hash).toBe(`#task=${ids.at(-1)}`));
    // macOS Option+J types "∆" in a text field: that stays the field's.
    press('KeyJ', (await openSearch(user)).box, '∆');
    await new Promise((r) => setTimeout(r, 50));
    expect(window.location.hash).toBe(`#task=${ids.at(-1)}`);
  });

  test('Alt+J, Alt+K and Alt+N still work while a tooltip is open', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const first = Array.from(side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll('[data-key]'))
      .find((el) => within(el as HTMLElement).queryByRole('img', { name: /^Needs (answer|permission),/ }))!
      .getAttribute('data-key');
    // Base UI opens a tip on hover or keyboard focus; it is no menu or dialog.
    await user.hover(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).not.toBeNull());
    fireEvent.keyDown(document.body, { code: 'KeyJ', key: 'j', altKey: true });
    await waitFor(() => expect(window.location.hash).toBe(`#task=${first}`));
    await user.hover(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).not.toBeNull());
    fireEvent.keyDown(document.body, { code: 'KeyN', key: 'n', altKey: true });
    expect(await screen.findByRole('heading', { name: 'New thread' })).toBeTruthy();
  });

  test('Alt+J pressed the moment the Needs you rows appear opens the first of them', async () => {
    renderApp();
    // Pressed from the commit that adds the rows, before React's passive effects run.
    const firstRow = () =>
      Array.from(document.querySelectorAll('[aria-label="Unsettled threads"] [data-key]')).find((el) =>
        within(el as HTMLElement).queryByRole('img', { name: /^Needs (answer|permission),/ }),
      );
    let first: string | null = null;
    const seen = new MutationObserver(() => {
      const row = first === null && firstRow();
      if (!row) return;
      first = row.getAttribute('data-key');
      fireEvent.keyDown(document.body, { code: 'KeyJ', key: 'j', altKey: true });
    });
    seen.observe(document.body, { subtree: true, childList: true });
    await waitFor(() => expect(first).not.toBeNull());
    seen.disconnect();
    await waitFor(() => expect(window.location.hash).toBe(`#task=${first}`));
  });

  test('the app badge is written by a visible page only; a hidden one leaves it to the service worker', async () => {
    const badges: number[] = [];
    Object.defineProperty(navigator, 'setAppBadge', {
      configurable: true,
      value: async (n: number) => {
        badges.push(n);
      },
    });
    Object.defineProperty(navigator, 'clearAppBadge', {
      configurable: true,
      value: async () => {
        badges.push(0);
      },
    });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      seedUnread();
      renderApp();
      await sidebar();
      await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working'));
      expect(badges).toEqual([]);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(badges.at(-1)).toBe(9));
    } finally {
      visibility.mockRestore();
      Reflect.deleteProperty(navigator, 'setAppBadge');
      Reflect.deleteProperty(navigator, 'clearAppBadge');
    }
  });

  test('last-looked marks keep only existing Tasks, and a hidden page neither looks at a Task nor reads it', async () => {
    seedUnread();
    localStorage.setItem('uam.looked', JSON.stringify({ 'deleted-long-ago': '2026-01-01T00:00:00Z' }));
    // The read marks an older version kept in this browser go: the service holds them.
    localStorage.setItem('uam.viewed', JSON.stringify({ t3: '2026-01-01T00:00:00Z' }));
    localStorage.setItem('uam.viewedSince', JSON.stringify('2026-01-01T00:00:00Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const unread = () => rowWeight(threadRow('t3')) === 'strong';
    try {
      renderApp('#task=t3');
      await screen.findByRole('region', { name: 'Conversation' });
      await waitFor(() => expect(localStorage.getItem('uam.looked')).toBe('{}'));
      expect(localStorage.getItem('uam.viewed')).toBeNull();
      expect(localStorage.getItem('uam.viewedSince')).toBeNull();
      expect(unread()).toBe(true);
      // Back on screen: the open Task is seen now.
      visibility.mockReturnValue('visible');
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(unread()).toBe(false));
      expect(Object.keys(JSON.parse(localStorage.getItem('uam.looked') ?? '{}') as object)).toEqual(['t3']);
    } finally {
      visibility.mockRestore();
      hidden.mockRestore();
    }
  });
});
