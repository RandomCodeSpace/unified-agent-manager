// Sidebar search also finds words in the Threads' conversations (mock /api/search; the service asks the Copilot CLI's index).
import { screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { openSearch, renderApp } from './render';

test('a word only a conversation holds lists its Thread under In conversations, marked, and opens it', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'contrast');
  // No Thread is named for it; its conversation is.
  expect(await dialog.findByText('No thread names match')).toBeTruthy();
  const found = within(await dialog.findAllByRole('list', { name: 'In conversations' }).then((all) => all[0]));
  const hit = await found.findByRole('button', { name: /Accessibility pass on the post template/ });
  expect(within(hit).getByText('contrast', { selector: 'mark' })).toBeTruthy();
  await user.click(hit);
  await waitFor(() =>
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Accessibility pass on the post template'),
  );
  // Opening it closes the search.
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search threads' })).toBeNull());
});

test('a Thread the names above already list is not listed again; when all are, there is no second list', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'template');
  // Its name matches, and its conversation holds the word too.
  const above = within(await dialog.findByRole('list', { name: 'Matching threads' }));
  expect(await above.findByRole('button', { name: /Accessibility pass on the post template/ })).toBeTruthy();
  const hits = () => dialog.queryAllByRole('list', { name: 'In conversations' })[0] ?? null;
  await waitFor(() => expect(hits()?.textContent ?? '').not.toContain('Searching'));
  expect(
    hits() && within(hits()!).queryByRole('button', { name: /^Accessibility pass on the post template/ }),
  ).toBeNull();
  await user.clear(box);
  await user.type(box, 'post template');
  await waitFor(() => expect(hits()).toBeNull());
});

test('the example data shows a passage as text, as the service does', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'independent');
  const found = within(await dialog.findAllByRole('list', { name: 'In conversations' }).then((all) => all[0]));
  const hit = await found.findByRole('button', { name: /Accessibility pass on the post template/ });
  expect(hit.textContent).toContain('Split the audit');
  expect(hit.textContent).not.toMatch(/[*`#]/);
});

test('short words search names only', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'co');
  expect(dialog.queryAllByRole('list', { name: 'In conversations' })[0] ?? null).toBeNull();
});
