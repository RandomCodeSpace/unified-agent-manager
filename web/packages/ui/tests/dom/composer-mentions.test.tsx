// The composer marks a standalone UAM or uam in the text, which the agent reads as a call for its skill.
import { waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { composer, fill, openTask } from './render';

const marks = () => [...composer().form!.querySelectorAll('.nd-composer-mark')].map((mark) => mark.textContent);

test('typing UAM or uam marks it and keeps the value; a part of a word is no name', async () => {
  const { user } = await openTask('t15');
  const text = 'Can uam ask UAM?\nrun uam-web';
  await fill(user, composer(), text);
  await waitFor(() => expect(marks()).toEqual(['uam', 'UAM']));
  expect(composer().value).toBe(text);
  expect(document.activeElement).toBe(composer());
});

test('text without a standalone mention draws nothing', async () => {
  const { user } = await openTask('t15');
  await fill(user, composer(), 'see `uam web` and ~/.config/uam');
  expect(marks()).toEqual([]);
});
