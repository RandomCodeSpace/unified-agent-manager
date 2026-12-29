// Renders the real app the way main.tsx does under `vite dev ?mock`: the in-browser fake of the
// service (src/mock/install.ts) replaces fetch, EventSource and XMLHttpRequest first.
import { StrictMode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { UamApp } from '@uam/ui';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { forgetFiles } from '../../src/lib/filesAway';
import { rememberedTabs } from '../../src/lib/panelTabs';
import * as data from '../../src/mock/data';
import { install } from '../../src/mock/install';
// The app loads a Thread's code on need; read here once, it is there within a tick, as it is on an idle page.
import '../../src/components/Task';

/** Like ByText, including the original spelling inside an inline UAM mark. */
export const withUam = (expected: string | RegExp) => (_: string, el: Element | null) => {
  if (!el) return false;
  const text = Array.from(el.childNodes, (n) =>
    n.nodeType === Node.TEXT_NODE || (n instanceof Element && n.hasAttribute('data-uam-name')) ? n.textContent : '',
  )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return typeof expected === 'string' ? text === expected : expected.test(text);
};

/**
 * A user whose mouse has a place: each hover goes to a new point, as a real one does. happy-dom puts everything at 0,0,
 * where a tip takes the pointer for one that rests while the page moves below it.
 */
export function withMouse<U extends ReturnType<typeof userEvent.setup>>(user: U): U {
  let at = 0;
  return Object.assign(user, {
    hover: (target: Element) => user.pointer({ target, coords: { clientX: ++at, clientY: at } }),
    unhover: () => user.pointer({ target: document.body, coords: { clientX: ++at, clientY: at } }),
  });
}

/** What a check box, a radio button or a switch says of itself: a native one by its state, another by `aria-checked`. */
export const checked = (el?: Element | null) =>
  el instanceof HTMLInputElement ? String(el.checked) : el?.getAttribute('aria-checked');

/** A control that cannot be used now, native or not. */
export const off = (el: Element) => el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';

/** The visible words of a radio button: its label's when it is a native one. */
export const wordsOf = (el: Element) => (el instanceof HTMLInputElement ? el.labels?.[0] : el)?.textContent;

export function renderApp(hash = '', strict = false) {
  if (hash) history.replaceState(null, '', `/${hash}`);
  // As a page just loaded.
  rememberedTabs.clear();
  forgetFiles();
  const mock = install();
  // Under a stopped clock (clock.ts) its presses move the clock themselves.
  const user = withMouse(
    userEvent.setup({ advanceTimers: (ms) => void (vi.isFakeTimers() && vi.advanceTimersByTime(ms)) }),
  );
  const view = render(
    strict ? (
      <StrictMode>
        <UamApp />
      </StrictMode>
    ) : (
      <UamApp />
    ),
  );
  return { user, mock, ...view };
}

/** The mock with every ended Thread unread, as after a night with no page open. Call before renderApp; restoreAllMocks undoes it. */
export function seedUnread() {
  const state = data.seed();
  for (const t of state.tasks) if (['completed', 'failed', 'interrupted'].includes(t.state)) t.unread = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

export type User = ReturnType<typeof renderApp>['user'];

/** The sidebar landmark once the first snapshot has listed the Projects. */
export async function sidebar() {
  const nav = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('nav[aria-label="Threads"]');
    expect(el).not.toBeNull();
    return el!;
  });
  const aside = within(nav);
  await aside.findByRole('button', { name: /Fix re-attach redraw regression/ });
  return aside;
}

/** Opens the Thread search from the sidebar's search icon: its box, and the dialog its results show in. */
export async function openSearch(user: User) {
  await user.click((await sidebar()).getByRole('button', { name: 'Search threads' }));
  const el = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Search threads"]');
    expect(found).not.toBeNull();
    return found!;
  });
  const dialog = within(el);
  return { box: dialog.getByRole('searchbox', { name: 'Search threads' }), dialog };
}

/** Renders the app on one Task and waits until its conversation and composer are on screen. */
export async function openTask(id: string) {
  const rendered = renderApp(`#task=${id}`);
  await waitFor(() => expect(document.querySelector('section[aria-label="Conversation"]')).not.toBeNull());
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

/**
 * A desktop wide enough for the work column beside the conversation (and side panels in its place); the default
 * 1024px window shows the count line and opens the column as a sheet. setup.ts restores the default after each test.
 */
export function wide(width = 1440, height = 900) {
  // happy-dom keeps a width a test once set on `window` over its viewport's, so both are set.
  Object.assign(window, { innerWidth: width, innerHeight: height });
  (
    window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } }
  ).happyDOM.setViewport({
    width,
    height,
  });
}

/** The work column beside the conversation (`wide`), or its sheet once the count line opened it. */
export const workColumn = () =>
  within(
    document.querySelector<HTMLElement>('[data-work-column]') ??
      (() => {
        throw new Error('no work column on screen');
      })(),
  );

/**
 * Opens Changes from the work column's head (`name`): the column beside the conversation when `wide`, else the
 * column's sheet that the count line opens.
 */
export async function openChanges(user: User, name: RegExp = /^Changes .*Show them$/) {
  const first = await screen.findByRole('button', {
    name: (label) => name.test(label) || /^Changes, .*Show them$/.test(label),
  });
  await user.click(first);
  // The count line's opened the column's sheet: its head is there now.
  if (first.id === 'changes-link') await user.click(await screen.findByRole('button', { name }));
}

/** Picks `item` in the Thread's actions menu, which also reaches Changes, and the pages that no work column holds. */
export async function openFromMenu(user: User, item: string | RegExp) {
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: item }));
}

/** Opens the work column's sheet from the count line at `section` (the default 1024px window cannot show it beside the conversation). */
export async function openWork(
  user: User,
  section: RegExp = /^(Todos|Agents|Changes|Links)\b.*Show (them|the checks and links)$/,
) {
  await user.click((await screen.findAllByRole('button', { name: section }))[0]);
  return within(await waitFor(() => document.querySelector<HTMLElement>('[data-work-column]')!));
}

/** Opens a row of the work column beside the conversation; a panel that holds its place gives way to the column first. */
export async function openFromColumn(user: User, name: string | RegExp) {
  const column = await screen.findByRole('button', { name: 'Work column' });
  if (column.getAttribute('aria-pressed') !== 'true') await user.click(column);
  await user.click(workColumn().getByRole('button', { name }));
}

/** A changed file's row in Changes, by its path. */
export const changedRow = (path: string) =>
  waitFor(() => {
    const row = document.querySelector<HTMLElement>(`button[data-change-file="${CSS.escape(path)}"]`);
    expect(row).not.toBeNull();
    return row!;
  });

/** The composer's message box (a combobox while the `/`, `$` or `@` picker is open). */
export const composer = () => document.getElementById('composer-text') as HTMLTextAreaElement;

/** A question or a plan that just came takes no Enter: waits until it does. */
export const readIt = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, ARRIVAL_GUARD_MS)));

/** The transcript's log region. */
export const log = () => within(document.querySelector<HTMLElement>('[role="log"]') ?? screen.getByRole('log'));

/** Opens the agents sheet (the subagent index) from the work column's Agents or Commands head and returns it. */
export async function openSubagentIndex(user: User, from: 'Agents' | 'Commands' = 'Agents') {
  const opens = from === 'Agents' ? 'Show the subagents' : 'Show the commands';
  // The section's head; at the default 1024px window, in the column's sheet the count line opens.
  const head = await screen.findByRole('button', {
    name: (label) => label.endsWith(opens) || (label.startsWith(`${from}, `) && label.endsWith('Show them')),
  });
  await user.click(head);
  if (!head.textContent.endsWith(opens))
    await user.click(await screen.findByRole('button', { name: (label) => label.endsWith(opens) }));
  const el = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Agents and commands"]');
    expect(found).not.toBeNull();
    return found!;
  });
  const reader = within(el);
  await reader.findByRole('searchbox', { name: 'Search agents and commands' });
  return reader;
}

/** Opens a menu from its trigger and returns the menu. */
export async function openMenu(user: User, trigger: string | RegExp) {
  const button = await screen.findByRole('button', { name: trigger });
  // A menu that just closed finishes its exit first; a press during it would not reopen it.
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  await user.click(button);
  const el = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="menu"]');
    expect(found).not.toBeNull();
    return found!;
  });
  return within(el);
}

/**
 * Opens the submenu that `row` of the open menu leads to, with the arrow key, and returns it: without a layout the
 * pointer that leaves the row on its way into the submenu closes it here. The browser cases use the mouse.
 */
export async function openSubmenu(user: User, row: string) {
  const menus = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
  const trigger = within(menus()[0]).getByRole('menuitem', { name: row });
  act(() => trigger.focus());
  await user.keyboard('{ArrowRight}');
  const menu = await waitFor(() => {
    expect(menus()).toHaveLength(2);
    expect(menus()[1].contains(document.activeElement)).toBe(true);
    return menus()[1];
  });
  return within(menu);
}

/** Picks `item` in the submenu `row` of the Thread's actions menu, and waits until it has run: once the menus are gone. */
export async function pickInSubmenu(user: User, row: string, item: string | RegExp) {
  await openMenu(user, 'Thread actions');
  const entry = (await openSubmenu(user, row)).getByRole('menuitem', { name: item });
  act(() => entry.focus());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
}

/** Starts the open Thread's rename from its header and presses Suggest a title at the field's end. */
export async function suggestTitle(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Rename thread' }));
  await user.click(await screen.findByRole('button', { name: 'Suggest a title' }));
}

/** Opens Edit project for the Project `name` from the sidebar's Search. */
export async function editProject(user: User, name: string) {
  await user.click((await openSearch(user)).dialog.getByRole('button', { name: `Edit ${name}` }));
  return within(await screen.findByRole('dialog', { name: /Edit project/ }));
}

/** Picks a radio item in a menu (radio items keep the menu open), then closes the menu with Escape. */
export async function choose(user: User, trigger: string | RegExp, item: string | RegExp) {
  const menu = await openMenu(user, trigger);
  await user.click(await menu.findByRole('menuitemradio', { name: item }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
}

/** Focuses a field and pastes plain text into it when individual keystrokes are not under test. */
export async function fill(user: User, el: HTMLElement, text: string) {
  await user.click(el);
  await user.paste(text);
}

/** Opens the composer's Tools panel from the ring on its row, on the tab named `tab`; returns the panel. */
export async function openTool(user: User, tab: string) {
  await user.click(await waitFor(() => document.getElementById('composer-tools')!));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await user.click(await panel.findByRole('tab', { name: tab }));
  return panel;
}

/** Opens this Thread's MCP servers from the composer's Tools. */
export async function openMcp(user: User) {
  await user.click((await openTool(user, 'Agent')).getByRole('button', { name: 'MCP servers…' }));
  return within(await screen.findByRole('dialog', { name: 'MCP servers' }));
}

/** Closes the conversation from the composer's Tools, and confirms. */
export async function closeConversation(user: User) {
  await user.click((await openTool(user, 'Agent')).getByRole('button', { name: 'Close conversation…' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'Close this conversation?' });
  await user.click(within(confirm).getByRole('button', { name: 'Close conversation' }));
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
}

/** Opens the composer's Tools on Usage and saves a budget of `credits` AI credits from its form; returns the Budget region. */
export async function setBudget(user: User, credits: string) {
  const panel = await openTool(user, 'Usage');
  const budget = within(panel.getByRole('region', { name: 'Budget' }));
  await user.click(budget.getByRole('button', { name: 'Set a budget' }));
  await user.type(budget.getByLabelText('Stop after'), credits);
  await user.click(budget.getByRole('button', { name: 'Set budget' }));
  return budget;
}
