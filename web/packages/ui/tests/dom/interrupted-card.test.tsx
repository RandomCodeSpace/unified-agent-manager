import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { InterruptedCard } from '../../src/components/Handoff';
import { rerunText } from '../../src/lib/transcript';
import { about } from './about';
import { Talk } from './talk';

const waiting = { text: 'echo y > b.txt', waiting: true };
const started = { text: 'sleep 60', waiting: false };

test('a call waiting on permission says it never ran, and Ask again sends once', async () => {
  const user = userEvent.setup();
  let finish = () => {};
  const send = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const draft = vi.fn();
  render(<InterruptedCard lead="Stopped." call={waiting} onRunAgain={draft} onAskAgain={send} />);
  expect(screen.getByText(/Not run: it was waiting for your permission\./)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
  const ask = screen.getByRole('button', { name: 'Ask again' });
  await user.click(ask);
  await user.click(ask);
  expect(send).toHaveBeenCalledTimes(1);
  expect(draft).not.toHaveBeenCalled();
  finish();
});

test('Ask again is disabled with the reason at a reached budget, and a refused send shows why', async () => {
  const user = userEvent.setup();
  const send = vi.fn(() => Promise.reject(new Error('Thread is busy')));
  const { rerender } = render(
    <InterruptedCard lead="Stopped." call={waiting} onAskAgain={send} blocked="The budget is reached." />,
  );
  expect((screen.getByRole('button', { name: 'Ask again' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('The budget is reached.')).toBeTruthy();
  rerender(<InterruptedCard lead="Stopped." call={waiting} onAskAgain={send} />);
  await user.click(screen.getByRole('button', { name: 'Ask again' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Thread is busy'));
});

test("a started call's Run again sends once, is disabled at a reached budget, and a read-only Thread gets no button", async () => {
  const user = userEvent.setup();
  let finish = () => {};
  const run = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const ask = vi.fn(() => Promise.resolve());
  const { rerender } = render(<InterruptedCard lead="Stopped." call={started} onRunAgain={run} onAskAgain={ask} />);
  // The label may be shortened; the tooltip holds what the card has.
  expect(screen.getByText('sleep 60')).toBeTruthy();
  expect(screen.getByText(/This call had started and did not finish/)).toBeTruthy();
  expect(await about(user, 'Run again')).toBe('Sends a request to run it again.');
  expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull();
  const again = screen.getByRole('button', { name: 'Run again' });
  await user.click(again);
  await user.click(again);
  expect(run).toHaveBeenCalledTimes(1);
  expect(ask).not.toHaveBeenCalled();
  finish();
  rerender(
    <InterruptedCard key="blocked" lead="Stopped." call={started} onRunAgain={run} blocked="The budget is reached." />,
  );
  expect((screen.getByRole('button', { name: 'Run again' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('The budget is reached.')).toBeTruthy();
  rerender(<InterruptedCard lead="Stopped." call={waiting} />);
  expect(screen.queryByRole('button')).toBeNull();
});

test('the request Run again sent shows as the card run again, never as a bubble', () => {
  const call = { id: 'c1', name: 'ask_user', text: 'ask_user Which repository?', command: false, waiting: false };
  const item = { id: 'u9', kind: 'user' as const, time: '2026-12-11T10:42:00Z', text: rerunText(call, null) };
  render(
    <Talk sessionId="s" workdir="/w" items={[item]} interactions={[]} subagents={[]} live={false} working={false} />,
  );
  const ran = screen.getByRole('region', { name: 'Interrupted, ran again' });
  expect(ran.textContent).toMatch(/Ran again \d/);
  expect(ran.querySelector('code')?.textContent).toBe('ask_user Which repository?');
  expect(screen.queryByText(/Re-run the/)).toBeNull();
});
