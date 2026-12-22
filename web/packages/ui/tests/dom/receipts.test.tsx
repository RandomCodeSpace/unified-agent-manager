import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import type { Item } from '../../src/api';
import { receipts } from '../../src/lib/receipts';

// The whole body the item route would answer with, by item ID.
const bodies = new Map<string, Item>();
const reads: string[] = [];
vi.mock('../../src/components/Details', async (original) => ({
  ...(await original<typeof import('../../src/components/Details')>()),
  useBodyRead: () => async (item: Item) => {
    reads.push(item.id);
    return bodies.get(item.id) ?? item;
  },
}));
const { NoRecord, Receipts, useReceipts } = await import('../../src/components/Receipts');

/** A turn's claims as its details draw them: the contradicted stamps, then the line of claims with no record. */
function Claims({ stamps }: Readonly<{ stamps: ReturnType<typeof receipts> }>) {
  const { contradicted, unrecorded } = useReceipts(stamps);
  return (
    <>
      <Receipts stamps={contradicted} />
      {unrecorded.length > 0 && <NoRecord stamps={unrecorded} />}
    </>
  );
}

const bash = (
  id: string,
  command: string,
  extra: Partial<NonNullable<Item['tool']>> = {},
  item: Partial<Item> = {},
): Item => ({
  id,
  kind: 'tool',
  time: '2026-10-12T00:00:01Z',
  tool: { name: 'bash', status: 'completed', input: JSON.stringify({ command }), exit_code: 0, ...extra },
  ...item,
});
const stampTexts = () =>
  within(screen.getByRole('list', { name: 'Receipts' }))
    .getAllByRole('listitem')
    .map((li) => li.textContent);

describe('receipts', () => {
  test('a test claim on a run whose output is held back waits, reads the whole output, then settles', async () => {
    // As the compact view sends it: output held back, no counts.
    const held = bash(
      'b1',
      'go test ./... 2>&1 | tail -3',
      { input: undefined, display_arg: 'go test ./... 2>&1 | tail -3', has_output: true },
      { compact: { has_text: false, has_reasoning: false } },
    );
    bodies.set('b1', bash('b1', 'go test ./... 2>&1 | tail -3', { output: '--- FAIL: TestX\nFAIL' }));
    const stamps = receipts('Fixed it; all 4 tests pass.', [held]);
    render(<Claims stamps={stamps} />);
    // Nothing shows before the read: a stamp appears only once the record proves the claim wrong.
    expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull();
    await waitFor(() => expect(stampTexts()).toEqual(['last test run reported failures']));
    expect(reads).toContain('b1');
  });

  test('only contradicted claims show; past the first twelve the rest wait behind Show N more; claims that hold or were not seen say nothing', async () => {
    const commands = Array.from({ length: 15 }, (_, i) => `make t${i}`);
    const text = `Ran ${commands.map((c) => `\`${c}\``).join(', ')}.`;
    const runs = (exit: number) =>
      commands.map((c, i) => bash(`b${i}`, c, { exit_code: exit, status: exit ? 'failed' : 'completed' }));
    const { rerender, container } = render(<Claims stamps={receipts(text, runs(2))} />);
    expect(stampTexts()).toHaveLength(13);
    await userEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(stampTexts()).toHaveLength(15);
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
    // Every run passed: nothing at all. None ran this turn (an earlier turn's work, restated): no red stamp, only the quiet line.
    rerender(<Claims stamps={receipts(text, runs(0))} />);
    expect(container.innerHTML).toBe('');
    rerender(<Claims stamps={receipts(text, [])} />);
    expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull();
    expect(screen.getByRole('button', { name: '15 claims have no record in this turn' })).toBeTruthy();
  });

  test('one failed test run is one stamp, whether the reply names its command or says all tests pass', () => {
    const text = 'I ran `npm test` and `npm run lint`; all tests pass.';
    const failed = { exit_code: 1, status: 'failed' as const };
    render(<Claims stamps={receipts(text, [bash('b1', 'npm test', failed), bash('b2', 'npm run lint', failed)])} />);
    expect(stampTexts()).toHaveLength(2);
    expect(stampTexts().filter((t) => t?.startsWith('npm run lint'))).toHaveLength(1);
  });

  test('claims the record does not show sit behind one closed line under the red stamps, which stay as they were', async () => {
    const text = 'I ran `make build` and `npm test` and updated `inventory.py`; `ls` lists 5 entries.';
    render(<Claims stamps={receipts(text, [bash('b1', 'make build', { exit_code: 2, status: 'failed' })])} />);
    expect(stampTexts()).toEqual(['make buildexit 2']);
    const line = screen.getByRole('button', { name: '2 claims have no record in this turn' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Claims with no record in this turn' })).toBeNull();
    await userEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const rows = within(screen.getByRole('list', { name: 'Claims with no record in this turn' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    // `ls` is only named, not said to have run: not listed.
    expect(rows).toEqual(['npm test· not run this turn', 'inventory.py· not changed this turn']);
  });

  test('why a stamp is red is a tip its focusable stamp shows on focus, not a native title', async () => {
    render(<Claims stamps={receipts('Ran `make t1`.', [bash('b9', 'make t1', { exit_code: 2, status: 'failed' })])} />);
    const stamp = within(screen.getByRole('listitem')).getByRole('button', { name: /make t1/ });
    expect(stamp.hasAttribute('title')).toBe(false);
    await userEvent.tab();
    expect(document.activeElement).toBe(stamp);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Contradicted by the record');
  });

  test('the line waits until no stamp is pending', async () => {
    const held = bash(
      'b2',
      'go test ./... 2>&1 | tail -3',
      { input: undefined, display_arg: 'go test ./... 2>&1 | tail -3', has_output: true },
      { compact: { has_text: false, has_reasoning: false } },
    );
    bodies.set('b2', bash('b2', 'go test ./... 2>&1 | tail -3', { output: 'ok  \tpkg\t0.2s' }));
    render(<Claims stamps={receipts('Updated `inventory.py`; all tests pass.', [held])} />);
    expect(screen.queryByRole('button', { name: /no record/ })).toBeNull();
    expect(await screen.findByRole('button', { name: '1 claim has no record in this turn' })).toBeTruthy();
  });

  test('a reply shortened to save memory keeps its receipts: the end line counts them, its details stamp them', async () => {
    const { Transcript } = await import('../../src/components/Transcript');
    const failed = bash('c1', 'make test', { exit_code: 2, status: 'failed' });
    const text = 'Fixed it; all tests pass.';
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: '2026-10-12T00:00:00Z', text: 'Fix it' },
      failed,
      { id: 'r1', kind: 'assistant', time: '2026-10-12T00:00:02Z', text, clipped: true },
    ];
    render(
      <Transcript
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
    const line = await screen.findByRole('button', { name: /1 claim contradicted\. Show this turn's details$/ });
    // The count is on the line in the error tone; the stamps wait in the details.
    expect(screen.getByText('1 claim contradicted').className).toContain('text-error');
    expect(screen.queryByRole('list', { name: 'Receipts' })).toBeNull();
    await userEvent.click(line);
    expect(await screen.findByRole('list', { name: 'Receipts' })).toBeTruthy();
  });
});
