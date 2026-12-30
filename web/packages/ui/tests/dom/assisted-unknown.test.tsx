import { waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { openMenu, openTask, checked } from './render';

// t1's last permission mode change failed and could not be read back.
vi.mock('../../src/mock/data', async (importOriginal) => {
  const data = await importOriginal<typeof import('../../src/mock/data')>();
  return {
    ...data,
    seed: () => {
      const state = data.seed();
      const task = state.tasks.find((t) => t.id === 't1');
      if (task) task.mode_unknown = true;
      return state;
    },
  };
});

test('an unread permission mode is shown as unknown, never as the old mode', async () => {
  const { user } = await openTask('t1');
  const menu = await openMenu(user, /^Permissions: (.+ · )?Permissions unknown$/);
  expect(menu.getByText(/could not be confirmed\. Nothing is allowed automatically/)).toBeTruthy();
  for (const name of [/^Safe/, /^Assisted/, /^Allow all/])
    expect(checked(menu.getByRole('menuitemradio', { name }))).toBe('false');
});

test('the mode that failed can be chosen again', async () => {
  const { user } = await openTask('t1');
  const save = vi.spyOn(api, 'settings').mockRejectedValue(new Error('No connection'));
  try {
    for (const times of [1, 2]) {
      const menu = await openMenu(user, /^Permissions: /);
      await user.click(menu.getByRole('menuitemradio', { name: /^Safe/ }));
      await waitFor(() => expect(save).toHaveBeenCalledTimes(times));
    }
  } finally {
    save.mockRestore();
  }
});
