// The Thread header is a card bar whose still left edge is the Thread's state (DESIGN.md Thread header): no state word or dot on it.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { PHONE } from '../../src/components/ui/dialog';
import { openMenu, openTask, sidebar } from './render';
import { STATE_LABELS } from '../../src/components/common';

afterEach(() => vi.restoreAllMocks());

const bar = () => screen.getByRole('group', { name: /^State: / });

// The label's rung says how much the state asks of the owner (StateLabel): `now` is the one filled tag, `live` and `bad`
// colour the glyph and the word, `done` the glyph alone, `off` nothing.
test.each([
  ['t8', 'Working', 'live'],
  ['t5', 'Interrupted', 'bad'],
  ['t4', 'Error', 'bad'],
  ['t-chart', 'Finished', 'done'],
])('%s says %s beside the title, on a flat bar', async (id, word, rung) => {
  await openTask(id);
  expect(bar().getAttribute('aria-label')).toBe(`State: ${word}`);
  expect(within(bar()).getByText(word).dataset.rung).toBe(rung);
});

test('a finished turn says Finished once, muted, and the menu explains where Settle and Archive lead', async () => {
  const { user } = await openTask('t-chart');
  const finished = within(bar()).getByText('Finished');
  expect(finished.title).toBe('Turn finished');
  expect(finished.className).toContain('text-muted');
  // The sidebar row and the composer already say a reply is welcome.
  expect(bar().textContent).not.toContain('You can reply');
  const menu = await openMenu(user, 'Thread actions');
  expect(
    menu.getByRole('menuitem', { name: /^Settle…?$/, description: /sidebar, read-only until reopened/ }),
  ).toBeTruthy();
  expect(
    menu.getByRole('menuitem', { name: 'Archive', description: /Settings → Archived until unarchived/ }),
  ).toBeTruthy();
});

test('a Thread held at its budget says Budget reached in the header, its sidebar row and the page title', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't-chart')!.budget = { credits: 0.3, spent: 0.39, reached: true };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t-chart');
  expect(within(bar()).getByText('Budget reached')).toBeTruthy();
  expect(within(bar()).queryByText('Finished')).toBeNull();
  expect(bar().textContent).not.toContain('You can reply');
  const row = (await sidebar()).getAllByRole('button', { name: /Chart this month's commits/ })[0];
  // Shown on the row, not only read out: the glyph alone cannot say the Thread is held.
  expect(within(row).getByText('Budget reached').classList.contains('sr-only')).toBe(false);
  await waitFor(() => expect(document.title).toContain("Chart this month's commits · Budget reached"));
});

// The request's card, or the composer's question, says the state where it is answered: the bar is named for it and repeats no label.
test.each([
  ['t2', 'Needs answer'],
  ['t6', 'Needs permission'],
])('%s shows its request, so the bar has no %s label', async (id, word) => {
  await openTask(id);
  expect(bar().getAttribute('aria-label')).toBe(`State: ${word}`);
  expect(within(bar()).queryByText(word)).toBeNull();
});

test("an idle Thread's header label has no colour", async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't-chart')!.state = 'idle';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t-chart');
  expect(bar().getAttribute('aria-label')).toBe('State: Idle');
  expect(within(bar()).getByText('Idle').dataset.rung).toBe('off');
});

const onPhone = () => {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === PHONE
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : original(query),
  );
};

test("on a phone the state is also a glyph after the title, the Thread list's own", async () => {
  onPhone();
  await openTask('t4');
  const word = within(bar()).getByText('Error', { selector: '.sr-only' });
  expect(word.parentElement!.dataset.rung).toBe('bad');
  expect(word.parentElement!.querySelector('.lucide-triangle-alert')).not.toBeNull();
});

test('on a phone a Thread waiting on a permission its card shows has no state glyph in the bar', async () => {
  onPhone();
  await openTask('t6');
  expect(bar().getAttribute('aria-label')).toBe('State: Needs permission');
  expect(within(bar()).queryByText('Needs permission')).toBeNull();
  expect(bar().querySelector('.lucide-shield-question-mark')).toBeNull();
});

test('one state vocabulary: a waiting Thread reads Needs answer or Needs permission, never Input or Needs you', () => {
  expect(STATE_LABELS).toEqual({
    idle: 'Idle',
    starting: 'Starting',
    working: 'Working',
    awaiting_permission: 'Needs permission',
    awaiting_answer: 'Needs answer',
    completed: 'Finished',
    cancelled: 'Stopped',
    failed: 'Error',
    interrupted: 'Interrupted',
    closed: 'Idle',
  });
});
