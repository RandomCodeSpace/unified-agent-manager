// Renders the real app the way main.tsx does under `vite dev ?mock`: the in-browser fake of the
// service (src/mock/install.ts) replaces fetch, EventSource and XMLHttpRequest first.
import { StrictMode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { UamApp } from '@uam/ui';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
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

export function renderApp(hash = '', strict = false) {
  if (hash) history.replaceState(null, '', `/${hash}`);
  const mock = install();
  const user = userEvent.setup();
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
export async function openChanges(user: User, name: RegExp = /^Open changes/) {
  const first = await screen.findByRole('button', {
    name: (label) => name.test(label) || /^Changes, .*Show them$/.test(label),
  });
  if (name.test(first.getAttribute('aria-label') ?? '')) return user.click(first);
  await user.click(first);
  await user.click(await screen.findByRole('button', { name }));
}

/** Picks `item` in the Thread's actions menu, which also reaches what the work column holds (Changes, charts, pages, the spec). */
export async function openFromMenu(user: User, item: string | RegExp) {
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: item }));
}

/** Opens the work column's sheet from the count line at `section` (the default 1024px window cannot show it beside the conversation). */
export async function openWork(
  user: User,
  section: RegExp = /^(Todos|Agents|Changes|Linked threads|Checks and links)\b.*Show them$/,
) {
  await user.click((await screen.findAllByRole('button', { name: section }))[0]);
  return within(await waitFor(() => document.querySelector<HTMLElement>('[data-work-column]')!));
}

/** The composer's message box (a combobox while the `/`, `$` or `@` picker is open). */
export const composer = () => document.getElementById('composer-text') as HTMLTextAreaElement;

/** A question or a plan that just came takes no Enter: waits until it does. */
export const readIt = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, ARRIVAL_GUARD_MS)));

/** The transcript's log region. */
export const log = () => within(document.querySelector<HTMLElement>('[role="log"]') ?? screen.getByRole('log'));

/** Opens the agents sheet (the subagent index) from the work column's Agents head and returns it. */
export async function openSubagentIndex(user: User) {
  // The work column's Agents head; at the default 1024px window, in the column's sheet the count line opens.
  const head = await screen.findByRole('button', {
    name: (label) => /Show the subagents$/.test(label) || /^Agents, .*Show them$/.test(label),
  });
  await user.click(head);
  if (!/Show the subagents$/.test(head.getAttribute('aria-label') ?? ''))
    await user.click(await screen.findByRole('button', { name: /Show the subagents$/ }));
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

/** Opens the composer's Tools on Usage and saves a budget of `credits` AI credits from its form; returns the Budget region. */
export async function setBudget(user: User, credits: string) {
  const panel = await openTool(user, 'Usage');
  const budget = within(panel.getByRole('region', { name: 'Budget' }));
  await user.click(budget.getByRole('button', { name: 'Set a budget' }));
  await user.type(budget.getByLabelText('Stop after'), credits);
  await user.click(budget.getByRole('button', { name: 'Set budget' }));
  return budget;
}
