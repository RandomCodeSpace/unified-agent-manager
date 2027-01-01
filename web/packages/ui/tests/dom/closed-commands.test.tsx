// A closed conversation stays closed while a slash draft waits in the composer: listing the commands would open it
// again. The list loads again on the next focus or keystroke in the composer, a Send, or the model menu with its switch of Autopilot.
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { closeConversation, composer, openModels, openTask, type User } from './render';

afterEach(() => vi.restoreAllMocks());

/** Opens t3 with `/yolo show` in its composer, once its command list has loaded. */
async function slashDraft() {
  const commands = vi.spyOn(api, 'commands');
  const opened = await openTask('t3');
  await opened.user.type(composer(), '/yolo show');
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(1));
  return { ...opened, commands };
}

/** Closes the conversation on its page, which covers the Thread in this window, and goes back to the Thread. */
async function closeAndGoBack(user: User) {
  await closeConversation(user);
  await user.keyboard('{Escape}');
}

/** Waits until the Thread's header shows its conversation closed. */
const shownClosed = () => screen.findByRole('group', { name: 'State: Idle' });

test('Close keeps the conversation closed with a slash draft; focus in the composer loads the commands again', async () => {
  const { user, commands } = await slashDraft();
  await closeAndGoBack(user);
  await shownClosed();
  expect(composer()).not.toBe(document.activeElement);
  expect(commands).toHaveBeenCalledTimes(1);
  expect(composer().value).toBe('/yolo show');
  await user.click(composer());
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(2));
});

test('after a close the commands load again on a keystroke in the focused composer', async () => {
  const { user, commands } = await slashDraft();
  // Closed elsewhere while the composer keeps focus: no focus event comes.
  await act(() => fetch('/api/sessions/t3/close', { method: 'POST' }));
  await shownClosed();
  expect(composer()).toBe(document.activeElement);
  expect(commands).toHaveBeenCalledTimes(1);
  await user.keyboard('{End}');
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(2));
});

test('after a close the commands load again on Send', async () => {
  const { user, commands } = await slashDraft();
  await closeAndGoBack(user);
  await shownClosed();
  expect(commands).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: /^Send/ }));
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(2));
});

test('after a close the model menu loads the commands again for the switch of Autopilot, and reads none without it', async () => {
  const state = data.seed();
  state.settings.autopilot = true;
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.capabilities = { ...task.capabilities, execution_modes: true };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user, commands } = await slashDraft();
  await closeAndGoBack(user);
  await shownClosed();
  expect(commands).toHaveBeenCalledTimes(1);
  await openModels(user);
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(2));
});

test('without Autopilot the model menu leaves a closed conversation closed', async () => {
  const { user, commands } = await slashDraft();
  await closeAndGoBack(user);
  await shownClosed();
  await openModels(user);
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(commands).toHaveBeenCalledTimes(1);
});
