// The same thread open in two windows, which share the browser's storage. The page of the test is one; `other` writes
// what the other one keeps.
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { api, type SessionSummary } from '../../src/api';
import { useReview } from '../../src/components/changes/useReview';
import { DRAFT_DELAY } from '../../src/components/composer/shared';
import { draftKey } from '../../src/lib/drafts';
import { composer, openTask } from './render';

const stored = () => (JSON.parse(localStorage.getItem(draftKey('t3')) ?? 'null') as { text: string } | null)?.text;
const other = (text: string) =>
  localStorage.setItem(draftKey('t3'), JSON.stringify({ text, files: [], attachments: [] }));
const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, DRAFT_DELAY + 50)));

test('a window where nothing was typed leaves the draft of the other one, however it closes', async () => {
  await openTask('t3');
  other('typed in the other window');
  await pause();
  fireEvent(window, new Event('pagehide'));
  expect(stored()).toBe('typed in the other window');
  act(() => void (location.hash = '#task=t8'));
  await waitFor(() => expect(document.querySelector('main h1')?.textContent).toMatch(/^Accessibility pass/));
  expect(stored()).toBe('typed in the other window');
});

test('a draft that this window kept does not come back after the other one changed or sent it', async () => {
  const { user } = await openTask('t3');
  await user.type(composer(), 'first words');
  await waitFor(() => expect(stored()).toBe('first words'));
  other('first words, and more');
  fireEvent(window, new Event('pagehide'));
  expect(stored()).toBe('first words, and more');
  localStorage.removeItem(draftKey('t3'));
  fireEvent(window, new Event('pagehide'));
  expect(stored()).toBeUndefined();
});

test('text typed in both windows stays: that of the other one goes before this one, in the box too', async () => {
  const { user } = await openTask('t3');
  other('from the other');
  await user.type(composer(), 'from here');
  await waitFor(() => expect(composer().value).toBe('from the other\n\nfrom here'));
  expect(stored()).toBe('from the other\n\nfrom here');
  expect(screen.getByText(/another window/)).toBeTruthy();
  await user.type(composer(), ', more');
  await waitFor(() => expect(stored()).toBe('from the other\n\nfrom here, more'));
});

test('text typed just before the window closes joins that of the other one', async () => {
  const { user } = await openTask('t3');
  await user.type(composer(), 'x');
  other('from the other');
  fireEvent(window, new Event('pagehide'));
  expect(stored()).toBe('from the other\n\nx');
});

test('a message sent from here leaves the text that the other window keeps', async () => {
  const { user, mock } = await openTask('t3');
  other('from the other');
  await user.click(composer());
  await user.paste('go on');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(mock.received.some((r) => r.route === 'prompt')).toBe(true));
  await waitFor(() => expect(composer().value).toBe(''));
  await pause();
  expect(stored()).toBe('from the other');
});

/** The review of one thread, as one window has it. */
const review = () => renderHook(() => useReview({ id: 't3' } as SessionSummary)).result;
const line = (body: string) => ({ path: 'a.go', side: 'new' as const, line: 1, code: 'x', body });
const bodies = (comments: { body: string }[]) => comments.map((c) => c.body);

test('the line comments and marks of both windows stay, and what is typed in an open box', () => {
  const [one, two] = [review(), review()];
  act(() => two.current.drafts.open(line('')));
  const box = two.current.drafts.all[0].id;
  act(() => one.current.addComment(line('first')));
  act(() => one.current.toggleViewed({ path: 'b.go', status: 'M', additions: 1, deletions: 0 }, true));
  act(() => two.current.drafts.write(box, 'half'));
  act(() => two.current.addComment(line('second')));
  expect(bodies(two.current.comments)).toEqual(['first', 'second']);
  expect(bodies(two.current.drafts.live())).toEqual(['half']);
  const after = review();
  expect(bodies(after.current.comments)).toEqual(['first', 'second']);
  expect(bodies(after.current.drafts.all)).toEqual(['half']);
  expect(after.current.viewed({ path: 'b.go', status: 'M', additions: 1, deletions: 0 })).toBe('viewed');
});

test('comments that one window sent do not go again from the other', async () => {
  const prompt = vi.spyOn(api, 'prompt').mockResolvedValue({ status: 'accepted' } as never);
  const one = review();
  act(() => one.current.addComment(line('first')));
  const two = review();
  act(() => one.current.sendComments());
  await waitFor(() => expect(one.current.comments).toEqual([]));
  act(() => two.current.sendComments());
  expect(two.current.comments).toEqual([]);
  expect(prompt).toHaveBeenCalledTimes(1);
  prompt.mockRestore();
});
