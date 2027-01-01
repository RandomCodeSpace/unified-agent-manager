// The composer marks a standalone UAM or uam in the text, which the agent reads as a call for its skill.
import { screen, waitFor, within } from '@testing-library/react';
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

test('@ lists the threads too; a picked one is marked by its name and goes as a link with its ID', async () => {
  const { user, mock } = await openTask('t1');
  await fill(user, composer(), 'Ask @unused');
  const list = within(await screen.findByRole('listbox', { name: 'Threads and files' }));
  const row = await list.findByRole('option', { name: /^Thread Remove unused exports across packages/ });
  await user.click(row);
  const name = '@Remove unused exports across packages';
  expect(composer().value).toBe(`Ask ${name} `);
  await waitFor(() => expect(marks()).toEqual([name]));
  await user.type(composer(), 'for its list.');
  await user.keyboard('{Enter}');
  await waitFor(() =>
    expect(mock.received.filter((r) => r.route === 'prompt').map((r) => r.body.text)).toEqual([
      `Ask [${name}](#task=t15) for its list.`,
    ]),
  );
  // In the conversation it is a link to the Thread; Up brings back the words that were typed.
  const link = await screen.findByRole('button', { name });
  await user.click(composer());
  // The newest one waits in the queue of this Thread.
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(composer().value).toBe(`Ask ${name} for its list.`);
  await waitFor(() => expect(marks()).toEqual([name]));
  await user.click(link);
  await waitFor(() => expect(window.location.hash).toBe('#task=t15'));
});
