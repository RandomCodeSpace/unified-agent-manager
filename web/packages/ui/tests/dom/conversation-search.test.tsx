// The search also finds words in the Threads' conversations (mock /api/search; the service asks the Copilot CLI's index).
import { screen, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { openSearch, renderApp, sectionRows, wide } from './render';

const AUDIT = 'Accessibility pass on the post template';
const hits = () => sectionRows('In conversations').map((row) => row.textContent);
const named = () => sectionRows('Threads').map((row) => row.textContent);

test('a word only a conversation holds lists its Thread under In conversations, marked, with its project and state, and opens it', async () => {
  wide();
  const { user } = renderApp();
  const { box } = await openSearch(user);
  await user.type(box, 'contrast');
  await waitFor(() => expect(hits()).toHaveLength(1));
  // No Thread is named for it; its conversation is.
  expect(named()).toEqual([]);
  const [hit] = sectionRows('In conversations');
  expect(hit.querySelector('.nd-items-name')?.textContent).toBe(AUDIT);
  expect(hit.querySelector('.nd-items-state')?.getAttribute('aria-label')).toBe('Working, notes-site');
  expect(hit.querySelector('time')).not.toBeNull();
  expect(hit.querySelector('.nd-items-line')?.textContent).toMatch(/contrast/i);
  // The browser draws the line below the word (CSS.highlights), so no element of its own shows it here.
  expect(hit.closest('.nd-items')?.hasAttribute('data-marks')).toBe(true);
  await user.click(hit);
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(AUDIT));
  // Opening it closes the search.
  await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search threads' })).toBeNull());
});

test('a Thread the names above already list is not listed again; when all are, there is no second section', async () => {
  const { user } = renderApp();
  const { box, page } = await openSearch(user);
  await user.type(box, 'template');
  // Its name matches, and its conversation holds the word too.
  await waitFor(() => expect(named().some((text) => text.startsWith(AUDIT))).toBe(true));
  await waitFor(() => expect(page.queryByText('Searching conversations…')).toBeNull());
  expect(hits().some((text) => text.startsWith(AUDIT))).toBe(false);
  await user.clear(box);
  await user.type(box, 'post template');
  await waitFor(() => expect(hits()).toEqual([]));
});

test('the example data shows a passage as text, as the service does', async () => {
  wide();
  const { user } = renderApp();
  const { box } = await openSearch(user);
  await user.type(box, 'independent');
  await waitFor(() => expect(hits()[0]).toMatch(new RegExp(`^${AUDIT}`)));
  expect(hits()[0]).toContain('Split the audit');
  expect(hits()[0]).not.toMatch(/[*`#]/);
});

test('short words search names only', async () => {
  const { user } = renderApp();
  const { box } = await openSearch(user);
  await user.type(box, 'co');
  await waitFor(() => expect(named()).not.toEqual([]));
  expect(hits()).toEqual([]);
});
