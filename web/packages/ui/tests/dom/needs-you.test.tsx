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
    expect(you.getByRole('list', { name: 'Doctor' }).querySelector('[data-key="t4"]')).not.toBeNull();
    expect(list.querySelectorAll('[data-key][data-act="open"]')).toHaveLength(20);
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

  test('a group folds every member and opens for a search selection across projects', async () => {
    const state = data.seed();
    const child = state.tasks.find((t) => t.id === 't4')!;
    child.project_id = 'p2';
    child.state = 'awaiting_answer';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const fold = () => side.getByRole('button', { name: /^Doctor ?1 needs you/ });
    await user.click(fold());
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(taskRow('t3')).toBeNull();
    expect(taskRow('t4')).toBeNull();
    const { box, page } = await openSearch(user);
    await user.type(box, 'Bump GitHub');
    await waitFor(() => expect(sectionRows('Threads')).not.toEqual([]));
    await user.click(page.getByRole('button', { name: /^Bump GitHub Actions pins/ }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t4'));
    await waitFor(() => expect(fold().getAttribute('aria-expanded')).toBe('true'));
    fold().focus();
    await user.keyboard('{ArrowLeft}');
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    await user.keyboard('{ArrowRight}');
    expect(fold().getAttribute('aria-expanded')).toBe('true');
    expect(taskRow('t3')).toBeTruthy();
    expect(taskRow('t4')).toBeTruthy();
  });

  test('every member has a short row with its state, and a collapsed group keeps the count of threads that need you', async () => {
    const state = data.seed();
    const group = (id: string) => {
      const t = state.tasks.find((s) => s.id === id)!;
      t.thread_group = { id: 't3', name: 'Terminal support' };
      return t;
    };
    for (const id of ['t3', 't4', 't6', 't21']) group(id);
    Object.assign(group('t17'), { stage: 'settled', settled_at: state.tasks[0].updated_at });
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t7');
    const side = await sidebar();
    const card = side.getByRole('list', { name: 'Terminal support' });
    const fold = within(card).getByRole('button', { name: /Terminal support ?2 need you/ });
    for (const id of ['t3', 't4', 't6', 't21']) {
      const member = taskRow(id, card)!;
      // One line, and a second one only where it waits for you or failed.
      const waits = id === 't4' || id === 't6';
      expect(member.querySelector('[data-tone]')?.getAttribute('data-tone')).toMatch(waits ? /attention|danger/ : /./);
      expect(lineCount(member)).toBe(waits ? 2 : 1);
    }
    expect(taskRow('t17', card)).toBeNull();
    await user.click(fold);
    expect(card.querySelectorAll('[data-act="open"]')).toHaveLength(0);
    expect(fold.textContent).toContain('2 need you');
    await user.click(side.getByRole('button', { name: '8 need you' }));
    await waitFor(() => expect(taskRow('t4')).toBeTruthy());
    expect(taskRow('t3')).toBeNull();
    expect(taskRow('t6')).toBeTruthy();
    await user.click(side.getByRole('button', { name: '8 need you' }));
    await waitFor(() => expect(taskRow('t4')).toBeNull());
  });

  test('a group names the work in progress and a project filter lists only the matching members', async () => {
    const state = data.seed();
    state.tasks.find((t) => t.id === 't4')!.project_id = 'p2';
    state.tasks.find((t) => t.id === 't1')!.thread_group = { id: 't3' };
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp('#task=t7');
    const side = await sidebar();
    expect(side.getByRole('button', { name: /Doctor ?1 needs you/ })).toBeTruthy();
    await user.click((await openProjects(user)).getByRole('button', { name: /^unified-agent-manager / }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Doctor ?1 working/ })).toBeTruthy());
    expect(taskRow('t4')).toBeNull();
    expect(taskRow('t1')!.querySelector('[data-tone="work"]')).toBeTruthy();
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
    const family = side.getByRole('list', { name: 'Doctor' });
    expect(taskRow('t3', family)).toBeTruthy();
    expect(taskRow('t4', family)).toBeTruthy();
    expect(taskRow('t6', pins)).toBeTruthy();
    // The mark of its Project, drawn the same in both lists.
    const icon = pins.querySelector('[data-key="t6"] .nd-tile')!.outerHTML.replace(/ data-nd-tip="[^"]*"/, '');
    expect(icon).toContain('<svg');
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    const rows = [...list.querySelectorAll('[data-act="open"]')];
    expect(
      rows
        .slice(0, 3)
        .map((el) => el.getAttribute('data-key'))
        .sort(),
    ).toEqual(['t3', 't4', 't6']);
    expect(rows).toHaveLength(20);
    await user.click(side.getByRole('button', { name: 'Hide sidebar' }));
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    const opener = rail.getByRole('button', { name: 'All threads' });
    await user.hover(opener);
    const picker = within(await screen.findByRole('dialog', { name: 'All threads' }));
    const pinned = picker.getByRole('button', { name: /^Tidy zsh startup/ });
    expect(pinned.querySelector('.nd-tile')!.outerHTML.replace(/ data-nd-tip="[^"]*"/, '')).toBe(icon);
    const all = within(picker.getByRole('list', { name: 'All threads' }));
    const tray = all.getByRole('list', { name: 'Pinned' });
    expect(all.getByRole('list', { name: 'Doctor' })).toBeTruthy();
    expect(all.getByRole('button', { name: /^Fix re-attach redraw regression/ })).toBeTruthy();
    expect(tray.contains(all.getByRole('button', { name: /^Tidy zsh startup/ }))).toBe(true);
    expect(picker.getAllByRole('button', { name: /^Tidy zsh startup/ })).toHaveLength(1);
    expect(tray.children).toHaveLength(2);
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
    const shown = () => [...list.querySelectorAll('[data-key][data-act="open"]')].length;
    expect(shown()).toBe(20);

    await user.click(you);
    expect(you.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(shown()).toBe(9));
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
    expect(
      within(taskRow('t4')!).getByRole('img', { name: 'Error, Provider error, unified-agent-manager' }),
    ).toBeTruthy();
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
