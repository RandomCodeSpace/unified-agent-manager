// The same thread open in two windows, which share the browser's storage. The page of the test is one; `other` writes
// what the other one keeps.
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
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
