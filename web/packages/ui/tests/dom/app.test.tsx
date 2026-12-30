import { act, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { useHashRoute } from '../../src/lib/useHashRoute';
import { applyMotion } from '../../src/lib/motion';
import { fill, openSubagentIndex, openTask, openSearch, renderApp, sidebar, taskRow } from './render';
const visibleH1s = () =>
  Array.from(document.querySelectorAll<HTMLElement>('h1')).filter((h) => !h.closest('[inert], [aria-hidden="true"]'));
const header = () => visibleH1s()[0] ?? screen.getByRole('heading', { level: 1 });
const hasHeading = (name: string) => visibleH1s().some((h) => h.textContent === name);

/** Watches the page from now on; the returned check says whether an element matching `match` was ever added. */
function seen(match: (el: Element) => boolean) {
  let found = false;
  const check = (records: MutationRecord[]) => {
    for (const r of records)
      for (const n of r.addedNodes)
        if (n instanceof Element && [n, ...n.querySelectorAll('*')].some(match)) found = true;
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  return () => {
    check(observer.takeRecords());
    return found;
  };
}

/** The list of threads where it can be used: a closed sidebar keeps it, inert. */
const shownThreads = () => {
  const list = screen.queryByRole('navigation', { name: 'Threads' });
  return list?.closest('[inert]') ? null : list;
};

describe('app shell', () => {
  test("a working row's ring pauses while the row is scrolled out of the sidebar", async () => {
    const watched = new Map<Element, (visible: boolean) => void>();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          watched.set(target, (visible) =>
            this.callback(
              [{ target, isIntersecting: visible } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
    onTestFinished(() => vi.unstubAllGlobals());
    renderApp();
    await sidebar();
    // With the motion "Minimal" the ring stands still in view too (still-marks.test.tsx).
    act(() => applyMotion('on'));
    onTestFinished(() => act(() => applyMotion('system')));
    const ring = [...document.querySelectorAll('.nd-spinner')].find((el) => watched.has(el.parentElement!));
    const row = ring!.parentElement!;
    const marks = () => row.getAttribute('data-nd-marks');
    expect(marks()).toBeNull();
    act(() => watched.get(row)!(false));
    expect(marks()).toBe('still');
    act(() => watched.get(row)!(true));
    expect(marks()).toBeNull();
  });

  test('lists the projects and tasks, with the Home launcher in the main pane', async () => {
    renderApp('', true);
    const side = await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(side.getByRole('button', { name: /Fix re-attach redraw regression/ })).toBeTruthy();
    // Archived Tasks are in Settings → Archived, not on a shelf.
    expect(side.queryByRole('button', { name: /^Archived/ })).toBeNull();
    expect(side.getByRole('status').textContent).toContain('Connected');
    // Seven tasks wait for the user: two for permission, five for an answer.
    expect(document.title).toBe('(7) UAM · 4 working');
  });

  test('a link to an unknown view lands on the home view', async () => {
    renderApp('#unknown=p1');
    await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(''));
  });

  test('opening a task from the sidebar shows it and keeps it in the URL', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: /^Doctor: add terminal line.*unified-agent-manager/ }));
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(window.location.hash).toBe('#task=t3');
    // A log, but not a live region: streamed text would be read again on every delta; the status line announces.
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('off');
    const log = within(screen.getByRole('log'));
    expect(await log.findByText(/Does it handle/)).toBeTruthy();
    // The composer takes focus on a fine pointer.
    await waitFor(() => expect(document.activeElement?.id).toBe('composer-text'));
  });

  test('a #task= link selects that task, and a hash change moves to another', async () => {
    renderApp('#task=t4');
    await waitFor(() => expect(header().textContent).toBe('Bump GitHub Actions pins'));
    history.pushState(null, '', '/#task=t10');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(header().textContent).toBe('Bump dependencies'));
  });

  test('opened at its start address, the app comes back to the view last shown; a link that names a view keeps it', async () => {
    const navigate = (hash: string) => {
      history.pushState(null, '', `/${hash}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    // The installed app, a bookmark or a new tab opens the bare address.
    const reopen = (view: { unmount: () => void }, hash = '') => {
      view.unmount();
      history.replaceState(null, '', '/');
      return renderApp(hash);
    };
    let view = renderApp('#task=t4');
    await waitFor(() => expect(header().textContent).toBe('Bump GitHub Actions pins'));
    view = reopen(view);
    await waitFor(() => expect(header().textContent).toBe('Bump GitHub Actions pins'));
    expect(window.location.hash).toBe('#task=t4');
    // Any view comes back, Settings too.
    navigate('#settings');
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    view = reopen(view);
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    // A link that names a view opens it, not the last one.
    view = reopen(view, '#task=t10');
    await waitFor(() => expect(header().textContent).toBe('Bump dependencies'));
    // Left on Home, the bare address opens Home.
    navigate('');
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    reopen(view);
    await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(window.location.hash).toBe('');
  });

  test('a tab that takes focus makes its own view the last one, over a view another tab moved to', async () => {
    const view = renderApp('#task=t4');
    await waitFor(() => expect(header().textContent).toBe('Bump GitHub Actions pins'));
    // Another tab of this browser moved to another Thread, then closed.
    localStorage.setItem('uam.lastView', JSON.stringify('#task=t10'));
    window.dispatchEvent(new FocusEvent('focus'));
    expect(JSON.parse(localStorage.getItem('uam.lastView')!)).toBe('#task=t4');
    view.unmount();
    history.replaceState(null, '', '/');
    renderApp();
    await waitFor(() => expect(header().textContent).toBe('Bump GitHub Actions pins'));
    expect(window.location.hash).toBe('#task=t4');
  });

  test('switching Threads keeps the old one on screen until the new one renders: no skeleton between them', async () => {
    const { user } = renderApp('#task=t3');
    const side = await sidebar();
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const skeleton = seen((el) => el.matches('[aria-label="Loading conversation"]'));
    await user.click(
      side.getByRole('button', { name: /^Remove unused exports across packages.*unified-agent-manager/ }),
    );
    await waitFor(() => expect(header().textContent).toBe('Remove unused exports across packages'));
    expect(skeleton()).toBe(false);
  });

  test('a slow first load shows the skeleton with its own loading line, never the veil over it', async () => {
    renderApp('?slow=150#task=t3');
    const veil = seen((el) => el.matches('[class~="bg-canvas/70"]'));
    expect(await screen.findByText('Loading the conversation…')).toBeTruthy();
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(veil()).toBe(false);
  });

  test('a slow first load with no Thread selected shows a plain loading pane, not a conversation one', async () => {
    renderApp('?slow=150');
    expect(await screen.findByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByLabelText('Loading conversation')).toBeNull();
    expect(screen.queryByText('Loading the conversation…')).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
  });

  test('a stream the service refuses shows the reconnecting banner once it lasts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    renderApp('#task=gone');
    expect(await screen.findByLabelText('Loading conversation')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await screen.findAllByText('Connection lost, reconnecting. Work continues on the server.');
    const statuses = within(screen.getByRole('main')).getAllByRole('status');
    expect(statuses.some((s) => s.textContent?.includes('Connection lost, reconnecting.'))).toBe(true);
  });

  test('Ctrl+B collapses the sidebar to its rail and brings it back, remembered per browser', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Control>}b{/Control}');
    await waitFor(() => expect(shownThreads()).toBeNull());
    expect(localStorage.getItem('uam.sidebar')).toBe('false');
    await user.click(
      within(screen.getByRole('navigation', { name: 'Sidebar' })).getByRole('button', { name: /^Show sidebar/ }),
    );
    await waitFor(() => expect(shownThreads()).not.toBeNull());
    expect(localStorage.getItem('uam.sidebar')).toBe('true');
    expect(screen.queryByRole('navigation', { name: 'Sidebar' })).toBeNull();
  });

  test('the gear opens Settings in the pane, kept in the URL as #settings', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    expect(window.location.hash).toBe('#settings');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(hasHeading('Settings')).toBe(false));
    expect(window.location.hash).toBe('');
  });

  test('moving between views adds history entries, and Back and an edited fragment show their view', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const start = history.length;
    await user.click(side.getByRole('button', { name: /^Doctor: add terminal line.*unified-agent-manager/ }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t3'));
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(window.location.hash).toBe('#settings'));
    expect(history.length).toBe(start + 2);
    // Back: the browser restores the fragment and reports it.
    history.replaceState(null, '', '/#task=t3');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(history.length).toBe(start + 2);
    // An edited fragment opens Settings or Routines.
    history.pushState(null, '', '/#settings');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    history.pushState(null, '', '/#routines');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(header().textContent).toBe('Routines'));
  });

  test('a fragment that opens a view over the Thread closes the Thread reader floating outside the pane', async () => {
    const { user } = await openTask('t8');
    await openSubagentIndex(user);
    history.pushState(null, '', '/#routines');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="Agents and commands"]')).toBeNull());
    await waitFor(() => expect(header().textContent).toBe('Routines'));
  });

  test('a fragment the app does not know is replaced, not added', async () => {
    renderApp('#nothing-here');
    await sidebar();
    const start = history.length;
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(history.length).toBe(start);
  });

  test('Esc closes Settings, the × closes Routines, and focus goes back to the button that opened them', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const gear = side.getByRole('button', { name: 'Settings' });
    await user.click(gear);
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    await user.click(screen.getByRole('searchbox', { name: 'Find a setting' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(hasHeading('Settings')).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(gear));
    const opener = side.getByRole('button', { name: 'New thread' });
    await user.click(opener);
    await user.click(await screen.findByRole('button', { name: 'All routines' }));
    await waitFor(() => expect(header().textContent).toBe('Routines'));
    await user.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(hasHeading('Routines')).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  test('Settings covers the Thread, which stays mounted and comes back as it was; its Alt+P stands back meanwhile', async () => {
    const { user } = await openTask('t3');
    const section = screen.getByRole('region', { name: 'Conversation' });
    const fold = within(section).getAllByRole('button', { expanded: false, name: /this turn's details$/ })[0];
    await user.click(fold);
    await waitFor(() => expect(fold.getAttribute('aria-expanded')).toBe('true'));
    const side = await sidebar();
    expect(document.querySelector('nav[aria-label="Threads"] [aria-current="true"]')?.textContent).toContain(
      'Doctor: add terminal line',
    );
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    expect(section.closest('[inert][aria-hidden="true"]')).not.toBeNull();
    // The modal keeps the selected row in place while taking the background out of keyboard navigation.
    const behind = document.querySelector('nav[aria-label="Threads"] [aria-current="true"]');
    expect(behind?.textContent).toContain('Doctor: add terminal line');
    expect(behind?.closest('[inert], [aria-hidden="true"]')).toBeTruthy();
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    screen.getByRole('searchbox', { name: 'Find a setting' }).focus();
    for (let i = 0; i < 4; i++) {
      await user.tab({ shift: true });
      await waitFor(() => expect(settings.contains(document.activeElement)).toBe(true));
    }
    await user.keyboard('{Alt>}p{/Alt}');
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.querySelector('[role="dialog"][aria-label="Go to file"]')).toBeNull();
    await user.click(screen.getByRole('searchbox', { name: 'Find a setting' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(hasHeading('Settings')).toBe(false));
    expect(screen.getByRole('region', { name: 'Conversation' })).toBe(section);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('nav[aria-label="Threads"] [aria-current="true"]')?.textContent).toContain(
      'Doctor: add terminal line',
    );
  });
});

describe('sidebar list keyboard', () => {
  // Every control of the list, the rows and their small buttons alike.
  const controls = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        'nav[aria-label="Threads"] ul button, nav[aria-label="Threads"] #sidebar-shelf',
      ),
    );
  const row = (id: string) => taskRow(id, document.querySelector('nav[aria-label="Threads"]')!)!;

  test('the list is one tab stop; End reaches the Settled shelf and arrows move from it', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const stops = () => [...new Set(controls())].filter((el) => el.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    const settles = side.getAllByRole('button', { name: /^Settle / });
    expect(settles.length).toBeGreaterThan(0);
    for (const settle of settles) expect(settle.tabIndex).toBe(-1);
    stops()[0].focus();
    await user.keyboard('{End}');
    const settled = side.getByRole('button', { name: /^Settled/ });
    expect(document.activeElement).toBe(settled);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).not.toBe(settled);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(settled);
    // The stop follows focus.
    await waitFor(() => expect(stops()).toEqual([settled]));
  });

  test("a row's Settle is reached with Right and left with Left", async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const [settle] = side.getAllByRole('button', { name: /^Settle / });
    const own = settle.closest(':has(> [data-task-row])')!.querySelector<HTMLElement>('[data-task-row]')!;
    own.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(settle);
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(own);
  });

  test('settling from the keyboard hands focus to the row now in its place and flashes the closed Settled header', async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    const { user } = renderApp();
    const side = await sidebar();
    const next = row('t9').closest('li')!.nextElementSibling!.querySelector<HTMLElement>('[data-task-row]')!;
    row('t9').focus();
    await user.keyboard('{ArrowRight}{Enter}');
    await waitFor(() =>
      expect(document.querySelector('ul[aria-label="Unsettled threads"] [data-task-row="t9"]')).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(side.getByRole('button', { name: /^Settled/ }).parentElement!.hasAttribute('data-nd-flash')).toBe(true);
  });

  test('F2 renames a row in place, and Enter or Esc hands focus back to the row', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    row('t3').focus();
    await user.keyboard('{F2}');
    expect(document.activeElement).toBe(await side.findByRole('textbox', { name: 'Thread name' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(row('t3')));
    await user.keyboard('{F2}');
    await side.findByRole('textbox', { name: 'Thread name' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(row('t3')));
  });

  test('a double-click on a row that is not open keeps its rename once the Thread opens', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.dblClick(row('t9'));
    await waitFor(() => expect(header().textContent).toBe('Draft release notes'));
    await screen.findByRole('textbox', { name: 'Message' });
    expect(document.activeElement).toBe(side.getByRole('textbox', { name: 'Thread name' }));
  });

  test("search opens on the sidebar's icon, lists its matches, opens the first with Enter, and starts empty again", async () => {
    const { user } = renderApp();
    const { box, dialog } = await openSearch(user);
    expect(document.activeElement).toBe(box);
    await fill(user, box, 'zzzz-no-such-task');
    expect(dialog.getByText('No thread names match')).toBeTruthy();
    await user.clear(box);
    await fill(user, box, 'Doctor: add terminal');
    const found = await dialog.findByRole('list', { name: 'Matching threads' });
    // One thread; the group that names the state holds it.
    expect(found.querySelectorAll('[data-task-row]')).toHaveLength(1);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="Search threads"]')).toBeNull());
    expect((await openSearch(user)).box).toHaveProperty('value', '');
  });
});

describe('collapsed sidebar rail', () => {
  /** The app with the sidebar collapsed, once the Projects have loaded onto the rail. */
  async function rail() {
    localStorage.setItem('uam.sidebar', 'false');
    const rendered = renderApp();
    const nav = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    await nav.findByRole('button', { name: 'New thread' });
    return { ...rendered, nav };
  }

  test('its mark shows the sidebar, Needs you is a separate Home button, and focus follows the toggle', async () => {
    const { user, nav } = await rail();
    expect(shownThreads()).toBeNull();
    const needsYou = nav.getByRole('button', { name: 'Needs you, 7' });
    expect(needsYou.getAttribute('aria-current')).toBe('page');
    await user.click(nav.getByRole('button', { name: 'Show sidebar' }));
    const side = await sidebar();
    await waitFor(() => expect(document.activeElement?.id).toBe('sidebar-hide'));
    await user.click(side.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('sidebar-show'));
    expect(document.activeElement?.closest('nav')?.getAttribute('aria-label')).toBe('Sidebar');
  });

  test('clicking Needs you on the collapsed rail opens Home without expanding the sidebar', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = renderApp('#task=t3');
    const nav = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(nav.getByRole('button', { name: 'Needs you, 7' }));
    await waitFor(() => expect(header().textContent).toBe('Needs you 7'));
    expect(window.location.hash).toBe('');
    expect(shownThreads()).toBeNull();
    expect(nav.getByRole('button', { name: 'Needs you, 7' }).getAttribute('aria-current')).toBe('page');
  });

  test('the ring lists only working threads and opens a selection without expanding the sidebar', async () => {
    const { user, nav } = await rail();
    const ring = nav.getByRole('button', { name: '4 working' });
    // The number stands in the ring; the word is in its tip and its name.
    expect(ring.textContent).toBe('4');
    await user.click(ring);
    const list = within(await screen.findByRole('dialog', { name: 'Working now' }));
    expect(list.getByText('4 threads')).toBeTruthy();
    expect(list.getAllByRole('button')).toHaveLength(4);
    expect(list.getByText('Audit every package for dead exports')).toBeTruthy();
    await user.click(list.getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await waitFor(() => expect(header().textContent).toBe('Fix re-attach redraw regression'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Working now' })).toBeNull());
    expect(shownThreads()).toBeNull();
  });

  test('All threads opens a thread without expanding the sidebar', async () => {
    const { user, nav } = await rail();
    const threads = nav.getByRole('button', { name: 'All threads' });
    expect(threads.textContent).toBe('');
    await user.hover(threads);
    // The code of the popover came with the pointer; a browser tells the button again that the pointer is on it.
    await waitFor(() => expect(threads.isConnected).toBe(false));
    await user.hover(nav.getByRole('button', { name: 'All threads' }));
    const filter = await screen.findByRole('searchbox', { name: 'Filter threads' });
    await user.type(filter, 'Doctor');
    const popup = within(screen.getByRole('dialog', { name: 'All threads' }));
    await user.click(await popup.findByRole('button', { name: /Doctor: add terminal line/ }));
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(shownThreads()).toBeNull();
    expect(nav.getByRole('button', { name: 'All threads' }).textContent).toBe('');
  });

  test("New task opens the palette and the chosen project's draft", async () => {
    const { user, nav } = await rail();
    await user.click(nav.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread in notes-site'));
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
  });

  test('Search keeps the chosen project across sidebar widths', async () => {
    const { user, nav } = await rail();
    const button = nav.getByRole('button', { name: 'Search threads' });
    await user.click(button);
    await fill(user, await screen.findByRole('searchbox', { name: 'Search threads' }), 'notes');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: /^Remove .*notes-site$/ })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(button.getAttribute('aria-description')).toBe('Search in notes-site'));
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
    await user.click(nav.getByRole('button', { name: /^Show sidebar/ }));
    expect((await screen.findByRole('button', { name: 'Search threads in notes-site' })).textContent).toBe(
      'notes-site',
    );
  });

  test('the eight rail controls include Search, which opens a thread without expanding', async () => {
    const { user, nav } = await rail();
    const search = nav.getByRole('button', { name: 'Search threads' });
    expect(nav.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Show sidebar',
      'New thread',
      'Search threads',
      'Needs you, 7',
      'All threads',
      '4 working',
      'Usage96%',
      'Settings',
    ]);
    await user.click(search);
    await fill(user, await screen.findByRole('searchbox', { name: 'Search threads' }), 'Doctor: add terminal');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(screen.getByRole('navigation', { name: 'Sidebar' })).toBeTruthy();
  });

  test('Add project opens the Add project dialog', async () => {
    const { user, nav } = await rail();
    await user.click(nav.getByRole('button', { name: 'New thread' }));
    await user.click(await screen.findByRole('button', { name: 'Add project' }));
    expect(await screen.findByRole('dialog', { name: 'Choose a project folder' })).toBeTruthy();
  });

  test('Settings and the connection sit at its foot', async () => {
    const { user, nav } = await rail();
    expect(nav.getByRole('status').textContent).toContain('Connected');
    const gear = nav.getByRole('button', { name: 'Settings' });
    await user.click(gear);
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    expect(gear.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('navigation', { name: 'Sidebar' })).toBeNull();
  });
});

test('a link opened while the page still starts shows its Thread, and the first view is not written over it', () => {
  const none = vi.fn();
  const select = vi.fn();
  const pushView = { current: false };
  function View() {
    useHashRoute({
      pushView,
      selectedId: null,
      shownAgent: null,
      settingsOpen: false,
      routinesFor: null,
      newTaskFor: null,
      select,
      showSettings: none,
      showRoutines: none,
      startTask: none,
      setAgentView: none,
    });
    // After the first render has read the address, before the page listens to it.
    useLayoutEffect(() => {
      window.location.hash = '#task=late';
    }, []);
    return null;
  }
  const replaced = vi.spyOn(history, 'replaceState');
  onTestFinished(() => replaced.mockRestore());
  render(<View />);
  expect(replaced).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith('late');
});
