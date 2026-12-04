import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, readOnly } from '../../src/api';
import * as data from '../../src/mock/data';
import { openSubagentIndex, openTask, openSearch, renderApp, sidebar } from './render';

const header = () => screen.getByRole('heading', { level: 1 });

/** Watches the page from now on; the returned check says whether an element matching `match` was ever added. */
function seen(match: (el: Element) => boolean) {
  let found = false;
  const check = (records: MutationRecord[]) => {
    for (const r of records) for (const n of r.addedNodes) if (n instanceof Element && [n, ...n.querySelectorAll('*')].some(match)) found = true;
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  return () => {
    check(observer.takeRecords());
    return found;
  };
}

describe('app shell', () => {
  test('lists the projects and tasks, with the Home launcher in the main pane', async () => {
    renderApp();
    const side = await sidebar();
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(side.getByRole('button', { name: /Fix re-attach redraw regression/ })).toBeTruthy();
    // Archived Tasks are in Settings → Archived, not on a shelf.
    expect(side.queryByRole('button', { name: /^Archived/ })).toBeNull();
    expect(side.getByRole('status').textContent).toContain('Connected');
    // Seven tasks wait for the user: two for permission, five for an answer.
    expect(document.title).toBe('(7) UAM');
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
    await user.click(side.getByRole('button', { name: /unified-agent-manager.*Doctor: add terminal line/ }));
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

  test('switching Threads keeps the old one on screen until the new one renders: no skeleton between them', async () => {
    const { user } = renderApp('#task=t3');
    const side = await sidebar();
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const skeleton = seen((el) => el.matches('[aria-label="Loading conversation"]'));
    await user.click(side.getByRole('button', { name: /unified-agent-manager.*Remove unused exports across packages/ }));
    await waitFor(() => expect(header().textContent).toBe('Remove unused exports across packages'));
    expect(skeleton()).toBe(false);
  });

  test('a slow first load shows the skeleton with its own loading line, never the veil over it', async () => {
    renderApp('?slow=1000#task=t3');
    const veil = seen((el) => el.matches('[class~="bg-canvas/70"]'));
    expect(await screen.findByText('Loading the conversation…')).toBeTruthy();
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    expect(veil()).toBe(false);
  });

  test('a stream the service refuses shows the reconnecting banner once it lasts', async () => {
    renderApp('#task=gone');
    expect(await screen.findByLabelText('Loading conversation')).toBeTruthy();
    await screen.findAllByText('Connection lost, reconnecting. Work continues on the server.');
    const statuses = within(screen.getByRole('main')).getAllByRole('status');
    expect(statuses.some((s) => s.textContent?.includes('Connection lost, reconnecting.'))).toBe(true);
  });

  test('Ctrl+B collapses the sidebar to its rail and brings it back, remembered per browser', async () => {
    const { user } = renderApp();
    await sidebar();
    const list = document.querySelector('aside > [aria-hidden]')!;
    await user.keyboard('{Control>}b{/Control}');
    await waitFor(() => expect(list.getAttribute('aria-hidden')).toBe('true'));
    expect(localStorage.getItem('uam.sidebar')).toBe('false');
    await user.click(within(screen.getByRole('navigation', { name: 'Sidebar' })).getByRole('button', { name: /^Show sidebar/ }));
    await waitFor(() => expect(list.getAttribute('aria-hidden')).toBe('false'));
    expect(localStorage.getItem('uam.sidebar')).toBe('true');
    expect(screen.queryByRole('navigation', { name: 'Sidebar' })).toBeNull();
  });

  test('the gear opens Settings in the pane, kept in the URL as #settings', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    expect(window.location.hash).toBe('#settings');
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull());
    expect(window.location.hash).toBe('');
  });

  test('moving between views adds history entries, and Back and an edited fragment show their view', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const start = history.length;
    await user.click(side.getByRole('button', { name: /unified-agent-manager.*Doctor: add terminal line/ }));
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
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Agents and commands' })).toBeNull());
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
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(gear));
    const routines = side.getByRole('button', { name: 'Routines' });
    await user.click(routines);
    await waitFor(() => expect(header().textContent).toBe('Routines'));
    await user.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Routines' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(routines));
  });

  test('Settings covers the Thread, which stays mounted and comes back as it was; its Alt+P stands back meanwhile', async () => {
    const { user } = await openTask('t3');
    const section = screen.getByRole('region', { name: 'Conversation' });
    const fold = within(section).getByRole('button', { expanded: false, name: /activity of this turn/ });
    await user.click(fold);
    await waitFor(() => expect(fold.getAttribute('aria-expanded')).toBe('true'));
    const side = await sidebar();
    expect(document.querySelector('nav[aria-label="Threads"] [aria-current="true"]')?.textContent).toContain('Doctor: add terminal line');
    await user.click(side.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    expect(section.closest('[inert][aria-hidden="true"]')).not.toBeNull();
    // While Settings is open, no Thread row stays highlighted as current.
    expect(document.querySelectorAll('nav[aria-label="Threads"] [aria-current="true"]')).toHaveLength(0);
    await user.keyboard('{Alt>}p{/Alt}');
    await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(screen.queryByRole('dialog', { name: 'Go to file' })).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Conversation' })).toBe(section);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('nav[aria-label="Threads"] [aria-current="true"]')?.textContent).toContain('Doctor: add terminal line');
  });
});

describe('sidebar list keyboard', () => {
  const navRows = () => Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="Threads"] [data-nav]'));

  test('the list is one tab stop; End reaches the Settled shelf and arrows move from it', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const stops = () => navRows().filter((el) => el.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    const settles = document.querySelectorAll<HTMLElement>('nav[aria-label="Threads"] [data-settle]');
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

  test('a row\'s Settle is reached with Right and left with Left', async () => {
    const { user } = renderApp();
    await sidebar();
    const settle = document.querySelector<HTMLElement>('nav[aria-label="Threads"] [data-settle]')!;
    const row = settle.closest('[data-task-row]')!.querySelector<HTMLElement>('[data-nav]')!;
    row.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(settle);
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(row);
  });

  test('settling from the keyboard hands focus to the row now in its place and flashes the closed Settled header', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const row = document.querySelector<HTMLElement>('[data-task-row="t9"] [data-nav]')!;
    const next = row.closest('li')!.nextElementSibling!.querySelector<HTMLElement>('[data-nav]')!;
    row.focus();
    await user.keyboard('{ArrowRight}{Enter}');
    await waitFor(() => expect(document.querySelector('ul[aria-label="Unsettled threads"] [data-task-row="t9"]')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(side.getByRole('button', { name: /^Settled/ }).classList.contains('animate-flash')).toBe(true);
  });

  test('F2 renames a row in place, and Enter or Esc hands focus back to the row', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const row = () => document.querySelector<HTMLElement>('[data-task-row="t3"] [data-nav]')!;
    row().focus();
    await user.keyboard('{F2}');
    expect(document.activeElement).toBe(await side.findByRole('textbox', { name: 'Thread name' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(row()));
    await user.keyboard('{F2}');
    await side.findByRole('textbox', { name: 'Thread name' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(row()));
  });

  test('a double-click on a row that is not open keeps its rename once the Thread opens', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.dblClick(document.querySelector<HTMLElement>('[data-task-row="t9"] [data-nav]')!);
    await waitFor(() => expect(header().textContent).toBe('Draft release notes'));
    await screen.findByRole('textbox', { name: 'Message' });
    expect(document.activeElement).toBe(side.getByRole('textbox', { name: 'Thread name' }));
  });

  test('search opens on the sidebar\'s icon, counts its matches in words, opens the first with Enter, and starts empty again', async () => {
    const { user } = renderApp();
    const { box, dialog } = await openSearch(user);
    expect(document.activeElement).toBe(box);
    await user.type(box, 'zzzz-no-such-task');
    expect(dialog.getByText('No thread names match')).toBeTruthy();
    await user.clear(box);
    await user.type(box, 'Doctor: add terminal');
    expect(await dialog.findByText('1 matching thread')).toBeTruthy();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Doctor: add terminal line'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search threads' })).toBeNull());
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

  test('its mark shows the sidebar, carries the Needs you count, and focus follows the toggle', async () => {
    const { user, nav } = await rail();
    expect(screen.queryByRole('navigation', { name: 'Threads' })).toBeNull();
    await user.click(nav.getByRole('button', { name: 'Show sidebar, 7 need you' }));
    const side = await sidebar();
    await waitFor(() => expect(document.activeElement?.id).toBe('sidebar-hide'));
    await user.click(side.getByRole('button', { name: /^Hide sidebar/ }));
    await waitFor(() => expect(document.activeElement?.id).toBe('sidebar-show'));
    expect(document.activeElement?.closest('nav')?.getAttribute('aria-label')).toBe('Sidebar');
  });

  test('New task opens the palette and the chosen project\'s draft', async () => {
    const { user, nav } = await rail();
    await user.click(nav.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread'));
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
  });

  test('Projects opens the project filter, and the choice is the sidebar\'s', async () => {
    const { user, nav } = await rail();
    await user.click(nav.getByRole('button', { name: 'Project filter: all projects' }));
    const search = await screen.findByRole('combobox', { name: 'Search projects' });
    await user.type(search, 'notes');
    await user.keyboard('{Enter}');
    expect(await nav.findByRole('button', { name: 'Project filter: notes-site' })).toBeTruthy();
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
    await user.click(nav.getByRole('button', { name: /^Show sidebar/ }));
    expect(await screen.findByRole('button', { name: 'Project filter: notes-site' })).toBeTruthy();
  });

  test('Add project opens the Add project dialog', async () => {
    const { user, nav } = await rail();
    await user.click(nav.getByRole('button', { name: 'Add project' }));
    expect(await screen.findByRole('dialog', { name: 'Choose a project folder' })).toBeTruthy();
  });

  test('Settings and the connection sit at its foot', async () => {
    const { user, nav } = await rail();
    expect(nav.getByRole('status').textContent).toContain('Connected');
    await user.click(nav.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(header().textContent).toBe('Settings'));
    expect(nav.getByRole('button', { name: 'Settings' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('new task', () => {
  test('New task picks a project, and the first Send creates the task and opens it', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread'));
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Message' });
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.type(box, 'Add a sitemap');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const log = within(await screen.findByRole('log'));
    expect(await log.findByText('Add a sitemap')).toBeTruthy();
  });

  test('a first message of only an attachment creates the task and sends it without text', async () => {
    const { user, mock } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread'));
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const log = within(await screen.findByRole('log'));
    expect(await log.findByTitle('Open build.log')).toBeTruthy();
    const sent = mock.received.filter((r) => r.route === 'prompt');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.text).toBe('');
    expect(sent[0].body.attachments).toHaveLength(1);
  });

  test('Alt+N opens the palette; Escape closes it', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Alt>}n{/Alt}');
    const palette = await screen.findByRole('dialog');
    expect(within(palette).getAllByRole('option').length).toBeGreaterThanOrEqual(3);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('the palette opens on a highlighted Project; arrows move it and Enter opens that Project\'s draft', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Alt>}n{/Alt}');
    const palette = within(await screen.findByRole('dialog'));
    const search = palette.getByRole('combobox', { name: 'Search projects' });
    await waitFor(() => expect(document.activeElement).toBe(search));
    const options = palette.getAllByRole('option');
    const at = () => options.findIndex((o) => o.id === search.getAttribute('aria-activedescendant'));
    await waitFor(() => expect(at()).toBeGreaterThanOrEqual(0));
    const next = Math.min(at() + 1, options.length - 1);
    await user.keyboard('{ArrowDown}');
    expect(at()).toBe(next);
    const name = options[next].querySelector('[title]')!.previousElementSibling!.textContent!;
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('New thread'));
    expect(screen.getByText(`New thread in ${name}`)).toBeTruthy();
  });

  test('palette numbers stay with their project while searching, and no match offers Add project', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Alt>}n{/Alt}');
    const palette = within(await screen.findByRole('dialog'));
    const last = palette.getAllByRole('option').at(-1)!;
    const name = last.querySelector('[title]')!.previousElementSibling!.textContent!;
    const key = within(last).getByText(/^Alt\+\d$/).textContent;
    const search = palette.getByRole('combobox', { name: 'Search projects' });
    await user.type(search, name);
    expect(palette.getAllByRole('option')).toHaveLength(1);
    expect(within(palette.getByRole('option')).getByText(/^Alt\+\d$/).textContent).toBe(key);
    await user.type(search, 'zzzz');
    await user.click(palette.getByRole('button', { name: 'Add project' }));
    expect(await screen.findByRole('dialog', { name: 'Choose a project folder' })).toBeTruthy();
  });

  test('Alt+N in the terminal stays with the shell', async () => {
    renderApp();
    await sidebar();
    // xterm.js lets a key it does not handle bubble from its textarea, as with Option+N on macOS.
    const term = document.body.appendChild(document.createElement('div'));
    term.className = 'xterm';
    const input = term.appendChild(document.createElement('textarea'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Dead', code: 'KeyN', altKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
    term.remove();
  });
});

describe('task lifecycle', () => {
  async function openMenu(user: ReturnType<typeof renderApp>['user']) {
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    return screen.findByRole('menu');
  }

  test('settle then reopen from the header menu', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    // Its folder's counts do not decide: Settle asks the service, whose refusal asks first.
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Settle' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' })).getByRole('button', { name: 'Settle anyway' }));
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Reopen' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
  });

  test('archive asks first, then the task is read-only; delete removes it', async () => {
    const { user } = renderApp('#task=t10');
    await waitFor(() => expect(header().textContent).toBe('Bump dependencies'));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Archive' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Archive this thread?' });
    await user.click(within(confirm).getByRole('button', { name: 'Archive thread' }));
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Delete' }));
    const del = await screen.findByRole('alertdialog', { name: /Delete “Bump dependencies”\?/ });
    await user.click(within(del).getByRole('button', { name: 'Delete thread' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('button', { name: /Bump dependencies/ })).toBeNull();
  });

  test('close conversation confirms first', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Close conversation' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Close this conversation?' });
    await user.click(within(confirm).getByRole('button', { name: 'Close conversation' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Close conversation' })).toBeNull();
  });

  test('rename in the header saves the new name', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(screen.getByRole('button', { name: 'Rename thread' }));
    const input = await screen.findByRole('textbox', { name: 'Thread name' });
    await user.clear(input);
    await user.type(input, 'Doctor terminal row{Enter}');
    await waitFor(() => expect(header().textContent).toBe('Doctor terminal row'));
  });

  test.each([
    { saved: 'Name changed elsewhere', requests: 0, name: 'the latest name' },
    { saved: 'Doctor: add terminal line', requests: 1, name: 'the previous name' },
  ])('rename uses the latest session when the open editor saves $name', async ({ saved, requests }) => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(screen.getByRole('button', { name: 'Rename thread' }));
    const input = await screen.findByRole('textbox', { name: 'Thread name' });
    const fetch = vi.spyOn(window, 'fetch');
    try {
      // Another client updates the summary while this editor keeps its original text.
      await act(async () => { await api.rename('t3', 'Name changed elsewhere'); });
      await waitFor(() => expect(document.querySelector('[data-task-row="t3"]')?.textContent).toContain('Name changed elsewhere'));
      expect(input).toHaveProperty('value', 'Doctor: add terminal line');
      fetch.mockClear();

      await user.clear(input);
      await user.type(input, `${saved}{Enter}`);
      await waitFor(() => expect(header().textContent).toBe(saved));
      const patches = fetch.mock.calls.filter(([url, options]) => String(url).endsWith('/api/sessions/t3') && options?.method === 'PATCH');
      expect(patches).toHaveLength(requests);
      if (requests) expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ name: saved });
    } finally {
      fetch.mockRestore();
    }
  });

  test('Regenerate title replaces the name with the new title, is disabled while it is made, and a refusal is the notice line', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const item = async () => within(await openMenu(user)).getByRole('menuitem', { name: 'Regenerate title' });
    await user.click(await item());
    // While the title is made the item waits: a second request would be refused.
    await waitFor(async () => expect((await item()).getAttribute('aria-disabled')).toBe('true'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(header().textContent).toBe('Regenerated title'), { timeout: 3000 });
    vi.spyOn(api, 'regenerateTitle').mockRejectedValueOnce(new ApiError(422, 'no model can title this thread'));
    await user.click(await item());
    expect(await screen.findByText(/Could not regenerate the title: no model can title this thread/)).toBeTruthy();
  });

  test('a busy task cannot be settled and says why', async () => {
    const { user } = renderApp('#task=t1');
    await waitFor(() => expect(header().textContent).toBe('Fix re-attach redraw regression'));
    const menu = await openMenu(user);
    expect(within(menu).getByRole('menuitem', { name: /^Settle/ }).getAttribute('aria-disabled')).toBe('true');
    expect(document.querySelector('[data-task-row="t1"] [data-settle]')).toBeNull();
    // Settle and Archive are disabled for the same reason: it shows once and describes both.
    const reason = within(menu).getByText(/Stop the turn, answer what is waiting/);
    expect(reason.id).toBeTruthy();
    for (const name of [/^Settle/, /^Archive$/]) expect(within(menu).getByRole('menuitem', { name }).getAttribute('aria-describedby')).toBe(reason.id);
  });
});

describe('phone drawer', () => {
  test('mounts its first rows while closed once the page is idle, the rest once open, then keeps the list while closed: skipped, out of reach and unread', async () => {
    const width = window.innerWidth;
    onTestFinished(() => { window.innerWidth = width; });
    window.innerWidth = 390;
    const state = data.seed();
    const base = state.tasks.find((t) => t.id === 't3')!;
    for (let i = 0; i < 60; i++) state.tasks.push({ ...structuredClone(base), id: `more-${i}`, name: `More ${i}` });
    vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => { vi.restoreAllMocks(); });
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
    const toggle = screen.getByRole('button', { name: /^Show sidebar/ });
    // Once the page is idle the closed drawer mounts the rows that fill it, so the first opening only slides it in;
    // the rest wait for it to open, or the opening would style and lay them all out at once.
    const listed = () => document.querySelectorAll('ul[aria-label="Unsettled threads"] > li').length;
    await waitFor(() => expect(listed()).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(listed()).toBeLessThan(60);
    await user.click(toggle);
    const drawer = await screen.findByRole('dialog', { name: 'Projects' });
    const rows = () => drawer.querySelectorAll('ul[aria-label="Unsettled threads"] > li').length;
    await waitFor(() => expect(drawer.querySelectorAll('[data-task-row^="more-"]')).toHaveLength(60));
    // Rows mount in batches of 16, so the clones can all be in before the last batch of the rest.
    await waitFor(() => expect(rows()).toBe(state.tasks.filter((t) => !readOnly(t)).length));
    const all = rows();
    expect(all).toBeGreaterThan(60);
    await user.click(within(drawer).getByRole('button', { name: /^Hide sidebar/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Projects' })).toBeNull());
    expect(drawer.isConnected).toBe(true);
    expect(drawer.getAttribute('aria-hidden')).toBe('true');
    // Closed, it is no open popup: the page's shortcuts work again.
    expect(drawer.hasAttribute('data-popup')).toBe(false);
    expect(rows()).toBe(all);
    await user.click(toggle);
    expect(await screen.findByRole('dialog', { name: 'Projects' })).toBe(drawer);
    expect(drawer.hasAttribute('aria-hidden')).toBe(false);
  });

  test('Esc closes it every time and focus goes back to its toggle', async () => {
    const width = window.innerWidth;
    onTestFinished(() => { window.innerWidth = width; });
    window.innerWidth = 390;
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
    const toggle = screen.getByRole('button', { name: /^Show sidebar/ });
    for (let i = 0; i < 3; i++) {
      await user.click(toggle);
      const drawer = await screen.findByRole('dialog', { name: 'Projects' });
      // The drawer holds focus, not its Hide button: a tip shown there would take the first Esc.
      await waitFor(() => expect(document.activeElement).toBe(drawer));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Projects' })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(toggle));
    }
  });
});
