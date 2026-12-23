import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import {
  api,
  needsYou,
  type Item,
  type MessagePair,
  type PeerMessage,
  type Project,
  type SessionDetail,
  type SessionSummary,
  type TurnTiming,
} from '../../src/api';
import { MessageOutcomesContext, MessagePairsContext } from '../../src/components/Messages';
import { LinksSection } from '../../src/components/workColumn/links';
import { peerText } from '../../src/lib/transcript';
import { Transcript } from '../../src/components/Transcript';
import { TaskList } from '../../src/components/taskActions';
import { initialState, reducer } from '../../src/state';
import { openTask, wide } from './render';

const thread = (id: string, name: string, extra: Partial<SessionSummary> = {}) =>
  ({ id, name, mode: 'safe', ...extra }) as unknown as SessionSummary;
const held: MessagePair = {
  id: 'p1',
  a: 'a',
  b: 'b',
  state: 'pending',
  used: 0,
  limit: 6,
  messages: [],
  updated_at: '2026-11-06T00:00:00Z',
  held: { id: 'm1', from: 'a', to: 'b', text: 'what is your folder?', reason: 'first', at: '2026-11-06T00:00:00Z' },
};

const noop = () => {};

/** The work column's links of Thread `self` (idle unless `detail` says otherwise) over the pairs and outcomes, with the API's message calls spied on. */
function renderStrip(
  pairs: MessagePair[],
  sessions: SessionSummary[],
  self: string,
  { outcomes = [] as PeerMessage[], detail = {} as Partial<SessionDetail> } = {},
) {
  const calls = {
    messagePair: vi.fn().mockResolvedValue(undefined),
    messagePairLimit: vi.fn().mockResolvedValue(undefined),
    steerQueued: vi.fn().mockResolvedValue(undefined),
  };
  const session = {
    ...sessions.find((s) => s.id === self)!,
    state: 'completed',
    items: [],
    interactions: [],
    subagents: [],
    ...detail,
  } as SessionDetail;
  const { unmount } = render(
    <ApiContext.Provider value={{ ...api, ...calls } as typeof api}>
      <TaskList.Provider
        value={{
          sessions,
          projects: [
            { id: 'pa', name: 'Alpha' },
            { id: 'pb', name: 'Beta' },
          ] as Project[],
          openTask: () => {},
        }}
      >
        <MessagePairsContext.Provider value={pairs}>
          <MessageOutcomesContext.Provider value={outcomes}>
            <LinksSection
              session={session}
              links={{ pages: 0, charts: 0 }}
              actions={{ openChanges: noop, toggleArtifacts: noop, toggleCharts: noop, toggleSpec: noop }}
            />
          </MessageOutcomesContext.Provider>
        </MessagePairsContext.Provider>
      </TaskList.Provider>
    </ApiContext.Provider>,
  );
  return { ...calls, unmount };
}

/** Opens the linked threads reader from the work column's row. */
async function openLinks(name: string | RegExp = /^Linked threads, /) {
  await userEvent.click(screen.getByRole('button', { name }));
  return within(await screen.findByRole('dialog', { name: 'Linked threads' }));
}

test('the badge counts the pairs and undelivered messages, says how many wait, and shows on an idle Thread', async () => {
  const outcome: PeerMessage = {
    id: 'm5',
    from: 'b',
    to: 'c',
    status: 'undelivered',
    detail: '"Third" was settled',
    at: '',
    updated_at: '',
  };
  const pending: MessagePair = { ...held, id: 'p3', b: 'd', held: undefined };
  renderStrip(
    [held, { ...held, id: 'p2', a: 'b', b: 'c', held: undefined, state: 'denied' }, pending],
    [thread('a', 'Sender', { project_id: 'pa' }), thread('b', 'Receiver'), thread('c', 'Third'), thread('d', 'Fourth')],
    'b',
    { outcomes: [outcome] },
  );
  // The pending pair holding nothing is not counted; the outcome is.
  const badge = screen.getByRole('button', { name: 'Linked threads, 3, 1 waiting' });
  expect(badge.textContent).toContain('3 · 1 waiting');
  const reader = await openLinks();
  expect(reader.getByText('3 · 1 waiting')).toBeTruthy();
  const waiting = within(reader.getByRole('listitem', { name: 'Message waiting from Sender' }));
  expect(waiting.getByText('Message waiting')).toBeTruthy();
  expect(waiting.getByText('(Alpha)')).toBeTruthy();
  expect(waiting.getByText('what is your folder?')).toBeTruthy();
  expect(waiting.getByText(/first message between these threads/)).toBeTruthy();
  expect(reader.getAllByRole('listitem').at(-1)!.textContent).toBe(
    'Message to Third · Not delivered: "Third" was settled',
  );
  expect(reader.getByText('A message and its reply each use one delivery.')).toBeTruthy();
});

test('no pairs and no outcomes: no row', () => {
  renderStrip([{ ...held, held: undefined }], [thread('a', 'Sender'), thread('b', 'Receiver')], 'b');
  expect(screen.queryByRole('button', { name: /^Linked threads/ })).toBeNull();
});

test('Allow sends the chosen limit; the stepper keeps even numbers from 2 to 40', async () => {
  const calls = renderStrip([held], [thread('a', 'Sender'), thread('b', 'Receiver')], 'b');
  const reader = await openLinks('Linked threads, 1, 1 waiting');
  const stepper = within(reader.getByRole('group', { name: 'Deliveries to allow' }));
  const fewer = () => stepper.getByRole('button', { name: 'Fewer' }) as HTMLButtonElement;
  const more = () => stepper.getByRole('button', { name: 'More' }) as HTMLButtonElement;
  expect(stepper.getByText('6')).toBeTruthy();
  while (!fewer().disabled) await userEvent.click(fewer());
  expect(stepper.getByText('2')).toBeTruthy();
  while (!more().disabled) await userEvent.click(more());
  expect(stepper.getByText('40')).toBeTruthy();
  await userEvent.click(fewer());
  await userEvent.click(reader.getByRole('button', { name: 'Allow 38' }));
  expect(calls.messagePair).toHaveBeenCalledWith('p1', 'allow', false, 38, 'm1');
});

test('a pair with an unattended thread is allowed only with a link, after a confirmation', async () => {
  const calls = renderStrip(
    [held],
    [thread('a', 'Sender'), thread('b', 'Receiver', { mode: 'yolo' } as Partial<SessionSummary>)],
    'a',
  );
  const reader = await openLinks();
  expect(reader.queryByRole('button', { name: 'Allow 6' })).toBeNull();
  // Even on the first message, the card says why only a link lets it through.
  expect(
    reader.getByText(/^One of these threads runs unattended .*: link them to let messages through\.$/),
  ).toBeTruthy();
  expect(reader.queryByText('The first message between these threads waits for you.')).toBeNull();
  await userEvent.click(reader.getByRole('button', { name: 'Link and allow 6' }));
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Link these threads?' }));
  expect(
    dialog.getByText(/Sender \(an unknown project\) and Receiver \(an unknown project\) keep messaging/),
  ).toBeTruthy();
  await userEvent.click(dialog.getByRole('button', { name: 'Link and allow' }));
  expect(calls.messagePair).toHaveBeenCalledWith('p1', 'allow', true, 6, 'm1');
});

test('an allowed pair shows its deliveries and status, changes its limit and is denied; a denied pair resets', async () => {
  const allowed: MessagePair = {
    ...held,
    held: undefined,
    state: 'allowed',
    linked: true,
    used: 2,
    messages: [
      {
        id: 'm1',
        from: 'a',
        to: 'b',
        status: 'stopped',
        detail: 'the turn was stopped before it replied',
        at: '',
        updated_at: '',
      },
    ],
  };
  const denied: MessagePair = { ...held, id: 'p2', b: 'c', held: undefined, state: 'denied' };
  const calls = renderStrip(
    [allowed, denied],
    [thread('a', 'Sender'), thread('b', 'Receiver'), thread('c', 'Third')],
    'a',
  );
  const reader = await openLinks('Linked threads, 2');
  const row = within(reader.getByRole('button', { name: 'Receiver' }).closest('li')!);
  expect(row.getByText('linked')).toBeTruthy();
  expect(row.getByText('2 of')).toBeTruthy();
  expect(row.getByText('stopped, no reply')).toBeTruthy();
  expect(row.getByText('(the turn was stopped before it replied)')).toBeTruthy();
  expect(row.queryByRole('button', { name: 'Send now' })).toBeNull();
  await userEvent.click(
    within(row.getByRole('group', { name: 'Deliveries allowed' })).getByRole('button', { name: 'More' }),
  );
  expect(calls.messagePairLimit).toHaveBeenCalledWith('p1', 8);
  await userEvent.click(row.getByRole('button', { name: 'Deny' }));
  expect(calls.messagePair).toHaveBeenCalledWith('p1', 'deny');
  const declined = within(reader.getByRole('button', { name: 'Third' }).closest('li')!);
  expect(declined.getByText('declined')).toBeTruthy();
  await userEvent.click(declined.getByRole('button', { name: 'Reset' }));
  expect(calls.messagePair).toHaveBeenCalledWith('p2', 'reset');
});

test('Unlink is available on an allowed pair even while its next message waits', async () => {
  for (const waiting of [undefined, held.held]) {
    const calls = renderStrip(
      [{ ...held, state: 'allowed', held: waiting }],
      [thread('a', 'Sender'), thread('b', 'Receiver')],
      'a',
    );
    const reader = await openLinks();
    await userEvent.click(reader.getByRole('button', { name: 'Unlink' }));
    expect(calls.messagePair).toHaveBeenCalledWith('p1', 'unlink');
    calls.unmount();
  }
});

test('the ended history opens from a zero-count badge and stays readable during a new request', async () => {
  const message: PeerMessage = {
    id: 'old',
    from: 'a',
    to: 'b',
    status: 'undelivered',
    detail: 'threads unlinked before delivery',
    at: '',
    updated_at: '',
  };
  const ended: MessagePair = {
    ...held,
    held: undefined,
    state: 'unlinked',
    ended_through: message.id,
    messages: [message],
    limit: 0,
  };
  for (const pair of [ended, { ...held, ended_through: message.id, messages: [message] }]) {
    const calls = renderStrip([pair], [thread('a', 'Sender'), thread('b', 'Receiver')], 'a');
    const reader = await openLinks(pair.held ? 'Linked threads, 1, 1 waiting' : 'Linked threads, 0');
    const summary = reader.getByText('Ended');
    expect(summary.closest('details')!.open).toBe(false);
    await userEvent.click(summary);
    expect(summary.closest('details')!.open).toBe(true);
    expect(reader.getByText(/threads unlinked before delivery/).textContent).toContain('Sent · not delivered');
    expect(reader.queryByRole('group', { name: 'Deliveries allowed' })).toBeNull();
    if (pair.held) {
      expect(reader.queryByRole('button', { name: 'Reset' })).toBeNull();
    } else {
      await userEvent.click(reader.getByRole('button', { name: 'Reset' }));
      expect(calls.messagePair).toHaveBeenCalledWith('p1', 'reset');
    }
    calls.unmount();
  }
});

test('a refused limit says why in its row', async () => {
  const calls = renderStrip(
    [{ ...held, held: undefined, state: 'allowed', used: 2 }],
    [thread('a', 'Sender'), thread('b', 'Receiver')],
    'a',
  );
  calls.messagePairLimit.mockRejectedValue(new Error('limit must be an even number from 2 to 40'));
  const reader = await openLinks();
  await userEvent.click(
    within(reader.getByRole('group', { name: 'Deliveries allowed' })).getByRole('button', { name: 'Fewer' }),
  );
  expect((await reader.findByRole('alert')).textContent).toContain('limit must be an even number');
});

test('a message queued in this thread says its place, and Send now steers it only while a turn runs', async () => {
  const queued: MessagePair = {
    ...held,
    held: undefined,
    state: 'allowed',
    used: 2,
    messages: [{ id: 'm9', from: 'a', to: 'b', status: 'queued', at: '', updated_at: '' }],
  };
  const queue = [
    { request_id: 'q-own', text: 'mine', queued_at: '' },
    { request_id: 'uam-peer-m9', text: 'what is your folder?', queued_at: '' },
  ];
  const sessions = [thread('a', 'Sender'), thread('b', 'Receiver')];
  const idle = renderStrip([queued], sessions, 'b', { detail: { queue } });
  let reader = await openLinks();
  expect(reader.getByText('queued · 2nd')).toBeTruthy();
  expect(reader.queryByRole('button', { name: 'Send now' })).toBeNull();
  idle.unmount();

  const running = renderStrip([queued], sessions, 'b', { detail: { queue, state: 'working' } });
  reader = await openLinks();
  await userEvent.click(reader.getByRole('button', { name: 'Send now' }));
  expect(running.steerQueued).toHaveBeenCalledWith('b', 'uam-peer-m9');
  running.unmount();

  // Queued in the other thread, not this one: no place, no Send now.
  renderStrip([queued], sessions, 'a', { detail: { queue: [], state: 'working' } });
  reader = await openLinks();
  expect(reader.queryByText(/^queued ·/)).toBeNull();
  expect(reader.queryByRole('button', { name: 'Send now' })).toBeNull();
});

test('a held message counts as needing the owner, and pairs follow the snapshot and frames', () => {
  expect(needsYou({ state: 'idle', pending: 0, messages_held: 1 } as unknown as SessionSummary)).toBe(true);
  expect(needsYou({ state: 'idle', pending: 0 } as unknown as SessionSummary)).toBe(false);
  const snap = reducer(initialState, {
    type: 'snapshot',
    data: { seq: 1, projects: [], sessions: [], session: null, message_pairs: [held] },
  } as never);
  expect(snap.messagePairs).toEqual([held]);
  const next = reducer(snap, { type: 'update', data: { name: 'message_pairs', seq: 2, message_pairs: [] } } as never);
  expect(next.messagePairs).toEqual([]);
});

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
      peer: { pair: 'p1', message: 'm1', from: 'a', from_name: 'Sender', from_project: 'P', reply },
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
  const peer = { pair: 'p', message: 'm', from: 'a', from_name: 'Sender', reply };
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

test('two threads of the same name in the same project are told apart by a short ID', async () => {
  renderStrip(
    [{ ...held, a: 'aaaaaaaa-1', b: 'bbbbbbbb-2', held: { ...held.held!, from: 'aaaaaaaa-1', to: 'bbbbbbbb-2' } }],
    [thread('aaaaaaaa-1', 'Fix', { project_id: 'pa' }), thread('bbbbbbbb-2', 'Fix', { project_id: 'pa' })],
    'bbbbbbbb-2',
  );
  const reader = await openLinks();
  expect(reader.getByRole('button', { name: 'Fix · aaaaaaaa' })).toBeTruthy();
});

test('a thread missing from the list does not force a link, and the reason counts what Allow covers', async () => {
  renderStrip([{ ...held, limit: 4, held: { ...held.held!, reason: 'limit' } }], [thread('b', 'Receiver')], 'b');
  const reader = await openLinks();
  expect(reader.getByRole('button', { name: 'Allow 6' })).toBeTruthy();
  expect(reader.queryByRole('button', { name: /^Link and allow/ })).toBeNull();
  expect(reader.getByText(/Allow covers 6 more/)).toBeTruthy();
});

test('a message a settled pair left undelivered keeps its outcome on both threads and follows the snapshot and frames', async () => {
  const outcome: PeerMessage = {
    id: 'm1',
    from: 'a',
    to: 'b',
    status: 'undelivered',
    detail: '"Receiver" was settled',
    at: '',
    updated_at: '',
  };
  const sessions = [thread('a', 'Sender'), thread('b', 'Receiver', { stage: 'settled' } as Partial<SessionSummary>)];
  for (const [self, line] of [
    ['a', 'Message to Receiver · Not delivered: "Receiver" was settled'],
    ['b', 'Message from Sender · Not delivered: "Receiver" was settled'],
  ]) {
    const { unmount } = renderStrip([], sessions, self, { outcomes: [outcome] });
    const reader = await openLinks('Linked threads, 1');
    expect(reader.getAllByRole('listitem').map((li) => li.textContent)).toEqual([line]);
    unmount();
  }
  const snap = reducer(initialState, {
    type: 'snapshot',
    data: { seq: 1, projects: [], sessions: [], session: null, message_pairs: [], message_outcomes: [outcome] },
  } as never);
  expect(snap.messageOutcomes).toEqual([outcome]);
  const next = reducer(snap, {
    type: 'update',
    data: { name: 'message_pairs', seq: 2, message_pairs: [], message_outcomes: [] },
  } as never);
  expect(next.messageOutcomes).toEqual([]);
});

test('the messages API sends the limit only when given, and steers a queued prompt by its request ID', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }));
  try {
    await api.messagePair('p 1', 'allow', true, 10);
    await api.messagePair('p1', 'allow');
    await api.messagePairLimit('p1', 12);
    await api.steerQueued('s1', 'uam-peer-m9');
    expect(fetch.mock.calls.map(([url, init]) => [String(url), init?.body ?? null])).toEqual([
      ['/api/message-pairs/p%201/allow', JSON.stringify({ link: true, limit: 10 })],
      ['/api/message-pairs/p1/allow', JSON.stringify({ link: false })],
      ['/api/message-pairs/p1/limit', JSON.stringify({ limit: 12 })],
      ['/api/sessions/s1/queue/uam-peer-m9/steer', '{}'],
    ]);
  } finally {
    fetch.mockRestore();
  }
});

test('the mock Thread with linked threads keeps them in the work column, not in the conversation', async () => {
  wide();
  const { user } = await openTask('t7');
  const badge = await screen.findByRole('button', { name: 'Linked threads, 3, 1 waiting' });
  expect(screen.getByRole('log').textContent).not.toMatch(/Message waiting|Messages with/);
  await user.click(badge);
  const reader = within(await screen.findByRole('dialog', { name: 'Linked threads' }));
  expect(reader.getByText('queued · 1st')).toBeTruthy();
  await user.click(reader.getByRole('button', { name: 'Allow 6' }));
  // Allowed, the pair holds nothing: the reader's head no longer says one waits, and the pair is a row with its deliveries.
  await waitFor(() => expect(reader.queryByText('Message waiting')).toBeNull());
  expect(reader.getByText('3', { selector: 'span' })).toBeTruthy();
  expect(reader.getAllByText('2 of')).toHaveLength(2);
  const queued = within(reader.getByText('queued · 1st').closest('li')!);
  await user.click(queued.getByRole('button', { name: 'Unlink' }));
  await user.click(await reader.findByText('Ended'));
  expect(reader.getByText(/threads unlinked before delivery was confirmed/)).toBeTruthy();
  const ended = within(reader.getByText('unlinked', { exact: true }).closest('li')!);
  await user.click(ended.getByRole('button', { name: 'Reset' }));
  await waitFor(() => expect(reader.queryByText('Ended')).toBeNull());
});
