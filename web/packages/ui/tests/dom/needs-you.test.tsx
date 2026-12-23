// Unsettled Tasks share one activity list below the pins.
// Alt+J / Alt+K still visit only Tasks needing attention.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { openSearch, renderApp, seedUnread, sidebar, type User } from './render';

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
    // Every ended Task is unread: t4 failed, t5 was interrupted, t3 finished.
    // Finished and unread also holds t-chart, the chart demo (mock/charts.ts), t-cards, the cards demo (mock/surfaces.ts), and t21, which called an MCP server's tools;
    // Working holds t22, whose subagents still run after its turn.
    seedUnread();
    const { user } = renderApp();
    const side = await sidebar();
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    const you = within(list);
    expect(you.queryByRole('heading')).toBeNull();
    expect(
      you
        .getByRole('list', { name: 'Child threads of Doctor: add terminal line' })
        .querySelector('[data-task-row="t4"]'),
    ).not.toBeNull();
    expect(list.querySelectorAll('[data-task-row]')).toHaveLength(21);
    // Working and needs-owner rows show no time (the tip has it); the times shown still run newest first.
    const times = Array.from(list.querySelectorAll('time'), (time) => time.dateTime);
    expect(times.length).toBeGreaterThan(2);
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

  test('a collapsed parent keeps attention visible and opens on a search selection across projects', async () => {
    const state = data.seed();
    const child = state.tasks.find((t) => t.id === 't4')!;
    child.project_id = 'p2';
    child.state = 'awaiting_answer';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp();
    const side = await sidebar();
    const fold = () => side.getByRole('button', { name: /child threads of Doctor/ });
    await user.click(fold());
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(side.getByText('1 needs you')).toBeTruthy();
    expect(side.queryByRole('button', { name: /Bump GitHub Actions pins/ })).toBeNull();
    const { box, dialog } = await openSearch(user);
    await user.type(box, 'Bump GitHub');
    const matches = dialog.getByRole('list', { name: 'Child threads of Doctor: add terminal line' });
    await user.click(within(matches).getByRole('button', { name: /Bump GitHub Actions pins/ }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t4'));
    await waitFor(() => expect(fold().getAttribute('aria-expanded')).toBe('true'));
    const parent = document.querySelector('[data-task-row="t3"] [data-nav]');
    document.querySelector<HTMLElement>('[data-task-row="t4"] [data-nav]')!.focus();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(parent);
    await user.keyboard('{ArrowLeft}');
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    await user.keyboard('{ArrowRight}');
    expect(fold().getAttribute('aria-expanded')).toBe('true');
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
    expect(pins.querySelectorAll('[data-task-row]')).toHaveLength(3);
    expect(pins.querySelector('[data-branch="t3"] [data-task-row="t4"]')).not.toBeNull();
    const icon = pins.querySelector('[data-task-row="t6"] [data-project-icon]')?.getAttribute('data-project-icon');
    expect(icon).toBeTruthy();
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    expect(list.querySelectorAll('[data-task-row]')).toHaveLength(18);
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
    expect(logo.querySelector('svg')).toBeTruthy();
    expect(logo.querySelector('[data-badge="working"]')).toBeNull();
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

  test('a thread row puts the Project and one state slot on line 1 and the title alone on line 2', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const rows = side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll<HTMLElement>('[data-task-row]');
    expect(rows.length).toBeGreaterThan(2);
    for (const el of rows) {
      const button = el.querySelector<HTMLButtonElement>('button[data-nav]')!;
      expect(button.children).toHaveLength(2);
      const [projectLine, titleLine] = Array.from(button.children) as HTMLElement[];
      // Line 1 comes first in the DOM too: no visual reordering.
      expect(projectLine.className).not.toMatch(/\border-/);
      expect(titleLine.className).not.toMatch(/\border-/);
      // One slot, holding one state label; the title line holds no state and no time.
      const slots = projectLine.querySelectorAll<HTMLElement>('[data-slot]');
      expect(slots).toHaveLength(1);
      expect(slots[0].querySelectorAll('[data-rung]')).toHaveLength(1);
      expect(titleLine.querySelector('[data-rung], time')).toBeNull();
      // The state stays in words for screen readers.
      const label = slots[0].querySelector<HTMLElement>('[data-rung]')!;
      expect(label.textContent).toMatch(
        /^(Needs answer|Needs permission|Starting|Working|Finished|Can settle|Error|Interrupted|Stopped|Idle)$/,
      );
      // No time while it runs or waits on the owner; the time otherwise.
      const busy = label.dataset.rung === 'now' || label.dataset.rung === 'live' || label.textContent === 'Error';
      expect(!!slots[0].querySelector('time')).toBe(!busy);
      expect(slots[0].querySelector('time')?.getAttribute('aria-hidden') ?? 'true').toBe('true');
      // Screen readers hear the time once, after the title, on every row.
      expect(titleLine.querySelector('.sr-only:last-child')?.textContent?.trim()).toBeTruthy();
      // The title is one line with an ellipsis; the full text is in the tip.
      const title = titleLine.querySelector<HTMLElement>(':scope > :not(.sr-only):not(svg)')!;
      expect(title.className).toMatch(/\btruncate\b/);
      expect(title.className).not.toMatch(/line-clamp/);
      expect(button.hasAttribute('title')).toBe(false);
    }
    const example = row('t1').getByRole('button', { name: /Fix re-attach redraw regression/ });
    const [projectLine, titleLine] = Array.from(example.children) as HTMLElement[];
    expect(within(titleLine).getByText('Fix re-attach redraw regression')).toBeTruthy();
    expect(within(projectLine).getByText('unified-agent-manager')).toBeTruthy();
    expect(projectLine.querySelector('[class*="bg-badge-"]')).toBeTruthy();
    expect(projectLine.className).toContain('text-muted');
    // The accessible name reads the Project, the state, the title and the time, as before.
    expect(example.textContent).toMatch(/^unified-agent-manager.*Working.*Fix re-attach redraw regression \S+$/);
    // The full title and the branch are in the tip, not on the row.
    expect(within(example).queryByText('feat/web-project-defaults-and-sidebar-revamp')).toBeNull();
    const tip = await tipOf(user, example);
    expect(tip).toContain('Fix re-attach redraw regression');
    expect(tip).toContain('feat/web-project-defaults-and-sidebar-revamp');
    // Only Needs answer appears on the row; its tip holds the complete request.
    expect(row('t19').getByText('Needs answer')).toBeTruthy();
    expect(row('t19').queryByText(/Pick every platform/)).toBeNull();
    expect(await tipOf(user, row('t19').getByRole('button', { name: /Cross-compile the release binaries/ }))).toMatch(
      /Needs answer: Pick every platform the release should ship\. Each one is a CI job/,
    );
  });

  test('a Thread’s branch is in its tip only, its worktree’s rather than the Project folder’s', async () => {
    const { user } = renderApp();
    await sidebar();
    const worktree = document.querySelector<HTMLElement>('[data-task-row="t15"] button[data-nav]')!;
    expect(within(worktree).queryByText('uam/remove-unused-exports')).toBeNull();
    const tip = await tipOf(user, worktree);
    expect(tip).toContain('uam/remove-unused-exports');
    expect(tip).not.toContain('feat/web-project-defaults-and-sidebar-revamp');
    const onDefault = document.querySelector<HTMLElement>('[data-task-row="t17"] button[data-nav]')!;
    expect(within(onDefault).queryByText('main')).toBeNull();
    expect(await tipOf(user, onDefault)).toContain('main');
  });

  test('a branch off the Project’s default stays off the row too', async () => {
    const state = data.seed();
    delete state.projects.find((p) => p.id === 'p1')!.branch;
    state.tasks.find((t) => t.id === 't19')!.branch = 'topic/off-default';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp();
    await sidebar();
    expect(row('t19').queryByText('topic/off-default')).toBeNull();
    expect(await tipOf(user, row('t19').getByRole('button', { name: /Cross-compile/ }))).toContain('topic/off-default');
  });

  test('Working takes text-activity; Needs answer and Needs permission are solid tags; Error is its word; Finished is muted, never green', async () => {
    seedUnread();
    const { user } = renderApp();
    await sidebar();
    const label = (id: string) => document.querySelector<HTMLElement>(`[data-task-row="${id}"] [data-rung]`)!;
    expect(label('t1').textContent).toBe('Working');
    expect(label('t1').dataset.rung).toBe('live');
    expect(label('t1').className).toContain('text-activity');
    expect(label('t1').className).not.toMatch(/\bbg-/);
    // What waits on the owner is one solid tag in the attention fill, readable at low brightness in either theme.
    for (const [id, word] of [
      ['t19', 'Needs answer'],
      ['t6', 'Needs permission'],
    ] as const) {
      expect(label(id).textContent).toBe(word);
      const classes = label(id).className.split(' ');
      expect(classes).toContain('bg-attention-fill');
      expect(classes).toContain('text-on-attention-fill');
    }
    // An error waits on nobody: its word in the error tone, no fill.
    expect(label('t4').textContent).toBe('Error');
    expect(label('t4').className).toContain('text-error');
    expect(label('t4').className).not.toMatch(/\bbg-/);
    // Read Finished: a muted title and a muted check, no green anywhere on the row.
    await user.click(row('t3').getByRole('button', { name: /Finished/ }));
    await user.click(row('t17').getByRole('button', { name: /Set up the dependency lockfile/ }));
    await waitFor(() => expect(label('t3').querySelector('.lucide-eye')).toBeNull());
    const finished = document.querySelector<HTMLElement>('[data-task-row="t3"] button[data-nav]')!;
    expect(label('t3').querySelector('svg')!.getAttribute('class')).toContain('text-muted');
    expect(finished.innerHTML).not.toContain('text-success');
    expect(finished.lastElementChild!.querySelector(':scope > .truncate')!.className).toContain('text-muted');
    // Unread Finished keeps its eye, in ink, and its title is not muted.
    const fresh = document.querySelector<HTMLElement>('[data-task-row="t21"] button[data-nav]')!;
    expect(label('t21').querySelector('.lucide-eye')!.getAttribute('class')).toContain('text-ink');
    expect(fresh.innerHTML).not.toContain('text-success');
    expect(fresh.lastElementChild!.querySelector(':scope > .truncate')!.className).not.toContain('text-muted');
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
    // The warm selection tone of the paper palette, not the cool text-selection blue (V2-08).
    expect(openRow.className).toContain('bg-tint-selected');
    expect(openRow.className).not.toContain('bg-selection');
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
    const eye = () => document.querySelector('[data-task-row="t3"] .lucide-eye');
    try {
      renderApp('#task=t3');
      await screen.findByRole('region', { name: 'Conversation' });
      await waitFor(() => expect(localStorage.getItem('uam.looked')).toBe('{}'));
      expect(localStorage.getItem('uam.viewed')).toBeNull();
      expect(localStorage.getItem('uam.viewedSince')).toBeNull();
      expect(eye()).not.toBeNull();
      // Back on screen: the open Task is seen now.
      visibility.mockReturnValue('visible');
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(eye()).toBeNull());
      expect(Object.keys(JSON.parse(localStorage.getItem('uam.looked') ?? '{}') as object)).toEqual(['t3']);
    } finally {
      visibility.mockRestore();
      hidden.mockRestore();
    }
  });
});
