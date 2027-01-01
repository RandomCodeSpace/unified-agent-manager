// The page Todos in the app (DESIGN.md Pages of the work column): every todo below the message that added it, a todo that
// opens in its row, and the ways to its message and its agent.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { openPage, openTask, wide } from './render';

afterEach(() => vi.restoreAllMocks());

const LINT = /^Waiting Run the accessibility linter/;
const said = (el: Element) => el.textContent.replaceAll(/\s+/g, ' ').trim();

const openTodos = async () => {
  wide();
  const { user } = await openTask('t8');
  return { user, page: await openPage(user, 'Todos') };
};

test('the page groups the todos by the message that added them, newest first: what runs, then the open ones, then the ended ones', async () => {
  const { page } = await openTodos();
  await page.findByRole('region', { name: '“Plan the accessibility pass”' });
  expect(page.getAllByRole('region').map((g) => [g.getAttribute('aria-label')!.slice(0, 26), ...todoIds(g)])).toEqual([
    ['“Audit templates/post.html', 'install', 'tokens'],
    ['“Go on with the contrast o', 'contrast', 'lint', 'headings', 'rerun'],
    ['“Plan the accessibility pa', 'alt', 'summary', 'plan'],
  ]);
  // The counts say it in one line; the one that the agents took off the list has its own.
  const counts = within(page.getByRole('group', { name: 'Show only' }))
    .getAllByRole('button')
    .map(said);
  expect(counts).toEqual(['2 in progress', '1 waits', '2 to do', '3 done', '1 taken off']);
});
const todoIds = (g: Element) =>
  [...g.querySelectorAll('[data-nd-stop]')].map((row) => row.getAttribute('data-nd-stop'));

test('the page waits for the kept lists, so it never shows one order and then another', async () => {
  wide();
  const { user } = await openTask('t8');
  // The mock service installs fetch with the app; the read of the kept lists waits on it.
  const original = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input instanceof Request ? input.url : input).endsWith('/todos/history')) await held;
    return original(input, init);
  });
  const page = await openPage(user, 'Todos');
  expect(page.queryAllByRole('listitem')).toHaveLength(0);
  release();
  expect(await page.findByRole('region', { name: /^“Audit templates\/post.html/ })).toBeTruthy();
});

test('a todo opens in its row: what it waits for and what then comes, each a way to that todo, its times and its agent', async () => {
  const { user, page } = await openTodos();
  const lint = await page.findByRole('button', { name: LINT });
  await user.click(lint);
  const card = within(lint.closest<HTMLElement>('li')!);
  const names = (label: string) =>
    within(card.getByRole('list', { name: label }))
      .getAllByRole('button')
      .map((b) => said(b));
  expect(names('Waits for')).toHaveLength(2);
  expect(card.getByRole('button', { name: 'Not started Summarise the fixes in the reply' })).toBeTruthy();
  expect(names('Then comes')).toEqual(['Summarise the fixes in the reply']);
  expect(card.getByText(/^Waits since /)).toBeTruthy();
  // Also a todo that the counts hide.
  await user.click(page.getByRole('button', { name: '1 waits' }));
  await user.click(card.getByRole('button', { name: /^Not started Install axe-core/ }));
  const install = page.getByRole('button', { name: /^Not started Install axe-core$/, expanded: true });
  expect(install.closest('[data-message]')).toBeTruthy();
  expect(page.getByRole('button', { name: LINT, expanded: false })).toBeTruthy();
  await user.click(page.getByRole('button', { name: LINT, expanded: false }));
  await user.click(page.getByRole('button', { name: 'Open its agent Run the accessibility linter' }));
  expect(await screen.findByRole('region', { name: /^Transcript of Run the accessibility linter/ })).toBeTruthy();
  // The page stays beside its conversation.
  expect(page.getByRole('button', { name: 'Back' })).toBeTruthy();
});

test('the line of a message leads to it', async () => {
  localStorage.setItem('uam.motion', 'on');
  const { user, page } = await openTodos();
  await user.click(await page.findByRole('button', { name: /^“Audit templates\/post.html.*Go to the message$/ }));
  await waitFor(() =>
    expect(document.querySelector('[data-reply="i1"] [data-nd-flash], [data-reply="i1"][data-nd-flash]')).toBeTruthy(),
  );
});
