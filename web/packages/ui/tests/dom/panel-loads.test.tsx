// A panel beside a Thread whose code comes late: the row of tabs and the panel before it stay until it is drawn.
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as mockData from '../../src/mock/data';
import { changedRow, openFromColumn, openFromMenu, openTask, wide } from './render';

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

const tabs = () => screen.queryAllByRole('tab').map((t) => t.getAttribute('aria-label'));
const front = () => screen.getByRole('tab', { selected: true });

test('two files opened while their code loads leave the panel that is drawn in its place', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  const changes = await screen.findByRole('complementary', { name: 'Changes' });
  await user.click(await within(changes).findByRole('button', { name: 'Open .github/workflows/ci.yml' }));
  await user.click(await changedRow('internal/vterm/redraw.go'));
  await user.click(await within(changes).findByRole('button', { name: 'Open internal/vterm/redraw.go' }));
  expect(tabs()).toEqual(['Work', 'Changes', 'ci.yml', 'redraw.go']);
  expect(front().getAttribute('aria-label')).toBe('redraw.go');
  expect(screen.getByRole('complementary', { name: 'Changes' })).toBe(changes);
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
  expect(front().getAttribute('aria-label')).toBe('ci.yml');
  expect(screen.getByRole('complementary', { name: 'Changes' })).toBe(changes);
  // By its tab, too, and by the arrow keys.
  await user.click(screen.getByRole('tab', { name: 'Changes' }));
  expect(document.activeElement).toBe(front());
  await user.keyboard('{ArrowRight}');
  expect(tabs()).toEqual(['Work', 'Changes', 'ci.yml']);
  expect(front().getAttribute('aria-label')).toBe('ci.yml');
  expect(changes.contains(document.activeElement)).toBe(true);
  // With a third one in front closed there is no old one: the row stands in a panel that loads.
  await openFromColumn(user, /^Published pages/);
  await screen.findByRole('complementary', { name: 'Published pages' });
  await user.click(screen.getByRole('tab', { name: 'Published pages' }));
  await user.click(screen.getByRole('tab', { name: 'Changes' }));
  await user.keyboard('{Delete}');
  expect(tabs()).toEqual(['Work', 'ci.yml', 'Published pages']);
  const loading = screen.getByRole('complementary', { name: 'Loading' });
  expect(loading.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(front());
  await act(async () => late.come());
  const file = await screen.findByRole('complementary', { name: 'Preview ci.yml' });
  expect(screen.queryByRole('complementary', { name: 'Loading' })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(within(file).getByRole('tab', { selected: true })));
});
