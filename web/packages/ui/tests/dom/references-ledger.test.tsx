import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type Item, type Reference } from '../../src/api';
import { SessionContext, TextRules } from '../../src/components/common';
import { openDetails } from './details';
import { Talk } from './talk';

afterEach(() => vi.restoreAllMocks());

const reply = {
  id: 'r2',
  kind: 'assistant',
  text: 'Issues 4, 5 and 6: 5 is closed. Issue 31 and #1 too, not `issue 4` or [issue 6](https://example.com/6).',
  time: '2026-11-22T10:00:00Z',
} as Item;
const REFS: Reference[] = [
  {
    label: 'issue 4',
    noun: 'issue',
    number: '4',
    status: 'resolved',
    title: 'Login times out',
    state: 'open',
    claimed: 'open',
    source: { item_id: 'r1', time: '2026-11-22T09:00:00Z' },
  },
  {
    label: 'issue 5',
    noun: 'issue',
    number: '5',
    status: 'resolved',
    title: 'Crash on save',
    state: 'open',
    claimed: 'closed',
    source: { item_id: 'r1', time: '2026-11-22T09:00:00Z' },
  },
  { label: 'issue 6', noun: 'issue', number: '6', status: 'resolved', title: 'Copy', state: 'closed', claimed: '' },
  { label: 'issue 31', noun: 'issue', number: '31', status: 'unresolved', claimed: '' },
  {
    label: '#1',
    noun: '',
    number: '1',
    status: 'ambiguous',
    claimed: '',
    candidates: [
      { title: 'Build the image', noun: 'step', item_id: 'r0' },
      { title: 'Image too large', noun: 'bug' },
    ],
  },
] as Reference[];

function draw(sessionId: string, refs: Reference[] | Error) {
  const spy = vi.spyOn(api, 'references');
  if (refs instanceof Error) spy.mockRejectedValue(refs);
  else spy.mockResolvedValue({ references: refs });
  render(
    <ApiContext.Provider value={api}>
      <SessionContext value={sessionId}>
        <TextRules>
          <Talk
            sessionId={sessionId}
            workdir="/w"
            items={[{ id: 'u2', kind: 'user', text: 'What is open?', time: '2026-11-22T09:59:00Z' }, reply]}
            turnTimings={[
              {
                id: 't2',
                user_item_id: 'u2',
                started_at: '2026-11-22T09:59:00Z',
                ended_at: '2026-11-22T10:00:05Z',
                state: 'completed',
              },
            ]}
            interactions={[]}
            subagents={[]}
            live={false}
            working={false}
          />
        </TextRules>
      </SessionContext>
    </ApiContext.Provider>,
  );
  return spy;
}
/** The marks of the cited numbers in the words of the reply. */
const cites = () => [
  ...document.querySelectorAll<HTMLElement>('.nd-talk-words [role="button"], .nd-talk-words button'),
];
const cite = (name: string) =>
  vi.waitFor(() => {
    const mark = cites().find((one) => one.textContent === name);
    expect(mark).toBeTruthy();
    return mark!;
  });
/** The button that counts them, in the details of the turn. */
const count = () => screen.findByRole('button', { name: /^5 references/ });

test('the ledger counts the cited items by recorded state and lists each with what the Thread defined', async () => {
  const spy = draw('task-ledger', REFS);
  await cite('4');
  openDetails();
  const summary = await screen.findByRole('button', {
    name: '5 references, 2 open, 1 closed, 2 unknown. Show the references this reply cites',
  });
  expect(spy).toHaveBeenCalledWith('task-ledger', 'r2');
  expect(summary.getAttribute('aria-expanded')).toBe('false');
  await userEvent.click(summary);
  expect(summary.getAttribute('aria-expanded')).toBe('true');

  const list = screen.getByRole('list', { name: 'References this reply cites' });
  const rows = within(list)
    .getAllByRole('listitem')
    .filter((li) => li.parentElement === list);
  const want = [
    ['#4', 'Login times out', 'Open'],
    ['#5', 'Crash on save', 'reply says closed', 'Open'],
    ['#6', 'Copy', 'Closed'],
    ['#31', 'no definition in this thread'],
    ['#1', '2 matches', 'step · Build the image', 'bug · Image too large'],
  ];
  expect(rows).toHaveLength(want.length);
  rows.forEach((row, i) => want[i].forEach((part) => expect(row.textContent).toContain(part)));
  // The reply calls 5 closed; the Thread recorded it open.
  expect(rows[1].className).toContain('text-error');
  expect(within(rows[3]).queryByRole('button')).toBeNull();
  expect(within(rows[4]).getByRole('list', { name: 'Matches for #1' })).toBeTruthy();
});

test('a cited number in the words is a mark, but not in code or in a link, and it opens the ledger on its row', async () => {
  draw('task-prose', REFS);
  const mark = await cite('5');
  expect(cites().map((one) => one.textContent)).toEqual(['4', '5', '6', '31', '#1']);
  expect(screen.queryByRole('list', { name: 'References this reply cites' })).toBeNull();
  await userEvent.click(mark);
  expect((await count()).getAttribute('aria-expanded')).toBe('true');
  const list = await screen.findByRole('list', { name: 'References this reply cites' });
  expect(list.children[1].hasAttribute('data-nd-flash')).toBe(true);
});

test("a cited number's definition is a tip on keyboard focus, not a native title", async () => {
  draw('task-cite-tip', REFS);
  const mark = await cite('5');
  expect(mark.hasAttribute('title')).toBe(false);
  cites()[0].focus();
  await userEvent.tab();
  expect(document.activeElement).toBe(mark);
  expect((await screen.findByRole('tooltip')).textContent).toBe('Crash on save');
});

test('a failed read shows no ledger and the number stays text', async () => {
  const spy = draw('task-failed', new Error('offline'));
  await vi.waitFor(() => expect(spy).toHaveBeenCalled());
  openDetails();
  expect(screen.queryByRole('button', { name: /references/ })).toBeNull();
  expect(cites()).toEqual([]);
});
