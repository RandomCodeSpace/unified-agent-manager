// Unsettled Tasks share one activity list below the pins.
// Alt+J / Alt+K still visit only Tasks needing attention.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { openSearch, renderApp, sidebar, type User } from './render';

const row = (id: string) => within(document.querySelector<HTMLElement>(`[data-task-row="${id}"]`)!);

/** The text of a row's tip (a styled tooltip, like the shelf rows', not a native title). */
async function tipOf(user: User, el: HTMLElement) {
  expect(el.hasAttribute('title')).toBe(false);
  await user.hover(el);
  const text = await waitFor(() => {
    const tip = document.querySelector('[data-popup="tooltip"]');
    expect(tip?.textContent).toBeTruthy();
    return tip!.textContent!;
  });
  await user.unhover(el);
  await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).toBeNull());
  return text;
}
const header = () => screen.getByRole('heading', { level: 1 });

afterEach(() => vi.restoreAllMocks());

describe('the Task list', () => {
  test('lists unsettled threads across projects by latest activity and keeps each status in the row', async () => {
    // Tasks never opened here and changed since the first visit are unread: t4 failed, t5 was interrupted, t3 finished.
    // Finished and unread also holds t-chart, the chart demo (mock/charts.ts), t-cards, the cards demo (mock/surfaces.ts), and t21, which called an MCP server's tools;
    // Working holds t22, whose subagents still run after its turn.
    localStorage.setItem('uam.viewedSince', JSON.stringify('2020-01-01T00:00:00Z'));
    const { user } = renderApp();
    const side = await sidebar();
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    const you = within(list);
    expect(you.queryByRole('heading')).toBeNull();
    expect(you.queryByRole('list')).toBeNull();
    const times = Array.from(list.querySelectorAll('time'), (time) => time.dateTime);
    expect(times).toHaveLength(21);
    expect(times).toEqual([...times].sort().reverse());
    expect(you.getByRole('button', { name: /Error.*Bump GitHub Actions pins/ })).toBeTruthy();
    expect(await tipOf(user, you.getByRole('button', { name: /Needs permission.*Tidy zsh startup/ }))).toContain(
      'Needs permission to run a shell command outside the project',
    );
    expect(await tipOf(user, you.getByRole('button', { name: /Finished.*Doctor: add terminal line/ }))).toContain(
      'Finished, unread · Explained how a dumb terminal',
    );
    // Unread, it reads Finished like any other finished Thread and keeps its own eye mark.
    expect(
      you.getByRole('button', { name: /Finished.*Doctor: add terminal line/ }).querySelector('.lucide-eye'),
    ).not.toBeNull();
    // The attention count stays separate from threads that are working.
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working'));
  });

  test('both sidebar widths list pins once and ignore previously folded projects', async () => {
    const state = data.seed();
    localStorage.setItem(
      'uam.collapsedProjects',
      JSON.stringify(Object.fromEntries(state.projects.map((p) => [p.id, true]))),
    );
    for (const id of ['t3', 't6']) state.tasks.find((t) => t.id === id)!.pinned = true;
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp();
    const side = await sidebar();
    const pins = side.getByRole('list', { name: 'Pinned threads' });
    expect(pins.querySelectorAll('[data-task-row]')).toHaveLength(2);
    const icon = pins.querySelector('[data-task-row="t6"] [data-project-icon]')?.getAttribute('data-project-icon');
    expect(icon).toBeTruthy();
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    expect(list.querySelectorAll('[data-task-row]')).toHaveLength(19);
    for (const id of ['t3', 't6']) {
      expect(list.querySelector(`[data-task-row="${id}"]`)).toBeNull();
      expect(pins.querySelector(`[data-task-row="${id}"]`)).toBeTruthy();
    }
    await user.click(side.getByRole('button', { name: 'Hide sidebar' }));
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    await user.hover(rail.getByRole('button', { name: 'All threads' }));
    const picker = within(await screen.findByRole('dialog', { name: 'All threads' }));
    const pinned = picker.getByRole('button', { name: /Tidy zsh startup/ });
    expect(pinned.querySelector('[data-project-icon]')?.getAttribute('data-project-icon')).toBe(icon);
    const all = within(picker.getByRole('list', { name: 'All threads' }));
    expect(all.queryByRole('list')).toBeNull();
    expect(all.getByRole('button', { name: /Fix re-attach redraw regression/ })).toBeTruthy();
    expect(all.queryByRole('button', { name: /Tidy zsh startup/ })).toBeNull();
    expect(picker.getAllByRole('button', { name: /Tidy zsh startup/ })).toHaveLength(1);
    expect(picker.getByRole('list', { name: 'Pinned threads' }).children).toHaveLength(2);
  });

  test('the Needs you count is split from the logo collapse button and opens actionable Home while keeping the sidebar open', async () => {
    const { user, unmount } = renderApp('#task=t3');
    const side = await sidebar();
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    // The logo collapse button no longer carries the Needs you count.
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - Doctor: add terminal line'));
    const hide = side.getByRole('button', { name: 'Hide sidebar' });
    expect(within(hide).getByText('4').getAttribute('aria-hidden')).toBe('true');
    const needsBtn = side.getByRole('button', { name: 'Needs you, 7' });
    expect(needsBtn.closest('header')?.contains(side.getByRole('button', { name: 'Search threads' }))).toBe(true);
    expect(needsBtn.textContent).toBe('7');
    expect(needsBtn.getAttribute('aria-current')).toBeNull();
    expect(within(needsBtn).getByText('7').getAttribute('aria-hidden')).toBe('true');
    // One click opens actionable Home and keeps the desktop sidebar put.
    await user.click(needsBtn);
    await waitFor(() => expect(header().textContent).toBe('Needs you 7'));
    expect(window.location.hash).toBe('');
    expect(needsBtn.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('navigation', { name: 'Threads' })).toBeTruthy();
    unmount();
    // Only t1, which is working: nothing needs you, so the count is hidden at zero.
    const state = data.seed();
    state.tasks = state.tasks.filter((t) => t.id === 't1');
    vi.spyOn(data, 'seed').mockReturnValue(state);
    renderApp();
    const quiet = await sidebar();
    const toggle = quiet.getByRole('button', { name: 'Hide sidebar' });
    expect(within(toggle).getByText('1')).toBeTruthy();
    const quietNeeds = quiet.getByRole('button', { name: 'Needs you' });
    expect(quietNeeds.textContent).toBe('');
    expect(quietNeeds.querySelector('svg')).toBeTruthy();
  });

  test('the last working thread finishing clears the logo count, list and title together', async () => {
    const state = data.seed();
    state.tasks = state.tasks.filter((t) => t.id === 't1');
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { mock, user } = renderApp();
    const logo = (await sidebar()).getByRole('button', { name: 'Hide sidebar' });
    logo.focus();
    await user.keyboard('{ArrowDown}');
    await screen.findByRole('dialog', { name: '1 working' });
    expect(document.title).toBe('UAM · 1 working');
    mock.broadcast('session', { session: { ...state.tasks[0], state: 'completed' } });
    await waitFor(() => expect(document.title).toBe('UAM'));
    expect(logo.textContent).toBe('UAM');
    expect(screen.queryByRole('dialog', { name: '1 working' })).toBeNull();
  });

  test('the header combines project filtering with Search and creation in one button', async () => {
    renderApp();
    const side = await sidebar();
    const search = side.getByRole('button', { name: 'Search threads' });
    const bar = within(search.closest('header')!);
    expect(search.textContent).toBe('Search');
    expect(bar.getByRole('button', { name: 'New thread' }).getAttribute('aria-haspopup')).toBe('dialog');
    expect(bar.queryByRole('button', { name: /^(Add project|Project filter|Routines|Usage)/ })).toBeNull();
  });

  test('a Needs you row only says what it waits on; answering happens in the Task', async () => {
    const { user } = renderApp();
    await sidebar();
    for (const id of ['t17', 't6']) {
      expect(row(id).queryByRole('button', { name: /^(Answer|Reply…|Allow|Don’t allow|Don't allow)$/ })).toBeNull();
      expect(row(id).queryByRole('group')).toBeNull();
    }
    await user.click(row('t17').getByRole('button', { name: /Set up the dependency lockfile/ }));
    await waitFor(() => expect(header().textContent).toBe('Set up the dependency lockfile'));
  });

  test('a thread row leads with title and time, shows the project and leaves its folder’s branch to the tip', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const rows = side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll<HTMLElement>('[data-task-row]');
    expect(rows.length).toBeGreaterThan(2);
    for (const el of rows) {
      const button = el.querySelector<HTMLButtonElement>('button[data-nav]')!;
      // Title and time lead visually. The second line has the project, status and any branch or file count.
      expect(button.children).toHaveLength(2);
      const first = button.children[1] as HTMLElement;
      const second = button.children[0] as HTMLElement;
      expect(first.classList.contains('order-first')).toBe(true);
      const status = second.lastElementChild as HTMLElement;
      expect(first.querySelector('time')?.getAttribute('dateTime')).toBeTruthy();
      expect(second.querySelector('[aria-hidden="true"]')).toBeTruthy();
      expect(second.querySelector('time')).toBeNull();
      expect(status.textContent!.replace(/^, /, '')).toMatch(
        /^(Needs answer|Needs permission|Starting|Working|Compacting|Review|Finished|Error|Interrupted|Stopped|Closed|Idle)$/,
      );
      expect(status.querySelector('svg[aria-hidden="true"], span[aria-hidden="true"]')).toBeTruthy();
      expect(button.hasAttribute('title')).toBe(false);
    }
    const example = row('t1').getByRole('button', { name: /Fix re-attach redraw regression/ });
    const [projectLine, taskLine] = Array.from(example.children) as HTMLElement[];
    expect(within(taskLine).getByText('Fix re-attach redraw regression')).toBeTruthy();
    expect(within(projectLine).getByText('unified-agent-manager').closest('.sr-only')).toBeNull();
    expect(projectLine.querySelector('[class*="bg-badge-"]')).toBeTruthy();
    expect(example.className).toMatch(/(^| )text-ink( |$)/);
    // On its Project folder's branch (off the default one), the row leaves the branch to its tip.
    expect(within(example).queryByText('feat/web-project-defaults-and-sidebar-revamp')).toBeNull();
    expect(await tipOf(user, example)).toContain('feat/web-project-defaults-and-sidebar-revamp');
    // A project without a branch omits it, without adding a placeholder or third line.
    const noBranch = row('t6').getByRole('button', { name: /Tidy zsh startup/ });
    expect(noBranch.querySelector('[title^="Project branch:"]')).toBeNull();
    // Only Needs answer appears on the row; its tip holds the complete request.
    expect(row('t19').getByText('Needs answer')).toBeTruthy();
    expect(row('t19').queryByText(/Pick every platform/)).toBeNull();
    expect(await tipOf(user, row('t19').getByRole('button', { name: /Cross-compile the release binaries/ }))).toMatch(
      /Needs answer: Pick every platform the release should ship\. Each one is a CI job/,
    );
  });

  test('a Thread in its own worktree shows its branch, not the Project folder’s', async () => {
    const { user } = renderApp();
    await sidebar();
    const worktree = document.querySelector<HTMLElement>('[data-task-row="t15"] button[data-nav]')!;
    // Beside the state on the second line.
    expect(within(worktree.children[0] as HTMLElement).getByText('uam/remove-unused-exports')).toBeTruthy();
    expect(within(worktree).queryByText('feat/web-project-defaults-and-sidebar-revamp')).toBeNull();
    const tip = await tipOf(user, worktree);
    expect(tip).toContain('uam/remove-unused-exports');
    expect(tip).not.toContain('feat/web-project-defaults-and-sidebar-revamp');
  });

  test('a Thread on its Project’s default branch leaves the branch to its tip', async () => {
    const { user } = renderApp();
    await sidebar();
    // notes-site is on main, its origin's default; unified-agent-manager's folder is off its default (the rows above).
    const onDefault = document.querySelector<HTMLElement>('[data-task-row="t17"] button[data-nav]')!;
    expect(within(onDefault).queryByText('main')).toBeNull();
    expect(await tipOf(user, onDefault)).toContain('main');
  });

  test('a folder on no named branch compares its Project’s default branch instead', async () => {
    const state = data.seed();
    delete state.projects.find((p) => p.id === 'p1')!.branch;
    state.tasks.find((t) => t.id === 't1')!.branch = 'main';
    state.tasks.find((t) => t.id === 't19')!.branch = 'topic/off-default';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    renderApp();
    await sidebar();
    expect(row('t1').queryByText('main')).toBeNull();
    expect(row('t19').getByText('topic/off-default')).toBeTruthy();
  });

  test('Working takes semantic text-activity, read Finished takes text-success, and only waiting states are filled tags', async () => {
    renderApp();
    await sidebar();
    const label = (id: string, word: string) => row(id).getByText(word).closest<HTMLElement>('[data-rung]')!;
    expect(label('t1', 'Working').dataset.rung).toBe('live');
    expect(label('t1', 'Working').className).toContain('text-activity');
    expect(label('t1', 'Working').className).not.toMatch(/\bbg-/);
    expect(label('t3', 'Finished').className).toContain('text-success');
    expect(label('t19', 'Needs answer').className).toContain('bg-attention-wash');
    expect(label('t6', 'Needs permission').className).toContain('bg-attention-wash');
  });

  test('only the open thread has the selected background', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(row('t17').getByRole('button', { name: /Set up the dependency lockfile/ }));
    await waitFor(() => expect(header().textContent).toBe('Set up the dependency lockfile'));
    {
      const rows = side
        .getByRole('list', { name: 'Unsettled threads' })
        .querySelectorAll<HTMLElement>('[data-task-row]');
      expect(rows.length).toBeGreaterThan(0);
      expect(
        [...rows].filter((el) => el.querySelector('button[data-nav]')!.getAttribute('aria-current') === 'true'),
      ).toHaveLength(1);
    }
    const openRow = document.querySelector('[data-task-row="t17"] button[data-nav]')!;
    expect(openRow.getAttribute('aria-current')).toBe('true');
    expect(openRow.className).toContain('bg-selection');
  });

  test('Alt+J and Alt+K walk the Tasks that need you, in list order, and wrap; a key that types in a field is left alone', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const ids = Array.from(side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll('[data-task-row]'))
      .filter((el) => within(el as HTMLElement).queryByText(/^Needs (answer|permission)$/))
      .map((el) => el.getAttribute('data-task-row'));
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
    const { user } = renderApp();
    const side = await sidebar();
    const first = Array.from(side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll('[data-task-row]'))
      .find((el) => within(el as HTMLElement).queryByText(/^Needs (answer|permission)$/))!
      .getAttribute('data-task-row');
    // Base UI opens a tip on hover or keyboard focus; it is no menu or dialog.
    await user.hover(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).not.toBeNull());
    fireEvent.keyDown(document.body, { code: 'KeyJ', key: 'j', altKey: true });
    await waitFor(() => expect(window.location.hash).toBe(`#task=${first}`));
    await user.hover(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).not.toBeNull());
    fireEvent.keyDown(document.body, { code: 'KeyN', key: 'n', altKey: true });
    expect(await screen.findByRole('dialog', { name: /New thread/ })).toBeTruthy();
  });

  test('Alt+J pressed the moment the Needs you rows appear opens the first of them', async () => {
    renderApp();
    // Pressed from the commit that adds the rows, before React's passive effects run.
    const firstRow = () =>
      Array.from(document.querySelectorAll('[aria-label="Unsettled threads"] [data-task-row]')).find((el) =>
        within(el as HTMLElement).queryByText(/^Needs (answer|permission)$/),
      );
    let first: string | null = null;
    const seen = new MutationObserver(() => {
      const row = first === null && firstRow();
      if (!row) return;
      first = row.getAttribute('data-task-row');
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
      localStorage.setItem('uam.viewedSince', JSON.stringify('2020-01-01T00:00:00Z'));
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

  test('read marks keep only existing Tasks, and do not advance while the page is hidden', async () => {
    localStorage.setItem('uam.viewed', JSON.stringify({ 'deleted-long-ago': '2026-01-01T00:00:00Z' }));
    localStorage.setItem('uam.looked', JSON.stringify({ 'deleted-long-ago': '2026-01-01T00:00:00Z' }));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      renderApp('#task=t3');
      await screen.findByRole('region', { name: 'Conversation' });
      await waitFor(() => expect(localStorage.getItem('uam.viewed')).toBe('{}'));
      expect(localStorage.getItem('uam.looked')).toBe('{}');
      // Back on screen: the open Task is seen now.
      visibility.mockReturnValue('visible');
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() =>
        expect(Object.keys(JSON.parse(localStorage.getItem('uam.viewed') ?? '{}') as object)).toEqual(['t3']),
      );
      expect(Object.keys(JSON.parse(localStorage.getItem('uam.looked') ?? '{}') as object)).toEqual(['t3']);
    } finally {
      visibility.mockRestore();
      hidden.mockRestore();
    }
  });
});
