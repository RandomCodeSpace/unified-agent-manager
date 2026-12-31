// A tab of the panel beside a Thread whose code comes late: the four tabs are there at once, with a line under them, and
// the focus stays.
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { openFromMenu, openTask, tabLabel, wide } from './render';

/** The code of the panel, which the test lets come. */
const late = vi.hoisted(() => {
  let come = () => {};
  const code = new Promise<void>((resolve) => (come = resolve));
  return { code, come: () => come() };
});
vi.mock('../../src/components/panel/panelTabs', async (original) => {
  await late.code;
  return original();
});

const front = () => screen.getByRole('tab', { selected: true });
/** What says that a tab loads, where it can be seen; a tab behind another keeps what it last drew. */
const loads = () =>
  screen.queryAllByText('Loading the panel…').filter((el) => !el.closest('[style*="display: none"], [hidden]'));

test('while the code of the panel loads, its tabs are there with the focus, and one can go through them', async () => {
  wide();
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes/);
  await waitFor(() =>
    expect(screen.queryAllByRole('tab').map(tabLabel)).toEqual(['Work', 'Changes', 'Files', 'Terminal']),
  );
  await waitFor(() => expect(document.activeElement).toBe(front()));
  expect(tabLabel(front())).toBe('Changes');
  expect(loads()).toHaveLength(1);
  // Work needs no code of the panel.
  await user.keyboard('{ArrowLeft}');
  expect(tabLabel(front())).toBe('Work');
  expect(loads()).toEqual([]);
  await user.keyboard('{ArrowRight}{ArrowRight}');
  expect(tabLabel(front())).toBe('Files');
  expect(loads()).toHaveLength(1);
  await act(async () => late.come());
  await waitFor(() => expect(loads()).toEqual([]));
  expect(document.activeElement).toBe(front());
  expect(within(screen.getByRole('tabpanel')).getByRole('heading', { level: 2 })).toBeTruthy();
  await user.keyboard('{ArrowLeft}');
  expect(await screen.findByRole('button', { name: 'Actions for internal/vterm/redraw.go' })).toBeTruthy();
});
