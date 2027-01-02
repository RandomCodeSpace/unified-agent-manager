// The way of a test into Settings: the page beside the threads, with the list of its pages.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { Settings } from '../../src/api';
import type { AppProvider } from '../../src/components/common';
import * as data from '../../src/mock/data';
import { DEFAULT_SETTINGS } from '../../src/state/connection';
import { renderApp, type User } from './render';

/** The list of the pages, with Find a setting. */
export const pageList = async () => within(await screen.findByRole('navigation', { name: 'Settings pages' }));

/**
 * The row of a page: a link that says its name, and at its end what needs the owner. The one of a feature comes with the
 * settings, which say that it is on.
 */
export const pageRow = async (name: string) =>
  (await pageList()).findByRole('link', { name: (words) => words === name || words.startsWith(`${name} `) });

/** The open page, once its settings are there. */
export async function openPage(name: string) {
  const page = await screen.findByRole('region', { name });
  await waitFor(() => expect(within(page).queryByText('Loading settings…')).toBeNull());
  return within(page);
}

/** Goes to another page from the list. */
export async function toPage(user: User, name: string) {
  await user.click(await pageRow(name));
  return openPage(name);
}

/** The app with Settings open on the page `name`; `query` is for the mock. */
export async function openSettings(name = 'Features', query = '') {
  // Its code loads with the first open: on a busy machine that takes longer than a test waits for a part of the page.
  await import('../../src/components/Settings');
  const app = renderApp(`${query}#settings`);
  const page = await toPage(app.user, name);
  return { ...app, page };
}

/** Chooses one of the lists below the settings of a page. */
export const toList = (user: User, name: string) =>
  user.click(screen.getByRole('tab', { name: (words) => words === name || words.startsWith(name) }));

/** One setting, or a part of a page, by the name that the search uses. */
export const setting = (id: string) => {
  const row = document.querySelector<HTMLElement>(`[data-setting="${id}"]`);
  if (!row) throw new Error(`no setting ${id} on screen`);
  return row;
};

/** Closes Settings with its button. */
/** What the mark after the name of a setting says: the tip, which a press opens. */
export async function explains(user: User, id: string) {
  // The one of a list in a tab stands at the end of the row of tabs.
  const place = setting(id).closest<HTMLElement>('.nd-tabs') ?? setting(id);
  await user.click(within(place).getByRole('button', { name: /^About / }));
  return screen.getByRole('tooltip').textContent;
}

export const closeSettings = async (user: User) => {
  await user.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Settings pages' })).toBeNull());
};

/** The body of the last change of the settings that `fetch` sent, for a spy on `window.fetch`. */
export const lastPatch = (fetch: { mock: { calls: Parameters<typeof window.fetch>[] } }) =>
  fetch.mock.calls.findLast(([url, init]) => url === '/api/settings' && init?.method === 'PATCH')?.[1]?.body;

/** The settings that the service has when the page opens. */
export function savedSettings(settings: Partial<Settings>) {
  const state = data.seed();
  Object.assign(state.settings, settings);
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
}

/** What the app gives to a page of Settings that a test draws alone. */
export const appValue = (over: Partial<ComponentProps<typeof AppProvider>['value']> = {}) => ({
  meta: null,
  metaError: null,
  loaded: true,
  dispatch: () => {},
  narrow: false,
  settings: DEFAULT_SETTINGS,
  refreshMeta: () => {},
  ...over,
});
