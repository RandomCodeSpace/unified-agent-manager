// The code of Changes is asked for early, two seconds after a Thread is on screen.
import process from 'node:process';
import { act } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { openTask } from './render';

const asked = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/Changes', () => {
  asked();
  throw new Error('offline');
});

test('the code of Changes that does not come early is no error of the page', async () => {
  const lost = vi.fn();
  process.on('unhandledRejection', lost);
  onTestFinished(() => void process.off('unhandledRejection', lost));
  await openTask('t1');
  await vi.waitFor(() => expect(asked).toHaveBeenCalled(), { timeout: 5000 });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(lost).not.toHaveBeenCalled();
});
