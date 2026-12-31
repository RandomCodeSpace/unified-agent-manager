// After a reply, one quiet line leads to the next thread that waits (NextThread.tsx): what brings it, what takes it away, and its order.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { needsYouOrder } from '../../src/lib/tasks';
import * as mockData from '../../src/mock/data';
import type { MockState } from '../../src/mock/data';
import { composer, openTask, renderApp, wide } from './render';

afterEach(() => vi.restoreAllMocks());

function seeded(change: (state: MockState) => void) {
  const state = mockData.seed();
  change(state);
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
}
const next = () => screen.findByRole('button', { name: /^Next: / });
const none = () => expect(screen.queryByRole('button', { name: /^Next: / })).toBeNull();
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const conversation = () => document.querySelector<HTMLElement>('section[aria-label="Conversation"]')!;

test('an approval brings the next thread of Needs you with how many wait; a press opens it', async () => {
  const { user } = await openTask('t6');
  none();
  await user.click(await screen.findByRole('button', { name: 'Allow once' }));
  const line = await next();
  // Home's order: the answers first. This thread is not counted.
  expect(line.textContent).toBe('Next: Draft the release note for v0.12 · 8 wait');
  // It lies over the conversation, not in it: nothing there moves.
  expect(conversation().contains(line)).toBe(false);
  await user.click(line);
  await waitFor(() => expect(title()).toBe('Draft the release note for v0.12'));
  // The thread it opened waits itself.
  none();
});

test('an answer from the composer brings it too', async () => {
  const { user } = await openTask('t18');
  await user.type(composer(), 'Faster re-attach');
  await user.click(await screen.findByRole('button', { name: 'Answer' }));
  expect((await next()).textContent).toMatch(/^Next: .+ · 8 wait$/);
});

test.each([
  ['types', () => fireEvent.input(composer(), { target: { value: 'And then' } })],
  ['scrolls', () => fireEvent.wheel(conversation(), { deltaY: -40 })],
  ['drags the conversation', () => fireEvent.touchMove(conversation(), { touches: [{ clientY: 4 }] })],
  ['pages with a key', () => fireEvent.keyDown(conversation(), { key: 'PageUp' })],
  ['works in the conversation', () => fireEvent.pointerDown(conversation())],
])('it goes away when the owner %s', async (_what, act) => {
  const { user } = await openTask('t6');
  await user.click(await screen.findByRole('button', { name: 'Allow once' }));
  await next();
  // Tab leads to it, so it stays.
  fireEvent.keyDown(conversation(), { key: 'Tab' });
  await next();
  act();
  await waitFor(none);
});

test('with one other thread the number says nothing more; with none there is no line', async () => {
  const only = (...ids: string[]) =>
    seeded((state) => {
      state.tasks = state.tasks.filter((t) => ids.includes(t.id));
    });
  only('t6', 't17');
  const first = await openTask('t6');
  await first.user.click(await screen.findByRole('button', { name: 'Allow once' }));
  expect((await next()).textContent).toBe('Next: Set up the dependency lockfile');
  first.unmount();
  vi.restoreAllMocks();
  only('t6', 't3');
  const second = await openTask('t6');
  await second.user.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull());
  none();
});

test('while this thread still asks something, its own request comes first', async () => {
  seeded((state) => {
    const t = state.tasks.find((x) => x.id === 't6')!;
    t.interactions = [...t.interactions, { ...t.interactions[0], id: 'perm-second', title: 'Run a second command' }];
    t.pending = 2;
  });
  const { user } = await openTask('t6');
  await user.click((await screen.findAllByRole('button', { name: 'Allow once' }))[0]);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1));
  none();
  await user.click(screen.getByRole('button', { name: 'Allow once' }));
  await next();
});

test('an open subagent hides it: the owner looks at this thread', async () => {
  seeded((state) => {
    const running = state.tasks.find((x) => x.id === 't8')!.subagents.find((a) => a.status === 'running')!;
    state.tasks.find((x) => x.id === 't6')!.subagents = [running];
  });
  wide();
  const { user } = await openTask('t6');
  await user.click(await screen.findByRole('button', { name: 'Allow once' }));
  await next();
  await user.click(await screen.findByRole('button', { name: /, running/ }));
  await user.click(await screen.findByRole('button', { name: 'Open the conversation' }));
  await waitFor(none);
});

test('it keeps the thread it names while that one waits, also when a newer one starts to wait', async () => {
  const state = mockData.seed();
  const later = state.tasks.find((t) => t.id === 't3')!;
  const { mock, user } = await openTask('t6');
  await user.click(await screen.findByRole('button', { name: 'Allow once' }));
  await next();
  const summary = {
    ...later,
    state: 'awaiting_answer',
    pending: 1,
    ask: { kind: 'question', title: 'Which line?' },
    updated_at: new Date(Date.now() + 60_000).toISOString(),
  };
  mock.broadcast('session', { session: summary });
  await waitFor(async () => expect((await next()).textContent).toMatch(/ · 9 wait$/));
  expect((await next()).textContent).toBe('Next: Draft the release note for v0.12 · 9 wait');
});

test("its order is Home's: the groups of Needs you, the chosen project first", async () => {
  const names = () =>
    within(screen.getByRole('region', { name: 'Needs you' }))
      .getAllByRole('listitem')
      .map((row) => row.querySelector('button')!.textContent!);
  const state = mockData.seed();
  // A failure is of the last group, unread or not.
  state.tasks.find((t) => t.id === 't5')!.unread = true;
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  renderApp();
  await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
  const sessions = (await (await fetch('/api/sessions')).json()) as SessionSummary[];
  const order = needsYouOrder(state.projects, sessions, null);
  expect(order).toHaveLength(9);
  expect(names().map((text, i) => text.startsWith(order[i].name || order[i].title))).toEqual(order.map(() => true));
  const chosen = needsYouOrder(state.projects, sessions, 'p3');
  expect(chosen.slice(0, 2).map((s) => s.project_id)).toEqual(['p3', 'p3']);
  expect(new Set(chosen)).toEqual(new Set(order));
  onTestFinished(() => localStorage.clear());
});
