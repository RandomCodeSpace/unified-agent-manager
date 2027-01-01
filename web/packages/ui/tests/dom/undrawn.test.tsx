// What a value of the wrong form leaves of a thread: its text, a report, and a message field that works
// (components/Undrawn.tsx, components/task/PlainTask.tsx).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SessionDetail } from '../../src/api';
import { draftKey, NO_DRAFT, writeDraft } from '../../src/lib/drafts';
import * as data from '../../src/mock/data';
import { composer, fill, log, openTask, renderApp, sidebar } from './render';

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

/** Starts the app with a thread that has values of the wrong form. */
function broken(id: string, change: (thread: SessionDetail) => void) {
  const state = data.seed();
  change(state.tasks.find((t) => t.id === id)!);
  vi.spyOn(data, 'seed').mockReturnValue(state);
}
const lineAt = (words: string) => screen.findByText(words).then((el) => within(el.closest<HTMLElement>('.nd-note')!));

test.each([
  ['the conversation', (t: SessionDetail) => (t.steered_peers = [null as never])],
  ['the whole thread', (t: SessionDetail) => (t.turn_timings = [null as never])],
])('%s that cannot be drawn is plain text with a report, and the message field works', async (_what, change) => {
  broken('t3', change);
  const words = data
    .seed()
    .tasks.find((t) => t.id === 't3')!
    .items.find((i) => i.kind === 'user')!.text!;
  const { user, mock } = renderApp('#task=t3');
  await sidebar();
  const line = await lineAt('UAM cannot draw this conversation.');
  expect(line.getByText('Here is its plain text.')).toBeTruthy();
  expect(document.body.textContent).toContain(words);
  await user.click(line.getByRole('button', { name: 'Copy the report' }));
  expect(await navigator.clipboard.readText()).toContain('UAM could not draw: This conversation');
  await fill(user, composer(), 'Go on without it');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(mock.received.map((r) => r.route)).toEqual(['prompt']));
});

test('one reply that cannot be drawn shows its text on request; the others stay', async () => {
  broken('t3', ({ items }) => {
    items.filter((i) => i.kind === 'assistant').at(-1)!.text = { wrong: true } as unknown as string;
  });
  const { user } = await openTask('t3');
  await log().findByText('This part cannot be drawn.');
  await user.click(await log().findByRole('button', { name: 'Copy the report' }));
  expect(await navigator.clipboard.readText()).toContain('UAM could not draw: This part');
  const show = await log().findByRole('button', { name: 'Show its text' });
  await user.click(show);
  expect(log().getByText('It has no text.')).toBeTruthy();
  expect(screen.queryByText('UAM cannot draw this conversation.')).toBeNull();
  await user.click(log().getByRole('button', { name: 'Hide its text' }));
  expect(log().queryByText('It has no text.')).toBeNull();
});

test('a message field that cannot be drawn keeps what was typed and the Stop of the turn', async () => {
  writeDraft(draftKey('t1'), { ...NO_DRAFT, text: 'half a thought' });
  broken('t1', (thread) => {
    thread.queue = [{} as never];
    thread.queued = 1;
  });
  const { user } = renderApp('#task=t1');
  await sidebar();
  expect(await screen.findByText('The message field cannot be drawn.')).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Stop' })).toBeTruthy();
  await user.click(await screen.findByRole('button', { name: 'Show its text' }));
  expect(screen.getByText('half a thought')).toBeTruthy();
});

test('a link to a thread that is not there opens Home, whose head says so in one line', async () => {
  renderApp('#task=nothing');
  await sidebar();
  const line = await screen.findByText('The thread of this link was deleted, or it is on another computer.');
  expect(line.closest('[role=status]')).toBeTruthy();
  expect(screen.getAllByText(/^The thread of this link/)).toHaveLength(1);
  expect(screen.getByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
});
