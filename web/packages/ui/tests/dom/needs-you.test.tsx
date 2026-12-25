// Unsettled Tasks share one activity list below the pins.
// Alt+J / Alt+K still visit only Tasks needing attention.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Badge } from '../../src/api';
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
    // Finished and unread also holds t-chart, the chart demo (mock/charts.ts), and t21, which called an MCP server's tools;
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
    expect(list.querySelectorAll('[data-task-row]')).toHaveLength(20);
    // Newest first; a card stands where its newest Thread does.
    const times = Array.from(list.querySelectorAll(':scope > li:not([data-branch]) time'), (time) =>
      time.getAttribute('datetime'),
    );
    expect(times.length).toBeGreaterThan(2);
    expect(times).toEqual([...times].sort().reverse());
    expect(you.getByRole('button', { name: /^Bump GitHub Actions pins.*Error/ })).toBeTruthy();
    expect(await tipOf(user, you.getByRole('button', { name: /^Tidy zsh startup.*Needs permission/ }))).toContain(
      'Needs permission to run a shell command outside the project',
    );
    expect(await tipOf(user, you.getByRole('button', { name: /^Doctor: add terminal line.*Finished/ }))).toContain(
      'Finished, unread · Explained how a dumb terminal',
    );
    // Unread, it reads Finished like any other finished Thread; its title is semibold.
    expect(document.querySelector('[data-task-row="t3"] [data-title] > .font-semibold')).not.toBeNull();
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
    expect(side.getByText(/1 needs you$/)).toBeTruthy();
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

  test('a card says how far the children of a thread are, open and closed, and its bar has one part for each', async () => {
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
    const { user } = renderApp();
    const side = await sidebar();
    const card = document.querySelector<HTMLElement>('[data-branch="t3"]')!;
    const head = card.querySelector<HTMLElement>('[data-nav="t3"]')!;
    // The settled child left the list and counts as done.
    expect(within(head).getByText(/2 of 4 done$/)).toBeTruthy();
    expect(within(head).getByText(/1 needs you$/)).toBeTruthy();
    expect(head.querySelector<HTMLElement>('[data-bar]')!.dataset.bar).toBe('ddye');
    expect(
      side.getByRole('button', {
        name: /^Doctor: add terminal line ?, unified-agent-manager ?, child threads: 2 of 4 done ?, 1 needs you ?, 1 failed ?, Finished ?, \S+$/,
      }),
    ).toBe(head);
    // A child has one line without a badge; only one of another Project names it.
    const line = (id: string) => card.querySelector<HTMLElement>(`[data-nav="${id}"]`)!;
    for (const id of ['t4', 't6', 't21']) expect(line(id).querySelector('[data-project-icon]')).toBeNull();
    expect(line('t6').querySelector('[data-project-name]')?.textContent).toBe('dotfiles');
    expect(line('t4').querySelector('[data-project-name]')).toBeNull();
    expect(within(line('t6')).getByText('Permission')).toBeTruthy();
    // Closed, the head alone still says it.
    await user.click(side.getByRole('button', { name: 'Collapse child threads of Doctor: add terminal line' }));
    expect(card.querySelectorAll('[data-task-row]')).toHaveLength(1);
    expect(within(head).getByText(/1 needs you$/)).toBeTruthy();
  });

  test('a closed card turns its ring while a child works; open, the child does', async () => {
    const state = data.seed();
    state.tasks.find((t) => t.id === 't1')!.spawned_by = 't3';
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp();
    const side = await sidebar();
    // A ring under an [aria-hidden] stands still (index.css).
    const rings = (id: string) =>
      Array.from(document.querySelectorAll(`[data-task-row="${id}"] [data-row-mark]`), (ring) =>
        ring.closest('[aria-hidden="true"]') ? 'still' : 'turns',
      );
    expect([rings('t3'), rings('t1')]).toEqual([[], ['turns']]);
    await user.click(side.getByRole('button', { name: 'Collapse child threads of Doctor: add terminal line' }));
    expect(rings('t3')).toEqual(['turns']);
    expect(side.getByRole('button', { name: /^Doctor: add terminal line.*0 of 2 done ?, 1 working/ })).toBeTruthy();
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
    const { user } = renderApp();
    const side = await sidebar();
    const done = () => document.querySelector('[data-nav="t3"] [data-line]')!.textContent;
    expect(done()).toContain('2 of 3 done');
    expect(document.querySelector('[data-task-row="t4"] [data-glyph] .text-success')).toBeNull();
    await user.click(side.getByRole('button', { name: 'Search threads' }));
    await user.type(await screen.findByRole('searchbox', { name: 'Search threads' }), 'unified');
    await user.keyboard('{Enter}{Escape}');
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
    const { user } = renderApp();
    const side = await sidebar();
    const pins = side.getByRole('list', { name: 'Pinned threads' });
    expect(pins.querySelectorAll('[data-task-row]')).toHaveLength(3);
    expect(pins.querySelector('[data-branch="t3"] [data-task-row="t4"]')).not.toBeNull();
    const icon = pins.querySelector('[data-task-row="t6"] [data-project-icon]')?.getAttribute('data-project-icon');
    expect(icon).toBeTruthy();
    const list = side.getByRole('list', { name: 'Unsettled threads' });
    expect(list.querySelectorAll('[data-task-row]')).toHaveLength(17);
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
    expect(hide.textContent).toBe('');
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
    const quietNeeds = quiet.getByRole('button', { name: 'Needs you' });
    expect(quietNeeds.textContent).toBe('');
    expect(quietNeeds.querySelector('svg')).toBeTruthy();
  });

  test('the last working thread finishing clears the foot, its list and the title together', async () => {
    const state = data.seed();
    state.tasks = state.tasks.filter((t) => t.id === 't1');
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { mock, user } = renderApp();
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: '1 working' }));
    await screen.findByRole('dialog', { name: 'Working now' });
    expect(document.title).toBe('UAM · 1 working');
    mock.broadcast('session', { session: { ...state.tasks[0], state: 'completed', queued: 0 } });
    await waitFor(() => expect(document.title).toBe('UAM'));
    expect(nav.queryByRole('button', { name: /working$/ })).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Working now' })).toBeNull());
    // The next working thread brings the count, not the list that was open.
    mock.broadcast('session', { session: { ...state.tasks[0], state: 'working' } });
    await nav.findByRole('button', { name: '1 working' });
    expect(screen.queryByRole('dialog', { name: 'Working now' })).toBeNull();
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

  test('a thread has two lines: its title and its time, then its Project and its state in words', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const rows = side
      .getByRole('list', { name: 'Unsettled threads' })
      .querySelectorAll<HTMLElement>(':scope > li:not([data-branch]) [data-task-row]');
    expect(rows.length).toBeGreaterThan(2);
    for (const el of rows) {
      const button = el.querySelector<HTMLButtonElement>('button[data-nav]')!;
      expect(button.className).toMatch(/(^| )h-\[52px\]( |$)/);
      expect(button.firstElementChild!.hasAttribute('data-project-icon')).toBe(true);
      // One slot, on the second line, holding one state label; the time is on the first line, whatever the state.
      const slots = button.querySelectorAll<HTMLElement>('[data-slot]');
      expect(slots).toHaveLength(1);
      expect(slots[0].closest('[data-line]')).not.toBeNull();
      expect(button.querySelectorAll('[data-rung]')).toHaveLength(1);
      const time = button.querySelectorAll('time');
      expect(time).toHaveLength(1);
      expect(time[0].closest('[data-line]')).toBeNull();
      const label = slots[0].querySelector<HTMLElement>('[data-rung]')!;
      expect(label.textContent).toMatch(
        /^(Needs answer|Needs permission|Starting|Working|Finished|Can settle|Error|Interrupted|Stopped|Idle)$/,
      );
      // A rested Thread says its Project and its time alone.
      const rested = /^(Finished|Can settle|Idle)$/.test(label.textContent!);
      expect(label.classList.contains('sr-only')).toBe(rested);
      expect(slots[0].querySelectorAll('[data-row-mark]')).toHaveLength(
        /^(Working|Starting)$/.test(label.textContent!) ? 1 : 0,
      );
      // No fill behind any state.
      expect(slots[0].innerHTML).not.toMatch(/\bbg-attention/);
      // The title is one line with an ellipsis; the full text is in the tip.
      const title = button.querySelector<HTMLElement>('[data-title]')!.firstElementChild!;
      expect(title.className).toMatch(/\btruncate\b/);
      expect(title.className).not.toMatch(/line-clamp/);
      expect(button.hasAttribute('title')).toBe(false);
    }
    const example = row('t1').getByRole('button', { name: /Fix re-attach redraw regression/ });
    expect(example.querySelector('[class*="bg-badge-"]')).toBeTruthy();
    // The name reads the title, the Project, the state and the time.
    expect(
      row('t1').getByRole('button', {
        name: /^Fix re-attach redraw regression ?, unified-agent-manager ?, Working ?, \S+$/,
      }),
    ).toBe(example);
    expect(
      row('t6').getByRole('button', { name: /^Tidy zsh startup ?, dotfiles ?, Needs permission ?, \S+$/ }),
    ).toBeTruthy();
    expect(
      row('t21').getByRole('button', {
        name: /^Sign the release archives ?, unified-agent-manager ?, Finished ?, \S+$/,
      }),
    ).toBeTruthy();
    // The full title and the branch are in the tip, not on the row.
    expect(within(example).queryByText('feat/web-project-defaults-and-sidebar-revamp')).toBeNull();
    const tip = await tipOf(user, example);
    expect(tip).toContain('Fix re-attach redraw regression');
    expect(tip).toContain('feat/web-project-defaults-and-sidebar-revamp');
    // Only the word appears on the row; its tip holds the complete request.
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

  test('a state is coloured text without a fill; what waits on the owner and what is unread has a semibold title in ink, a read rested Thread a muted one', async () => {
    seedUnread();
    const { user } = renderApp();
    await sidebar();
    const label = (id: string) => document.querySelector<HTMLElement>(`[data-task-row="${id}"] [data-rung]`)!;
    const title = (id: string) =>
      document.querySelector<HTMLElement>(`[data-task-row="${id}"] [data-title] > .truncate`)!.className;
    expect(label('t1').dataset.rung).toBe('live');
    expect(label('t1').className).toContain('text-activity');
    for (const id of ['t19', 't6']) {
      const classes = label(id).className.split(' ');
      expect(classes).toContain('text-attention');
      expect(label(id).className).not.toMatch(/\bbg-/);
      expect(title(id)).toContain('font-semibold');
    }
    // An error waits on nobody: its word in the error tone.
    expect(label('t4').textContent).toBe('Error');
    expect(label('t4').className).toContain('text-error');
    // Unread Finished: the title alone says it, no glyph and no green.
    expect(title('t21')).toContain('font-semibold');
    expect(title('t21')).not.toContain('text-muted');
    // Read Finished: a muted title.
    expect(title('t3')).toContain('font-semibold');
    await user.click(row('t3').getByRole('button', { name: /Finished/ }));
    await user.click(row('t17').getByRole('button', { name: /Set up the dependency lockfile/ }));
    await waitFor(() => expect(title('t3')).toContain('text-muted'));
    expect(title('t3')).not.toContain('font-semibold');
    for (const id of ['t3', 't21']) {
      const line = document.querySelector<HTMLElement>(`[data-task-row="${id}"] [data-line]`)!;
      expect(line.querySelector('svg')).toBeNull();
      expect(line.innerHTML).not.toContain('text-success');
    }
    // The dot of an unread Thread goes once it was opened.
    const dot = (id: string) => document.querySelector(`[data-task-row="${id}"] [data-unread-dot]`);
    expect(dot('t21')).not.toBeNull();
    expect(dot('t3')).toBeNull();
  });

  test('a pinned row, which has one line, brings the Project name when the badge does not tell the Project apart', async () => {
    const state = data.seed();
    for (const t of state.tasks) t.pinned = ['t6', 't17', 't21'].includes(t.id);
    const badge = (id: string, b: Partial<Badge>) => Object.assign(state.projects.find((p) => p.id === id)!.badge, b);
    badge('p1', { icon: 'book', color: 'blue' });
    badge('p2', { icon: 'terminal', color: 'blue' });
    badge('p3', { icon: 'book', color: 'pink' });
    vi.spyOn(data, 'seed').mockImplementation(() => structuredClone(state));
    const first = renderApp();
    await sidebar();
    const pins = () => document.querySelector('ul[aria-label="Pinned threads"]')!;
    const names = () => new Set(Array.from(pins().querySelectorAll('[data-project-name]'), (n) => n.textContent));
    // Icon and colour tell each apart.
    expect(names()).toEqual(new Set());
    first.unmount();
    // The same icon in the same colour (a stored violet draws blue): both names show, the third does not.
    badge('p3', { color: 'violet' });
    const second = renderApp();
    await sidebar();
    expect(names()).toEqual(new Set(['unified-agent-manager', 'notes-site']));
    second.unmount();
    // A picture from the Project's folder tells it apart, and so does the symbol a Project gets when nobody chose one.
    badge('p3', { image: { path: 'icon.png', url: '/icon.png' } });
    for (const id of ['p1', 'p2']) delete state.projects.find((p) => p.id === id)!.badge.icon;
    badge('p1', { text: 'UM' });
    badge('p2', { text: 'DF' });
    const third = renderApp();
    await sidebar();
    const drawn = () =>
      [...pins().querySelectorAll('[data-project-icon]')].map((n) => n.getAttribute('data-project-icon'));
    expect(new Set(drawn())).toEqual(new Set(['book', 'git-branch', 'project']));
    expect(names()).toEqual(new Set());
    third.unmount();
    // The same letters in the same colour draw the same symbol: both names show.
    badge('p2', { text: 'UM' });
    renderApp();
    await sidebar();
    expect(names()).toEqual(new Set(['unified-agent-manager', 'dotfiles']));
    // A screen reader hears the Project once, from the name every row has.
    expect(pins().querySelector('[data-project-name]')!.getAttribute('aria-hidden')).toBe('true');
  });

  test('the logo only hides and shows the sidebar: the working count is in the foot, and on the rail', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const logo = side.getByRole('button', { name: 'Hide sidebar' });
    expect(logo.textContent).toBe('');
    expect(side.getByRole('button', { name: '4 working' }).closest('footer')).toBeTruthy();
    await user.click(logo);
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    expect((await rail.findByRole('button', { name: 'Show sidebar' })).textContent).toBe('');
    expect(rail.getByRole('button', { name: '4 working' })).toBeTruthy();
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
    const unread = () => document.querySelector('[data-task-row="t3"][data-unread]');
    try {
      renderApp('#task=t3');
      await screen.findByRole('region', { name: 'Conversation' });
      await waitFor(() => expect(localStorage.getItem('uam.looked')).toBe('{}'));
      expect(localStorage.getItem('uam.viewed')).toBeNull();
      expect(localStorage.getItem('uam.viewedSince')).toBeNull();
      expect(unread()).not.toBeNull();
      // Back on screen: the open Task is seen now.
      visibility.mockReturnValue('visible');
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(unread()).toBeNull());
      expect(Object.keys(JSON.parse(localStorage.getItem('uam.looked') ?? '{}') as object)).toEqual(['t3']);
    } finally {
      visibility.mockRestore();
      hidden.mockRestore();
    }
  });
});
