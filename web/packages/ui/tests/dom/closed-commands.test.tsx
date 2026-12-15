// A closed conversation stays closed while a slash draft waits in the composer: listing the commands would open it
// again. The list loads again on the next focus or keystroke in the composer, a Send, or the execution menu.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { composer, openMenu, openTask, type User } from './render';

afterEach(() => vi.restoreAllMocks());

/** Opens t3 with `/yolo show` in its composer, once its command list has loaded. */
async function slashDraft() {
  const commands = vi.spyOn(api, 'commands');
  const opened = await openTask('t3');
  await opened.user.type(composer(), '/yolo show');
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(1));
  return { ...opened, commands };
}

/** Waits until the Thread's header shows its conversation closed. */
const shownClosed = () => screen.findByRole('group', { name: 'State: Idle' });

/** Closes the conversation from Thread actions and confirms. */
async function closeConversation(user: User) {
  const menu = await openMenu(user, 'Thread actions');
  await user.click(menu.getByRole('menuitem', { name: 'Close conversation' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'Close this conversation?' });
  await user.click(within(confirm).getByRole('button', { name: 'Close conversation' }));
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
  await shownClosed();
}

test('Close keeps the conversation closed with a slash draft; focus in the composer loads the commands again', async () => {
  const { user, commands } = await slashDraft();
  await closeConversation(user);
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
  await closeConversation(user);
  expect(commands).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: /^Send/ }));
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(2));
});

test('after a close the commands load again when the execution menu opens', async () => {
  const { user, commands } = await slashDraft();
  await closeConversation(user);
  expect(commands).toHaveBeenCalledTimes(1);
  await openMenu(user, /^Permissions and execution/);
  await waitFor(() => expect(commands).toHaveBeenCalledTimes(2));
});
