// The composer draws a standalone UAM or uam as the mark while the textarea keeps the text as typed.
import { act, fireEvent, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { MARKS_ATTR, mentionParts } from '../../src/components/composer/UamMentions';
import { composer, fill, openTask } from './render';

const layer = () => document.querySelector<HTMLElement>('[data-uam-mentions]');
const marks = () => [...document.querySelectorAll<HTMLElement>('[data-uam-mention]')].map((m) => m.dataset.uamMention);

test('a mention the caret sits inside stays plain; one it touches is drawn', () => {
  const mentions = [
    { index: 4, text: 'uam' },
    { index: 13, text: 'UAM' },
  ];
  const text = 'Can uam ask  UAM?';
  expect(mentionParts(text, mentions, null)).toEqual(['Can ', mentions[0], ' ask  ', mentions[1], '?']);
  expect(mentionParts(text, mentions, 5)).toEqual(['Can uam ask  ', mentions[1], '?']);
  expect(mentionParts(text, mentions, 7)).toEqual(['Can ', mentions[0], ' ask  ', mentions[1], '?']);
});

test('typing UAM or uam draws the mark and keeps the value; a selection or composition shows the original', async () => {
  const { user } = await openTask('t15');
  const text = 'Can uam ask UAM?\nrun uam-web';
  await fill(user, composer(), text);
  await waitFor(() => expect(marks()).toEqual(['uam', 'UAM']));
  const box = composer();
  expect(box.value).toBe(text);
  expect(box.hasAttribute(MARKS_ATTR)).toBe(true);
  expect(layer()?.getAttribute('aria-hidden')).toBe('true');
  expect(layer()?.textContent).toBe(`${text}\u200b`);
  expect(document.activeElement).toBe(box);

  // The caret inside "uam" shows its letters.
  act(() => box.setSelectionRange(5, 5));
  fireEvent(document, new Event('selectionchange'));
  await waitFor(() => expect(marks()).toEqual(['UAM']));

  // A selection shows the original text.
  act(() => box.setSelectionRange(0, 7));
  fireEvent(document, new Event('selectionchange'));
  await waitFor(() => expect(layer()).toBeNull());
  expect(box.hasAttribute(MARKS_ATTR)).toBe(false);
  expect([box.selectionStart, box.selectionEnd]).toEqual([0, 7]);

  act(() => box.setSelectionRange(text.length, text.length));
  fireEvent(document, new Event('selectionchange'));
  await waitFor(() => expect(marks()).toEqual(['uam', 'UAM']));

  // An IME composition shows the original text until it ends.
  fireEvent.compositionStart(box);
  await waitFor(() => expect(layer()).toBeNull());
  fireEvent.compositionEnd(box);
  await waitFor(() => expect(marks()).toEqual(['uam', 'UAM']));
});

test('text without a standalone mention draws nothing', async () => {
  const { user } = await openTask('t15');
  await fill(user, composer(), 'see `uam web` and ~/.config/uam');
  expect(layer()).toBeNull();
  expect(composer().hasAttribute(MARKS_ATTR)).toBe(false);
});

test('composition can start before the first mention exists', async () => {
  await openTask('t15');
  const box = composer();
  fireEvent.compositionStart(box);
  fireEvent.change(box, { target: { value: 'Ask UAM' } });
  expect(layer()).toBeNull();
  fireEvent.compositionEnd(box);
  await waitFor(() => expect(marks()).toEqual(['UAM']));
});
