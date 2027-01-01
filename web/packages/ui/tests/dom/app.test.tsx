import { act, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { useHashRoute } from '../../src/lib/useHashRoute';
import { isBehind, onScreen } from './look';
import {
  composer,
  fill,
  findNewThread,
  newThreadIn,
  openProjects,
  openSearch,
  openPage,
  openTask,
  projectRow,
  renderApp,
  sectionRows,
  sidebar,
  taskRow,
} from './render';
const visibleH1s = () =>
  Array.from(document.querySelectorAll<HTMLElement>('h1')).filter((h) => !h.closest('[inert], [aria-hidden="true"]'));
const header = () => visibleH1s()[0] ?? screen.getByRole('heading', { level: 1 });
const hasHeading = (name: string) => visibleH1s().some((h) => h.textContent!.startsWith(name));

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
  return list?.closest('[inert], [data-behind], [data-below]') ? null : list;
};

describe('app shell', () => {
  test('lists the projects and tasks, with the Home launcher in the main pane', async () => {
    renderApp('', true);
    const side = await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
    expect(side.getByRole('button', { name: /Fix re-attach redraw regression/ })).toBeTruthy();
    // Archived Tasks are in Settings → Archived threads, not on a shelf.
    expect(side.queryByRole('button', { name: /^Archived/ })).toBeNull();
    expect(side.getByText('Connected')).toBeTruthy();
    // Seven tasks wait for the user: two for permission, five for an answer.
    expect(document.title).toBe('(9) UAM · 4 working');
  });

  test('a link to an unknown view lands on the home view', async () => {
    renderApp('#unknown=p1');
    await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(''));
  });

  test('opening a task from the sidebar shows it and keeps it in the URL', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(taskRow('t3')!);
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(window.location.hash).toBe('#task=t3');
    // Not a live region: streamed text would be read again on every delta; the status line announces.
    expect(
      screen.getByRole('region', { name: 'Conversation' }).closest('[aria-live], [role="log"], [role="status"]'),
    ).toBeNull();
    const log = within(screen.getByRole('region', { name: 'Conversation' }));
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
    navigate('#settings/models');
    await waitFor(() => expect(header().textContent).toBe('Models'));
    view = reopen(view);
    await waitFor(() => expect(header().textContent).toBe('Models'));
    // A link that names a view opens it, not the last one.
    view = reopen(view, '#task=t10');
    await waitFor(() => expect(header().textContent).toBe('Bump dependencies'));
    // Left on Home, the bare address opens Home.
    navigate('');
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
    reopen(view);
    await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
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

  test('a slow first load with no Thread selected shows that the list loads, not a conversation', async () => {
    renderApp('?slow=150');
    expect(await screen.findByRole('heading', { level: 1, name: 'Loading threads…' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Threads' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByLabelText('Loading conversation')).toBeNull();
    expect(screen.queryByText('Loading the conversation…')).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
  });

  test('a stream the service refuses shows the offline line once it lasts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    // Not a thread that is gone: the service has a fault of its own.
    vi.spyOn(api, 'session').mockRejectedValue(new ApiError(503, 'UAM is stopping'));
    onTestFinished(() => void vi.restoreAllMocks());
    renderApp('#task=gone');
    expect(await screen.findByLabelText('Loading conversation')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await screen.findAllByText('Offline, retrying. Work continues on the server.');
    const statuses = within(screen.getByRole('main')).getAllByRole('status');
    expect(statuses.some((s) => s.textContent?.includes('Offline, retrying.'))).toBe(true);
  });

  test('Ctrl+B collapses the sidebar to its rail and brings it back, remembered per browser', async () => {
    const { user } = renderApp('#task=t10');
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

  test('the gear opens Settings in the pane, kept in the URL with its page', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Features'));
    expect(window.location.hash).toBe('#settings/features');
    await user.click(screen.getByRole('button', { name: 'Close Settings' }));
    await waitFor(() => expect(hasHeading('Features')).toBe(false));
    expect(window.location.hash).toBe('');
  });

  test('moving between views adds history entries, and Back and an edited fragment show their view', async () => {
    const { user } = renderApp();
    await sidebar();
    const start = history.length;
    await user.click(taskRow('t3')!);
    await waitFor(() => expect(window.location.hash).toBe('#task=t3'));
    await user.click((await sidebar()).getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(window.location.hash).toBe('#settings/features'));
    expect(history.length).toBe(start + 2);
    // Back: the browser restores the fragment and reports it.
    history.replaceState(null, '', '/#task=t3');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(history.length).toBe(start + 2);
    // An edited fragment opens Settings or Routines.
    history.pushState(null, '', '/#settings');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(header().textContent).toBe('Features'));
    history.pushState(null, '', '/#routines');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(header().textContent).toMatch(/^Routines/));
  });

  test('a fragment that opens a view over the Thread closes the Work of the Thread over the page', async () => {
    const { user } = await openTask('t8');
    await openPage(user, 'Agents');
    history.pushState(null, '', '/#routines');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Work' })).toBeNull());
    await waitFor(() => expect(header().textContent).toMatch(/^Routines/));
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
    // Home gives its place to a view, and comes back with it: the same button has the focus again.
    const gear = async () => (await sidebar()).getByRole('button', { name: 'Settings' });
    await user.click(await gear());
    await waitFor(() => expect(header().textContent).toBe('Features'));
    await user.click(screen.getByRole('searchbox', { name: 'Find a setting' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(hasHeading('Features')).toBe(false));
    const back = await gear();
    await waitFor(() => expect(document.activeElement).toBe(back));
    await user.click((await openProjects(user)).getByRole('button', { name: 'Routines of unified-agent-manager' }));
    await waitFor(() => expect(header().textContent).toMatch(/^Routines/));
    await user.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(hasHeading('Routines')).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Projects: / })));
    // Beside a Thread the search opens over it, and what it found gives the focus back to its button.
    await user.click(taskRow('t3')!);
    const { box } = await openSearch(user);
    await user.type(box, 'dotfiles');
    await user.click(await screen.findByRole('button', { name: 'Routines: dotfiles' }));
    await waitFor(() => expect(header().textContent).toMatch(/^Routines/));
    await user.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(hasHeading('Routines')).toBe(false));
    const search = (await sidebar()).getByRole('button', { name: 'Search threads' });
    await waitFor(() => expect(document.activeElement).toBe(search));
  });

  test('Settings covers the Thread, which stays mounted and comes back as it was; its Alt+P stands back meanwhile', async () => {
    const { user } = await openTask('t3');
    const section = screen.getByRole('region', { name: 'Conversation' });
    const fold = section.querySelector<HTMLElement>('.nd-talk-open[aria-expanded="false"]')!;
    await user.click(fold);
    await waitFor(() => expect(fold.getAttribute('aria-expanded')).toBe('true'));
    const side = await sidebar();
    expect(onScreen('nav[aria-label="Threads"] [aria-current="true"]')[0]?.textContent).toContain(
      'Doctor: add terminal line',
    );
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Features'));
    expect(section.closest('[data-behind][aria-hidden="true"]')).not.toBeNull();
    // The thread list stays in view and in use, with the open thread; only the conversation is out of the way of the keys.
    const row = onScreen('nav[aria-label="Threads"] [aria-current="true"]')[0];
    expect(row?.textContent).toContain('Doctor: add terminal line');
    expect(row?.closest('[inert], [aria-hidden="true"]')).toBeNull();
    screen.getByRole('searchbox', { name: 'Find a setting' }).focus();
    for (let i = 0; i < 4; i++) {
      await user.tab({ shift: true });
      expect(section.contains(document.activeElement)).toBe(false);
    }
    await user.keyboard('{Alt>}p{/Alt}');
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.querySelector('[role="dialog"][aria-label="Go to file"]')).toBeNull();
    await user.click(screen.getByRole('searchbox', { name: 'Find a setting' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(hasHeading('Features')).toBe(false));
    expect(screen.getByRole('region', { name: 'Conversation' })).toBe(section);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(onScreen('nav[aria-label="Threads"] [aria-current="true"]')[0]?.textContent).toContain(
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
  const row = (id: string) => taskRow(id)!;
  /** Comes to a row by key: only then it shows its small buttons. */
  const toRow = async (user: User, id: string) => {
    row(id).focus();
    await user.keyboard('{ArrowUp}{ArrowDown}');
    expect(document.activeElement).toBe(row(id));
  };

  test('the list is one tab stop; End goes to its last row, and Tab from there to Settled', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const stops = () => [...new Set(controls())].filter((el) => el.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    stops()[0].focus();
    await user.keyboard('{End}');
    const last = controls().findLast((el) => el.matches('[data-key]'))!;
    expect(document.activeElement).toBe(last);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).not.toBe(last);
    // The stop follows focus. Its small buttons are stops too, only while it has the focus.
    await waitFor(() => expect(stops().filter((el) => el.matches('[data-key]'))).toEqual([document.activeElement]));
    const settled = side.getByRole('button', { name: /^Settled/ });
    // The small buttons of the row come first.
    for (let i = 0; i < 3 && document.activeElement !== settled; i++) await user.tab();
    expect(document.activeElement).toBe(settled);
  });

  test("a row's Settle is reached with Tab and left with Shift+Tab", async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await toRow(user, 't9');
    await user.tab();
    expect(document.activeElement).toBe(side.getByRole('button', { name: 'Settle' }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(row('t9'));
  });

  test('settling from the keyboard hands focus to Undo in the place of the row and flashes the closed Settled header', async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    const { user } = renderApp();
    const side = await sidebar();
    await toRow(user, 't9');
    await user.tab();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(document.querySelector('ul[aria-label="Unsettled threads"] [data-key="t9"]')).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Undo: Draft release notes, Settled'),
    );
    expect(side.getByRole('button', { name: /^Settled/ }).closest('[data-nd-flash]')).toBeTruthy();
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
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    await user.dblClick(row('t9'));
    await waitFor(() => expect(header().textContent).toBe('Draft release notes'));
    await screen.findByRole('textbox', { name: 'Message' });
    expect(document.activeElement).toBe(side.getByRole('textbox', { name: 'Thread name' }));
  });

  test('search has the place of its button, marks its first hit, which Enter opens, and starts empty again', async () => {
    const { user } = renderApp('#task=t10');
    const { box, page } = await openSearch(user);
    expect(document.activeElement).toBe(box);
    expect(screen.queryByRole('dialog')).toBeNull();
    await fill(user, box, 'zzzz-no-such-task');
    await waitFor(() => expect(header().textContent).toBe('Nothing found for “zzzz-no-such-task”'));
    expect(page.getByText(/^Searched: the names of \d+ threads/)).toBeTruthy();
    await user.clear(box);
    await fill(user, box, 'Doctor: add terminal');
    await waitFor(() => expect(sectionRows('Threads').map((el) => el.dataset.key)).toEqual(['t3']));
    expect(taskRow('t3')!.closest('[data-current]')).not.toBeNull();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search threads' })).toBeNull());
    expect((await openSearch(user)).box).toHaveProperty('value', '');
  });

  test('Escape goes back to the view before the search, with the focus on its button and nothing lost', async () => {
    const { user } = await openTask('t3');
    await user.type(composer(), 'half a message');
    const { box } = await openSearch(user);
    await user.type(box, 'release{ArrowDown}');
    // The field keeps the focus: the arrow keys only move the mark.
    expect(document.activeElement).toBe(box);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(window.location.hash).toBe('#task=t3');
    await waitFor(() => expect(document.activeElement?.id).toBe('search-threads'));
    expect(document.activeElement?.tagName).toBe('BUTTON');
    expect(composer().value).toBe('half a message');
  });
});

describe('collapsed sidebar rail', () => {
  /** The app with the sidebar collapsed, once the Projects have loaded onto the rail. */
  async function rail() {
    localStorage.setItem('uam.sidebar', 'false');
    const rendered = renderApp();
    await within(await screen.findByRole('navigation', { name: 'Sidebar' })).findByRole('button', {
      name: 'New thread',
    });
    return { ...rendered, nav: railOnScreen };
  }
  /** Home and the other views have a rail each, at the same place: this is the one that shows. */
  const railOnScreen = () => within(screen.getByRole('navigation', { name: 'Sidebar' }));

  test('its mark shows the sidebar, Home is a button of its own with the number, and focus follows the toggle', async () => {
    const { user, nav } = await rail();
    // Home has the list itself, whether the sidebar is closed or not.
    expect(shownThreads()).not.toBeNull();
    expect(nav().getByRole('button', { name: 'Home, 9 need you' }).getAttribute('aria-current')).toBe('page');
    await user.click(nav().getByRole('button', { name: 'Show sidebar' }));
    const side = await sidebar();
    await waitFor(() => expect(document.activeElement?.id).toBe('sidebar-hide'));
    await user.click(side.getByRole('button', { name: 'Hide sidebar' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('sidebar-show'));
    expect(document.activeElement?.closest('nav')?.getAttribute('aria-label')).toBe('Sidebar');
  });

  test('Home on the collapsed rail opens the list without expanding the sidebar', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = renderApp('#task=t3');
    await screen.findByRole('navigation', { name: 'Sidebar' });
    const nav = railOnScreen;
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(shownThreads()).toBeNull();
    await user.click(nav().getByRole('button', { name: 'Home, 9 need you' }));
    await waitFor(() => expect(header().textContent).toBe('All threads 20'));
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('navigation', { name: 'Sidebar' })).toBeTruthy();
    expect(nav().getByRole('button', { name: 'Home, 9 need you' }).getAttribute('aria-current')).toBe('page');
    // The list says it too, and the rail has what stands around it: once each.
    expect(screen.getAllByRole('button', { name: 'Settings' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull();
  });

  test('the ring opens the list with only the threads that work, and one of them without expanding the sidebar', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = renderApp('#task=t10');
    await screen.findByRole('navigation', { name: 'Sidebar' });
    const nav = railOnScreen;
    const ring = await nav().findByRole('button', { name: '4 working' });
    // The number stands in the ring; the word is in its tip and its name.
    expect(ring.textContent).toBe('4');
    await user.click(ring);
    await waitFor(() => expect(header().textContent).toBe('4 threads work'));
    expect(onScreen('nav[aria-label="Threads"] [data-key]')).toHaveLength(4);
    expect(taskRow('t22')).not.toBeNull();
    await user.click(taskRow('t1')!);
    await waitFor(() => expect(header().textContent).toBe('Fix re-attach redraw regression'));
    expect(shownThreads()).toBeNull();
  });

  test('All threads opens a thread without expanding the sidebar', async () => {
    const { user, nav } = await rail();
    const threads = nav().getByRole('button', { name: 'All threads' });
    expect(threads.textContent).toBe('');
    await user.hover(threads);
    const filter = await screen.findByRole('searchbox', { name: 'Filter threads' });
    // The code of the list came with the pointer, and the button is still the same one.
    expect(nav().getByRole('button', { name: 'All threads' })).toBe(threads);
    await user.type(filter, 'Doctor');
    const popup = within(screen.getByRole('dialog', { name: 'All threads' }));
    await user.click(await popup.findByRole('button', { name: /Doctor: add terminal line/ }));
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(shownThreads()).toBeNull();
    expect(nav().getByRole('button', { name: 'All threads' }).textContent).toBe('');
  });

  test('New thread opens its page, where another project is one press away', async () => {
    const { user, nav } = await rail();
    await user.click(nav().getByRole('button', { name: 'New thread' }));
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    expect(newThreadIn()).toBe('notes-site');
  });

  test('Search keeps the chosen project across sidebar widths', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = renderApp('#task=t10');
    await screen.findByRole('navigation', { name: 'Sidebar' });
    const nav = railOnScreen;
    const button = await nav().findByRole('button', { name: 'Search threads' });
    await user.click(button);
    await fill(user, await screen.findByRole('searchbox', { name: 'Search threads' }), 'notes-site');
    await waitFor(() => expect(sectionRows('Projects')).toHaveLength(1));
    // The first hit is the project: Enter searches in it.
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: /^Remove .*notes-site$/ })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search threads' })).toHaveProperty('value', '');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(button.getAttribute('aria-description')).toBe('Search in notes-site'));
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
    await user.click(nav().getByRole('button', { name: /^Show sidebar/ }));
    expect((await screen.findByRole('button', { name: 'Search threads in notes-site' })).textContent).toBe(
      'notes-site',
    );
  });

  test('the eight rail controls include Search, which opens a thread without expanding', async () => {
    const { user, nav } = await rail();
    const search = nav().getByRole('button', { name: 'Search threads' });
    expect(
      nav()
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ).toEqual([
      'Show sidebar',
      'New thread',
      'Search threads',
      'Home, 9 need you',
      'All threads',
      '4 working',
      'Usage96%',
      'Settings',
    ]);
    await user.click(search);
    const box = await screen.findByRole('searchbox', { name: 'Search threads' });
    await waitFor(() => expect(document.activeElement).toBe(box));
    await fill(user, box, 'Doctor: add terminal');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(screen.getByRole('navigation', { name: 'Sidebar' })).toBeTruthy();
  });

  test('Add project opens its page', async () => {
    const { user, nav } = await rail();
    await user.click(nav().getByRole('button', { name: 'New thread' }));
    await user.click(await projectRow(/^Add a project/));
    expect(await screen.findByRole('region', { name: 'Add a project' })).toBeTruthy();
  });

  test('Settings and the connection sit at its foot', async () => {
    const { user, nav } = await rail();
    expect(nav().getByRole('status').textContent).toContain('Connected');
    const gear = nav().getByRole('button', { name: 'Settings' });
    await user.click(gear);
    await waitFor(() => expect(header().textContent).toBe('Features'));
    expect(gear.getAttribute('aria-current')).toBe('page');
    expect(isBehind(screen.getByRole('navigation', { name: 'Sidebar' }))).toBe(false);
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
      page: null,
      newTaskFor: null,
      select,
      showPage: none,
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

test('the address of Settings without a page is completed, also when the same page is on screen again', () => {
  const none = vi.fn();
  const pushView = { current: false };
  function View({ shown }: { shown: string }) {
    useHashRoute({
      pushView,
      selectedId: null,
      shownAgent: null,
      page: { kind: 'settings', at: { page: shown } },
      newTaskFor: null,
      select: none,
      showPage: none,
      startTask: none,
      setAgentView: none,
    });
    return null;
  }
  history.replaceState(null, '', '/#settings/alerts');
  const view = render(<View shown="alerts" />);
  history.pushState(null, '', '/#settings');
  view.rerender(<View shown="alerts" />);
  expect(window.location.hash).toBe('#settings/alerts');
});
