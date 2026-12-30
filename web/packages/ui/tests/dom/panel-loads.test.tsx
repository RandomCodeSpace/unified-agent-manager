// A panel beside a Thread whose code comes late: the row of tabs and the panel before it stay until it is drawn.
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as mockData from '../../src/mock/data';
import { changedRow, openFromColumn, openFromMenu, openTask, tabLabel, wide } from './render';

/** The code of the file viewer, which the last test lets come. */
const late = vi.hoisted(() => {
  let come = () => {};
  const code = new Promise<void>((resolve) => (come = resolve));
  return { code, come: () => come() };
});
vi.mock('../../src/components/FilePreview', async (original) => {
  await late.code;
  return original();
});

const tabs = () => screen.queryAllByRole('tab').map(tabLabel);
const front = () => screen.getByRole('tab', { selected: true });
/** The panel, whatever it is named: it takes the name of the tab in front, also while another is still drawn in it. */
const panel = () => screen.getByRole('complementary', { name: /^(Changes|Preview|Published pages)/ });
/** What says that a panel loads, where it can be seen; a panel behind another keeps what it last drew. */
const loads = () =>
  screen.queryAllByText('Loading the panel…').filter((el) => !el.closest('[style*="display: none"], [hidden]'));
/** Changes is what the panel draws: what is behind another one is not found by its role. */
const drawsChanges = () => within(panel()).queryByRole('button', { name: 'Open internal/vterm/redraw.go' }) !== null;

test('two files opened while their code loads leave the panel that is drawn in its place', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  const changes = await screen.findByRole('complementary', { name: 'Changes' });
  await user.click(await within(changes).findByRole('button', { name: 'Open .github/workflows/ci.yml' }));
  await user.click(await changedRow('internal/vterm/redraw.go'));
  await user.click(await within(changes).findByRole('button', { name: 'Open internal/vterm/redraw.go' }));
  expect(tabs()).toEqual(['Work', 'Changes', 'ci.yml', 'redraw.go']);
  expect(tabLabel(front())).toBe('redraw.go');
  expect(panel()).toBe(changes);
  expect(drawsChanges()).toBe(true);
});

test('while the code of a tab loads, the row of tabs stays with a panel under it, and the focus stays in it', async () => {
  wide();
  const state = mockData.seed();
  state.tasks.find((t) => t.id === 't1')!.artifacts = 1;
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  const changes = await screen.findByRole('complementary', { name: 'Changes' });
  await user.click(await within(changes).findByRole('button', { name: 'Open .github/workflows/ci.yml' }));
  // The old one stays, the new one's tab in front of its row.
  await waitFor(() => expect(tabs()).toEqual(['Work', 'Changes', 'ci.yml']));
  expect(tabLabel(front())).toBe('ci.yml');
  expect(panel()).toBe(changes);
  expect(within(changes).getByRole('button', { name: 'Open .github/workflows/ci.yml' })).toBeTruthy();
  // By its tab, too, and by the arrow keys.
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  expect(document.activeElement).toBe(front());
  await user.keyboard('{ArrowRight}');
  expect(tabs()).toEqual(['Work', 'Changes', 'ci.yml']);
  expect(tabLabel(front())).toBe('ci.yml');
  expect(changes.contains(document.activeElement)).toBe(true);
  // With a third one in front closed there is no old one: the row stands in a panel that loads.
  await openFromColumn(user, /^Published pages/);
  await screen.findByRole('complementary', { name: 'Published pages' });
  await user.click(screen.getByRole('tab', { name: 'Published pages' }));
  await user.click(screen.getByRole('tab', { name: /^Changes/ }));
  await user.keyboard('{Delete}');
  expect(tabs()).toEqual(['Work', 'ci.yml', 'Published pages']);
  const loading = panel();
  expect(loads()).toHaveLength(1);
  expect(loading.contains(loads()[0])).toBe(true);
  expect(loading.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(front());
  await act(async () => late.come());
  const file = await screen.findByRole('complementary', { name: 'Preview ci.yml' });
  await waitFor(() => expect(loads()).toEqual([]));
  await waitFor(() => expect(document.activeElement).toBe(within(file).getByRole('tab', { selected: true })));
});
