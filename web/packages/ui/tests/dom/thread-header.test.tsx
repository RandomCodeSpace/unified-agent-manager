// The Thread header is one line of breadcrumbs (DESIGN.md Thread header), and says a state only where it asks something or went wrong.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { PHONE } from '../../src/lib/phone';
import { composer, liveLines, openMenu, openTask, sidebar, taskRow } from './render';
import { STATE_LABELS } from '../../src/components/common';

afterEach(() => vi.restoreAllMocks());

const bar = () => screen.getByRole('group', { name: /^State: / });

// The label's rung says how much the state asks of the owner (StateLabel): `now` is the one filled tag, `live` and `bad`
// colour the glyph and the word, `done` the glyph alone, `off` nothing.
test.each([
  ['t5', 'Interrupted', 'bad'],
  ['t4', 'Error', 'bad'],
])('%s says %s beside the title, on a flat bar', async (id, word, rung) => {
  await openTask(id);
  expect(bar().getAttribute('aria-label')).toBe(`State: ${word}`);
  expect(within(bar()).getByText(word).dataset.rung).toBe(rung);
});

test('a Thread at work has its state in the name of the bar alone: the live line over the message field shows it', async () => {
  await openTask('t8');
  expect(bar().getAttribute('aria-label')).toBe('State: Working');
  expect(within(bar()).queryByText('Working')).toBeNull();
  expect(liveLines()).toHaveLength(1);
});

test('a finished Thread is one line: its Project and its name, no state, which its row shows; the menu has names alone', async () => {
  const { user } = await openTask('t-chart');
  expect(bar().getAttribute('aria-label')).toBe('State: Finished');
  expect(within(bar()).queryByText('Finished')).toBeNull();
  const crumbs = within(bar()).getByRole('navigation', { name: 'Breadcrumbs' });
  expect([...crumbs.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'unified-agent-manager',
    "Chart this month's commits",
  ]);
  expect(crumbs.querySelector('[aria-current="page"]')!.textContent).toBe("Chart this month's commits");
  const menu = await openMenu(user, 'Thread actions');
  for (const name of [/^Settle…?$/, 'Archive'])
    expect(menu.getByRole('menuitem', { name }).getAttribute('aria-describedby')).toBeNull();
  // No changes: the menu names the view and does not count to zero.
  expect(menu.getByRole('menuitem', { name: 'Changes' })).toBeTruthy();
});

test('a Thread held at its budget says Budget reached in the header, its sidebar row and the page title', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't-chart')!.budget = { credits: 0.3, spent: 0.39, reached: true };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t-chart');
  expect(within(bar()).getByText('Budget reached')).toBeTruthy();
  expect(within(bar()).queryByText('Finished')).toBeNull();
  expect(bar().textContent).not.toContain('You can reply');
  // Its row says it in quiet words after its Project: it asks for nothing.
  await sidebar();
  expect(taskRow('t-chart')!.querySelector('.nd-items-detail')!.textContent).toBe(
    'unified-agent-manager, budget reached',
  );
  await waitFor(() => expect(document.title).toContain("Chart this month's commits · Budget reached"));
});

test('a finished Thread whose queue waits for Resume says queue paused on its sidebar row, before Budget reached', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't-chart')!;
  task.budget = { credits: 0.3, spent: 0.39, reached: true };
  task.queued = 1;
  task.queue = [{ request_id: 'q-paused', text: 'Then run the smoke test.', queued_at: task.updated_at }];
  task.queue_paused = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t-chart');
  await sidebar();
  expect(taskRow('t-chart')!.querySelector('.nd-items-detail')!.textContent).toBe(
    'unified-agent-manager, queue paused',
  );
});

// A request waiting on you keeps its pill beside the title: a permission card scrolls out of view with the conversation.
test.each([
  ['t2', 'Needs answer'],
  ['t6', 'Needs permission'],
])('%s waits on a request, and the bar says %s', async (id, word) => {
  await openTask(id);
  expect(bar().getAttribute('aria-label')).toBe(`State: ${word}`);
  expect(within(bar()).getByText(word).dataset.rung).toBe('now');
});

test('a turn the owner ended with a Deny says Stopped by you, muted, in the header and the sidebar, never Finished', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't-chart')!.denied = 'git status --short';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t-chart');
  const word = within(bar()).getByText('Stopped by you');
  expect(word.dataset.tone).toBe('neutral');
  expect(word.title).toBe('You denied git status --short');
  expect(within(bar()).queryByText('Finished')).toBeNull();
  const row = (await sidebar()).getAllByRole('button', { name: /Chart this month's commits/ })[0];
  expect(within(row).queryByText('Finished')).toBeNull();
  // Under the turn: what was denied, and Tell the agent why starts the reply in the composer.
  const conversation = within(screen.getByRole('region', { name: 'Conversation' }));
  expect(conversation.getByText('Stopped: you denied')).toBeTruthy();
  expect(conversation.getByText('git status --short')).toBeTruthy();
  await user.click(conversation.getByRole('button', { name: 'Tell the agent why' }));
  await waitFor(() => expect(composer().value).toBe('I denied `git status --short` because '));
  expect(document.activeElement).toBe(composer());
});

test('with a draft in the composer, Tell the agent why puts the caret after "because ", before the draft', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't-chart')!.denied = 'git status --short';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t-chart');
  await user.type(composer(), 'DRAFT-Q');
  const conversation = within(screen.getByRole('region', { name: 'Conversation' }));
  await user.click(conversation.getByRole('button', { name: 'Tell the agent why' }));
  const start = 'I denied `git status --short` because ';
  await waitFor(() => expect(composer().value).toBe(`${start}\n\nDRAFT-Q`));
  expect(document.activeElement).toBe(composer());
  expect([composer().selectionStart, composer().selectionEnd]).toEqual([start.length, start.length]);
});

test('a long way keeps its first level and its last two; the levels between are in a menu, and each one opens', async () => {
  const state = data.seed();
  const find = (id: string) => state.tasks.find((t) => t.id === id)!;
  find('t-chart').spawned_by = 't3';
  find('t3').spawned_by = 't10';
  find('t10').spawned_by = 't21';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t-chart');
  const crumbs = () => within(bar()).getByRole('navigation', { name: 'Breadcrumbs' });
  const said = () => [...crumbs().querySelectorAll('li')].map((li) => li.textContent);
  expect(said()).toEqual(['Sign the release archives', '', 'unified-agent-manager', "Chart this month's commits"]);
  const menu = await openMenu(user, 'Show the levels above');
  expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Bump dependencies',
    'Doctor: add terminal line',
  ]);
  await user.click(menu.getByRole('menuitem', { name: 'Bump dependencies' }));
  await waitFor(() => expect(window.location.hash).toBe('#task=t10'));
  await waitFor(() => expect(said()).toEqual(['Sign the release archives', 'notes-site', 'Bump dependencies']));
  // The Project opens Home with only its Threads.
  await user.click(within(crumbs()).getByRole('button', { name: 'notes-site' }));
  await waitFor(() => expect(window.location.hash).toBe(''));
  expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
  localStorage.removeItem('uam.projectFilter');
});

test('an idle Thread says it in the name of the bar alone', async () => {
  const state = data.seed();
  state.tasks.find((t) => t.id === 't-chart')!.state = 'idle';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t-chart');
  expect(bar().getAttribute('aria-label')).toBe('State: Idle');
  expect(within(bar()).queryByText('Idle')).toBeNull();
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

test('on a phone, which has no list beside it, a finished Thread has its glyph', async () => {
  onPhone();
  await openTask('t-chart');
  const word = within(bar()).getByText('Finished', { selector: '.sr-only' });
  expect(word.parentElement!.dataset.tone).toBe('neutral');
  expect(word.parentElement!.querySelector('.lucide-circle-check')).not.toBeNull();
  // The Project is its mark alone, and its name is for a screen reader.
  expect(within(bar()).getByText('unified-agent-manager').className).toContain('nd-hidden');
});

test('on a phone a Thread waiting on a permission shows its glyph in the bar', async () => {
  onPhone();
  await openTask('t6');
  expect(bar().getAttribute('aria-label')).toBe('State: Needs permission');
  expect(within(bar()).getByText('Needs permission', { selector: '.sr-only' })).toBeTruthy();
  expect(bar().querySelector('.lucide-shield-question-mark')).not.toBeNull();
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
    retrying: 'Retrying',
    interrupted: 'Interrupted',
    closed: 'Idle',
  });
});
