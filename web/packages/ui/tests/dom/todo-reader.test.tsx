// The todo reader in the app (DESIGN.md Work column and todo reader): rows grouped by the turn that added them, a row's detail, the way to the turn.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { renderApp, wide } from './render';

afterEach(() => vi.restoreAllMocks());

/** A row of the work column's Todos: it opens the list's reader. */
/** The row's own button, not its subagent's, whose name is the same words alone. */
const LINT = /^Run the accessibility linter.+/;
const ROW = /^Summarise the fixes in the reply.*Show its detail$/;

const openReader = async () => {
  wide();
  const { user } = renderApp('#task=t8');
  await user.click(await screen.findByRole('button', { name: ROW }));
  const reader = await screen.findByRole('dialog', { name: 'Todos' });
  // The sections wait for the kept records.
  await waitFor(() =>
    expect(within(reader).getAllByRole('region')[0].getAttribute('aria-label')).toMatch(/^Turn 4 · /),
  );
  // It opens on the row that opened it; folded again, the list reads as a whole.
  await user.click(within(reader).getByRole('button', { name: /^Summarise the fixes in the reply/, expanded: true }));
  return { user, reader };
};

test('the live reader groups the rows by the turn that added them, newest first, each with its tally and prompt', async () => {
  const { reader } = await openReader();
  const regions = within(reader).getAllByRole('region');
  expect(regions.map((r) => r.getAttribute('aria-label')!.replace(/ · .*/, ''))).toEqual([
    'Turn 4',
    'Turn 2',
    'Turn 1',
  ]);
  // The meter and count stand beside the title; the facts under the title are what a screen reader hears after the name.
  const head = within(reader).getByRole('heading', { name: 'Todos' }).parentElement!;
  expect(head.querySelector('[data-todo-meter]')).toBeTruthy();
  expect(within(head).getByText('3 done').parentElement!.textContent).toBe('3 done of 8');
  expect(document.getElementById(reader.getAttribute('aria-describedby')!)!.textContent).toBe('3 turns');
  expect(within(reader).getByText('Esc')).toBeTruthy();
  // One gutter across the sections links the open rows: the linter's two waits and the summary's three (a wait on a done row is met).
  const links = reader.querySelector('.nd-row-links')!;
  expect(links.querySelectorAll('[role=region], section')).toHaveLength(3);
  expect(links.querySelector('.nd-row-links-lines')).toBeTruthy();
  const waits = (id: string) => /waits on (.*)$/.exec(links.querySelector(`[data-row="${id}"]`)!.textContent!)?.[1];
  expect(waits('lint')!.split(', ')).toHaveLength(2);
  expect(waits('summary')!.split(', ')).toHaveLength(3);
  const [latest, second, first] = regions.map((r) => within(r));
  // A row no record holds yet is the running turn's; the prompt is the held user message's first line, else the one the record kept.
  expect(latest.getAllByRole('listitem').map((li) => li.getAttribute('data-row'))).toEqual(['install', 'tokens']);
  expect(latest.getByText('1 done · 1 open')).toBeTruthy();
  expect(latest.getByText(/^“Audit templates\/post.html/)).toBeTruthy();
  expect(second.getAllByRole('listitem').map((li) => li.getAttribute('data-row'))).toEqual([
    'contrast',
    'lint',
    'headings',
  ]);
  expect(second.getByText('1 done · 1 open · 1 blocked')).toBeTruthy();
  // A turn whose prompt is neither loaded nor kept quotes nothing: never the agent's intent in its place.
  expect(second.queryByText('“Fixing the markup”')).toBeNull();
  expect(first.getAllByRole('listitem').map((li) => li.getAttribute('data-row'))).toEqual(['alt', 'summary', 'plan']);
});

test('the list waits for the kept records, so it opens by turn without showing the stages first', async () => {
  wide();
  const { user } = renderApp('#task=t8');
  // The mock service installs fetch with the app; the history read waits on it.
  const original = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input instanceof Request ? input.url : input).endsWith('/todos/history')) await held;
    return original(input, init);
  });
  await user.click(await screen.findByRole('button', { name: ROW }));
  const reader = await screen.findByRole('dialog', { name: 'Todos' });
  expect(within(reader).queryAllByRole('region')).toHaveLength(0);
  expect(within(reader).queryAllByRole('listitem')).toHaveLength(0);
  release();
  await waitFor(() =>
    expect(within(reader).getAllByRole('region')[0].getAttribute('aria-label')).toMatch(/^Turn 4 · /),
  );
});

test('a row opens its detail: what it waits on and unblocks, each opening its own row, its history and the subagent', async () => {
  const { user, reader } = await openReader();
  const lint = within(reader).getByRole('button', { name: LINT });
  await user.click(lint);
  const detail = within(lint.closest('li')!);
  const terms = [...lint.closest('li')!.querySelectorAll('dt')].map((dt) => dt.textContent);
  expect(terms).toEqual(['Waits on', 'Unblocks', 'History']);
  expect(detail.getByRole('button', { name: /^Install axe-core/ })).toBeTruthy();
  expect(detail.getByRole('button', { name: /^Summarise the fixes in the reply/ })).toBeTruthy();
  expect(detail.getByRole('button', { name: /^Go to turn 2/ })).toBeTruthy();
  expect(detail.getByRole('button', { name: 'Open Run the accessibility linter' })).toBeTruthy();
  // A dependency opens its own row, and only that one.
  await user.click(detail.getByRole('button', { name: /^Install axe-core/ }));
  const install = within(reader).getByRole('button', { name: /^Install axe-core/ });
  expect(install.getAttribute('aria-expanded')).toBe('true');
  await waitFor(() => expect(document.activeElement).toBe(install));
  expect(lint.getAttribute('aria-expanded')).toBe('false');
});

test('Go to turn closes the reader and lands on the prompt that started the turn', async () => {
  const { user, reader } = await openReader();
  await user.click(within(within(reader).getAllByRole('region')[0]).getByRole('button', { name: /^Go to turn/ }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Todos' })).toBeNull());
  await waitFor(() =>
    expect(document.querySelector('[data-reply="i1"] [data-nd-flash], [data-reply="i1"][data-nd-flash]')).toBeTruthy(),
  );
});

test('a row toggle and a subagent dot are targets of at least 24px, larger on touch', async () => {
  const { reader } = await openReader();
  const lint = within(reader).getByRole('button', { name: LINT });
  // Nodaic's smallest row: 24px high, 44px on touch (e2e layout-fit measures the sizes).
  expect(lint.closest('[data-size]')!.getAttribute('data-size')).toBe('tiny');
  // Nodaic's `Link` without an address: a button by its role.
  const dot = reader.querySelector('[role="button"][title^="Open the subagent "]')!;
  // The hit area reaches past the 6px dot on both axes: the tag fills the row's 20px line, and ::after goes 8px beyond each side.
  expect(dot.className).toContain('self-stretch');
  expect(dot.className).toContain('after:-inset-x-2');
  expect(dot.className).toContain('pointer-coarse:after:-inset-x-4');
});
