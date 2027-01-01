// The code that makes the results of a search comes after the page. When it did not come, each search asks for it again.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { openSearch, renderApp, sectionRows, wide } from './render';

const path = '../../src/components/behindHome';
const NOTE = /^The search did not load in full\./;

test('a search asks again for its code, says when it does not come, and Try again brings the results', async () => {
  wide();
  let comes = false;
  const read = vi.fn(() => (comes ? vi.importActual(path) : Promise.reject(new Error('the service does not answer'))));
  vi.doMock(path, read);
  const { user } = renderApp();
  const { box } = await openSearch(user);
  // The news beside the list have a Try again of their own, for a thread that failed.
  const list = within(box.closest('nav')!);
  // The idle page asked for it, and nobody waited for that.
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(list.queryByRole('button', { name: 'Try again' })).toBeNull();

  // With a name that matches, its row stays beside the words.
  await user.type(box, 'zsh');
  expect(await screen.findByText(NOTE, { selector: 'p' })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(sectionRows('Threads').map((row) => row.dataset.key)).toContain('t6');

  await user.clear(box);
  expect(list.queryByRole('button', { name: 'Try again' })).toBeNull();
  const asked = read.mock.calls.length;
  // No name has this word.
  await user.type(box, 'contrast');
  await list.findByRole('button', { name: 'Try again' });
  expect(read.mock.calls.length).toBeGreaterThan(asked);

  comes = true;
  await user.click(list.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(sectionRows('In conversations').map((row) => row.dataset.key)).toEqual(['t8']));
  expect(list.queryByRole('button', { name: 'Try again' })).toBeNull();
});
