// The code of Changes is asked for early, two seconds after a Thread is on screen.
import process from 'node:process';
import { setImmediate as turn } from 'node:timers/promises';
import { act } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { openTask } from './render';

const asked = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/Changes', () => {
  asked();
  throw new Error('offline');
});

test('the code of Changes that does not come early is no error of the page', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const lost = vi.fn();
  process.on('unhandledRejection', lost);
  onTestFinished(() => {
    process.off('unhandledRejection', lost);
    vi.useRealTimers();
  });
  await openTask('t1');
  expect(asked).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  await expect(import('../../src/components/Changes')).rejects.toThrow();
  // Node tells of a rejection that nobody took at the end of its turn.
  await turn();
  expect(lost).not.toHaveBeenCalled();
});
