import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type Item, type Receipt, type TurnReceipts } from '../../src/api';
import { NoRecord, Receipts, useReceipts } from '../../src/components/Receipts';
import { openDetails } from './details';
import { Talk } from './talk';

/** A turn's claims as its details draw them: the contradicted stamps, then the line of claims with no record. */
function Claims({
  session = 't',
  reply,
  version = '',
}: Readonly<{ session?: string; reply?: string; version?: string }>) {
  const replies = useMemo(() => (reply ? [{ id: reply, version }] : []), [reply, version]);
  const { contradicted = [], unrecorded = [] } = useReceipts(session, replies).get(reply ?? '') ?? {};
  return (
    <>
      <Receipts stamps={contradicted} />
      {unrecorded.length > 0 && <NoRecord stamps={unrecorded} />}
    </>
  );
}

const answer = (receipts: Partial<TurnReceipts>) =>
  vi
    .spyOn(api, 'receipts')
    .mockImplementation(async (_id, replies) =>
      Object.fromEntries(replies.map((r) => [r, { contradicted: [], unrecorded: [], ...receipts }])),
    );
const command = (claim: string, note = 'exit 2', extra: Partial<Receipt> = {}): Receipt => ({
  kind: 'command',
  claim,
  note,
  ...extra,
});
const stampTexts = () =>
  within(screen.getByRole('list', { name: 'Receipts' }))
    .getAllByRole('listitem')
    .map((li) => li.textContent);

afterEach(() => vi.restoreAllMocks());

describe('receipts', () => {
  test('a reply is asked for once it ends its turn, again when its turn changes, and a failed read marks nothing', async () => {
    const read = answer({ contradicted: [{ kind: 'tests', claim: 'all tests pass', note: '1 failed of 4 · exit 1' }] });
    const { rerender } = render(<Claims />);
    expect(read).not.toHaveBeenCalled();
    rerender(<Claims reply="r1" />);
    // A test claim's stamp says what the record shows, not the reply's words.
    await waitFor(() => expect(stampTexts()).toEqual(['1 failed of 4 · exit 1']));
    read.mockResolvedValue({ r1: { contradicted: [], unrecorded: [] } });
    rerender(<Claims reply="r1" version="a subagent ended" />);
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull());
    read.mockRejectedValue(new Error('offline'));
    rerender(<Claims reply="r2" />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(read.mock.calls.map(([, replies]) => replies)).toEqual([['r1'], ['r1'], ['r2']]);
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  test('marks an answer no longer gives are gone: a failed read, one without the reply, another Thread', async () => {
    const stamped = () => waitFor(() => expect(stampTexts()).toEqual(['make buildexit 2']));
    const gone = () => waitFor(() => expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull());
    const read = answer({ contradicted: [command('make build')] });
    const { rerender } = render(<Claims reply="r1" />);
    await stamped();
    read.mockRejectedValueOnce(new Error('offline'));
    rerender(<Claims reply="r1" version="2" />);
    await gone();
    rerender(<Claims reply="r1" version="3" />);
    await stamped();
    read.mockResolvedValueOnce({});
    rerender(<Claims reply="r1" version="4" />);
    await gone();
    rerender(<Claims reply="r1" version="5" />);
    await stamped();
    // Item IDs are a Thread's own: another Thread's reply can have the same one. The page draws its conversation anew.
    read.mockReturnValueOnce(new Promise(() => {}));
    rerender(<Claims key="other" session="other" reply="r1" version="5" />);
    expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull();
  });

  test('past the first twelve stamps the rest wait behind Show N more', async () => {
    answer({ contradicted: Array.from({ length: 15 }, (_, i) => command(`make t${i}`)) });
    render(<Claims reply="r1" />);
    await waitFor(() => expect(stampTexts()).toHaveLength(13));
    await userEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(stampTexts()).toHaveLength(15);
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
  });

  test('claims the record does not show sit behind one closed line under the red stamps, which stay as they were', async () => {
    answer({
      contradicted: [command('make build')],
      unrecorded: [
        command('npm test', 'not run this turn'),
        { kind: 'path', claim: 'inventory.py', note: 'not changed this turn' },
      ],
    });
    render(<Claims reply="r1" />);
    const line = await screen.findByRole('button', { name: '2 claims have no record in this turn' });
    expect(stampTexts()).toEqual(['make buildexit 2']);
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Claims with no record in this turn' })).toBeNull();
    await userEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const rows = within(screen.getByRole('list', { name: 'Claims with no record in this turn' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent!.trim());
    expect(rows).toEqual(['npm test · not run this turn', 'inventory.py · not changed this turn']);
  });

  test('why a stamp is red is a tip its focusable stamp shows on focus, not a native title; a subagent is named', async () => {
    answer({ contradicted: [command('make t1', 'exit 2', { agent_id: 'a1', agent_name: 'worker' })] });
    render(<Claims reply="r1" />);
    const stamp = await screen.findByRole('button', { name: /make t1/ });
    expect(stamp.textContent).toBe('make t1exit 2 · by worker');
    expect(stamp.hasAttribute('title')).toBe(false);
    await userEvent.tab();
    expect(document.activeElement).toBe(stamp);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Contradicted by the record');
  });

  test('a reply shortened to save memory keeps its receipts: the end line counts them, its details stamp them', async () => {
    answer({ contradicted: [command('make test')] });
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: '2026-10-12T00:00:00Z', text: 'Fix it' },
      { id: 'r1', kind: 'assistant', time: '2026-10-12T00:00:02Z', text: 'Fixed it; all tests pass.', clipped: true },
    ];
    render(
      <Talk
        sessionId="task"
        items={items}
        turnTimings={[
          {
            id: 't1',
            user_item_id: 'u1',
            started_at: '2026-10-12T00:00:00Z',
            ended_at: '2026-10-12T00:00:03Z',
            state: 'completed',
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
    // The count is on the line in the error tone; the stamps wait in the details.
    expect((await screen.findByText('1 claim contradicted')).getAttribute('data-tone')).toBe('danger');
    expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull();
    openDetails();
    expect(await screen.findByRole('list', { name: 'Receipts' })).toBeTruthy();
  });
});
