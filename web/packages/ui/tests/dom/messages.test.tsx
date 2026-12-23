import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import type { Item, TurnTiming } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import { peerText } from '../../src/lib/transcript';

test.each([false, true])('peer activity folds the message and preserves the sender link (reply %s)', async (reply) => {
  const text =
    '[uam] Message from thread "Sender" (a) in project "P". It comes from another agent.\n\n> what is your folder?';
  expect(peerText(text)).toBe('what is your folder?');
  expect(peerText('[uam] Reply.\n\n> one\n>\n> [uam] two')).toBe('one\n\n[uam] two');
  const items: Item[] = [{ id: 'u1', kind: 'user', text, time: '2026-11-06T00:00:00Z' } as Item];
  const timings: TurnTiming[] = [
    {
      id: 't1',
      user_item_id: 'u1',
      started_at: '2026-11-06T00:00:00Z',
      state: 'working',
      peer: { message: 'm1', from: 'a', from_name: 'Sender', from_project: 'P', reply },
    },
  ];
  render(
    <Transcript
      sessionId="b"
      items={items}
      turnTimings={timings}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
      provider="copilot"
      workdir="/w"
    />,
  );
  expect(screen.getByRole('button', { name: 'Sender' })).toBeTruthy();
  const toggle = screen.getByRole('button', { name: reply ? 'Reply from Sender' : 'Message from Sender' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('what is your folder?')).toBeNull();
  await userEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByText(/\[uam\] Message from/)).toBeNull();
  expect(screen.getByText('what is your folder?')).toBeTruthy();
  await userEvent.click(toggle);
  expect(screen.queryByText('what is your folder?')).toBeNull();
});

test.each([false, true])('only a peer-initiated turn folds the outgoing response, peer reply %s', async (reply) => {
  const time = '2026-11-06T00:00:00Z';
  const peer = { message: 'm', from: 'a', from_name: 'Sender', reply };
  const items: Item[] = [
    { id: 'prompt', kind: 'user', time, text: '[uam] Message.\n\n> status?' },
    { id: 'result', kind: 'assistant', time: '2026-11-06T00:00:01Z', text: 'Finished the review.' },
  ];
  render(
    <Transcript
      sessionId="b"
      items={items}
      turnTimings={[
        {
          id: 't',
          user_item_id: 'prompt',
          started_at: time,
          ended_at: '2026-11-06T00:00:02Z',
          state: 'completed',
          peer,
        },
      ]}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
      provider="copilot"
      workdir="/w"
    />,
  );
  const details = screen.getByText('Finished the review.').closest('details');
  if (reply) {
    expect(details).toBeNull();
  } else {
    expect(details?.open).toBe(false);
    await userEvent.click(screen.getByText('Reply to Sender'));
    expect(details?.open).toBe(true);
  }
});
