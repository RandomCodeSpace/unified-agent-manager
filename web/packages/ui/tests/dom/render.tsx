// Renders the real app the way main.tsx does under `vite dev ?mock`: the in-browser fake of the
// service (src/mock/install.ts) replaces fetch, EventSource and XMLHttpRequest first.
import { StrictMode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect } from 'vitest';
import { UamApp } from '@uam/ui';
import { install } from '../../src/mock/install';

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

/** The composer's message box (a combobox while the `/`, `$` or `@` picker is open). */
export const composer = () => document.getElementById('composer-text') as HTMLTextAreaElement;

/** The transcript's log region. */
export const log = () => within(document.querySelector<HTMLElement>('[role="log"]') ?? screen.getByRole('log'));

/** Opens the status strip's reader on its Subagents tab (the subagent index) and returns the reader. */
export async function openSubagentIndex(user: User) {
  await user.click(await screen.findByRole('button', { name: /^Subagents: \d+.*Show the subagents$/ }));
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

/** Opens the composer's Tools on Usage and saves a budget of `credits` AI credits from its form; returns the Budget region. */
export async function setBudget(user: User, credits: string) {
  await user.click(screen.getByRole('button', { name: /^Tools/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await user.click(panel.getByRole('tab', { name: 'Usage' }));
  const budget = within(panel.getByRole('region', { name: 'Budget' }));
  await user.click(budget.getByRole('button', { name: 'Set a budget' }));
  await user.type(budget.getByLabelText('Stop after'), credits);
  await user.click(budget.getByRole('button', { name: 'Set budget' }));
  return budget;
}
