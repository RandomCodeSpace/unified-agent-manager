import { waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { checked, modelButton, openModels, openTask } from './render';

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
  expect(await modelButton(/, Permissions: unknown$/)).toBeTruthy();
  const menu = await openModels(user);
  expect(menu.getByText(/could not be confirmed\. Nothing is allowed automatically/)).toBeTruthy();
  for (const name of ['Safe', 'Assisted', 'Allow all'])
    expect(checked(menu.getByRole('radio', { name }))).toBe('false');
});

test('the mode that failed can be chosen again', async () => {
  const { user } = await openTask('t1');
  const save = vi.spyOn(api, 'settings').mockRejectedValue(new Error('No connection'));
  try {
    const menu = await openModels(user);
    for (const times of [1, 2]) {
      await user.click(menu.getByRole('radio', { name: 'Safe' }));
      await waitFor(() => expect(save).toHaveBeenCalledTimes(times));
      // It was not saved, so none is chosen again.
      await waitFor(() => expect(checked(menu.getByRole('radio', { name: 'Safe' }))).toBe('false'));
    }
  } finally {
    save.mockRestore();
  }
});
