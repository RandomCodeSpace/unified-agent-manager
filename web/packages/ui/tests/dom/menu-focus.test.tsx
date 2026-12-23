// What an item of the thread's menu opens has the focus, and gives it back to the menu's button as it closes.
import { waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { PHONE } from '../../src/components/ui/dialog';
import * as data from '../../src/mock/data';
import { openMenu, openSubmenu, renderApp, wide } from './render';

afterEach(() => vi.restoreAllMocks());

const seed = (id: string, over: Partial<SessionSummary>) => {
  const state = data.seed();
  Object.assign(
    state.tasks.find((t) => t.id === id)!,
    over,
  );
  vi.spyOn(data, 'seed').mockReturnValue(state);
};
const onPhone = () => {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === PHONE
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : original(query),
  );
};
/** Beside the conversation, with no work column that has the item instead. */
const beside = () => {
  wide();
  localStorage.setItem('uam.workColumn', 'false');
};

test.each<[string, string, () => void, string | RegExp, string?]>([
  ['Pinned charts, beside the conversation', 't-chart', beside, /^Pinned charts/],
  ['Pinned charts, as a sheet', 't-chart', () => {}, /^Pinned charts/],
  ['Published pages, on a phone', 't-chart', () => (onPhone(), seed('t-chart', { artifacts: 2 })), /^Published/],
  ['the second run', 't3', () => {}, 'With another model…', 'Run again'],
  ['Ship', 't-chart', () => seed('t-chart', { branch: 'uam/chart', ship_base: 'main' }), 'Ship…'],
  ['Delete', 't12', () => {}, 'Delete'],
  ['the project settings', 't3', onPhone, 'Project settings…'],
  ['the Tools beside a question', 't2', () => {}, 'Tools'],
])('%s', async (_, id, before, item, submenu) => {
  before();
  const { user } = renderApp(`#task=${id}`);
  const button = id === 't2' ? 'More actions' : 'Thread actions';
  const menu = await openMenu(user, button);
  await user.click((submenu ? await openSubmenu(user, submenu) : menu).getByRole('menuitem', { name: item }));
  const opened = '[role="dialog"], [role="alertdialog"], aside[aria-label]';
  await waitFor(() => expect(document.activeElement?.closest(opened)).toBeTruthy());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe(button));
});
