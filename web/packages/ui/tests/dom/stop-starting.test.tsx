// Stop while the agent starts for a message: the page that sent it, whose request still waits, and any other page.
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type SessionSummary } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { composer, fill, openTask, off } from './render';

const stopButton = () => within(composer().form!).queryByRole('button', { name: 'Stop turn' }) as HTMLButtonElement;

/** Opens the idle t3, with what sends the page a change of its state as the service does. */
async function openIdle() {
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  const page = await openTask('t3');
  const becomes = (change: Partial<SessionSummary>) => {
    Object.assign(task, change, { updated_at: new Date().toISOString() });
    act(() => page.mock.broadcast('session', { session: task }));
  };
  return { ...page, becomes };
}

test('the page that sent a message can stop it while the agent starts, and keeps the message', async () => {
  const { user, becomes } = await openIdle();
  const request = Promise.withResolvers<never>();
  const prompt = vi.spyOn(api, 'prompt').mockReturnValue(request.promise);
  const cancel = vi.spyOn(api, 'cancel').mockResolvedValue({} as SessionSummary);
  onTestFinished(() => {
    prompt.mockRestore();
    cancel.mockRestore();
  });
  await fill(user, composer(), 'Cover TERM=vt100 too');
  await user.keyboard('{Enter}');
  becomes({ state: 'starting', sending: true });
  await waitFor(() => expect(stopButton()).not.toBeNull());
  expect(stopButton().disabled).toBe(false);
  await user.click(stopButton());
  expect(cancel).toHaveBeenCalledExactlyOnceWith('t3');
  expect(screen.getByText('Stopping…')).toBeTruthy();
  // One press is enough.
  expect(off(stopButton())).toBe(true);

  becomes({ state: 'cancelled', sending: false, stop_reason: 'owner' });
  await act(async () =>
    request.reject(new ApiError(409, 'you stopped this thread before the message was sent, so it was not sent')),
  );
  expect(
    await screen.findByText('You stopped this thread before the message was sent. Your message is still here.'),
  ).toBeTruthy();
  expect(composer().value).toBe('Cover TERM=vt100 too');
  await waitFor(() => expect(stopButton()).toBeNull());
  expect(screen.queryByText('Stopping…')).toBeNull();

  // The next Send takes the line away.
  prompt.mockReturnValue(new Promise(() => {}));
  await user.click(composer());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/Your message is still here/)).toBeNull();
});

test('a Stop that is refused while a message is on its way says why and can be pressed again', async () => {
  const { user, becomes } = await openIdle();
  const prompt = vi.spyOn(api, 'prompt').mockReturnValue(new Promise(() => {}));
  const cancel = vi.spyOn(api, 'cancel').mockRejectedValue(new ApiError(502, 'cancel failed'));
  onTestFinished(() => {
    prompt.mockRestore();
    cancel.mockRestore();
  });
  await fill(user, composer(), 'Cover TERM=vt100 too');
  await user.keyboard('{Enter}');
  becomes({ state: 'starting', sending: true });
  await waitFor(() => expect(stopButton()).not.toBeNull());
  await user.click(stopButton());
  expect(await screen.findByText(/cancel failed/i)).toBeTruthy();
  expect(stopButton().disabled).toBe(false);
});

test('a page that did not send the message shows Stop while it is on its way, before the agent starts', async () => {
  const { user, becomes } = await openIdle();
  expect(stopButton()).toBeNull();
  becomes({ sending: true });
  await waitFor(() => expect(stopButton()).not.toBeNull());
  const cancel = vi.spyOn(api, 'cancel').mockResolvedValue({} as SessionSummary);
  onTestFinished(() => cancel.mockRestore());
  await user.click(stopButton());
  expect(cancel).toHaveBeenCalledExactlyOnceWith('t3');
  becomes({ state: 'cancelled', sending: false, stop_reason: 'owner' });
  await waitFor(() => expect(stopButton()).toBeNull());
  expect(screen.queryByText('Stopping…')).toBeNull();
});
