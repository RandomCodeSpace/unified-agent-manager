// The search also finds words in the Threads' conversations (mock /api/search; the service asks the Copilot CLI's index).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type Project, type SessionSummary } from '../../src/api';
import { searchResult } from '../../src/components/home/searchResult';
import type { ThreadList } from '../../src/components/sidebar/useThreadList';
import * as data from '../../src/mock/data';
import { onScreen } from './look';
import { openSearch, renderApp, sectionRows, wide } from './render';

const AUDIT = 'Accessibility pass on the post template';
const hits = () => sectionRows('In conversations').map((row) => row.textContent);
const named = () => sectionRows('Threads').map((row) => row.textContent);
/** The buttons beside a row, by the words that everyone sees. */
const buttonsOf = (row: Element | null) =>
  [...row!.closest('li')!.querySelectorAll('.nd-items-slot button')].map((button) => button.textContent);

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

describe('what the conversations hold beside the names', () => {
  afterEach(() => vi.restoreAllMocks());

  /** The conversations of these threads hold "walrus". */
  const found = (...threads: string[]) =>
    vi.spyOn(api, 'search').mockResolvedValue({
      available: true,
      hits: threads.map((thread_id) => ({
        thread_id,
        snippet: [{ text: 'an old word of the ' }, { text: 'walrus', match: true }],
      })),
    });
  const keys = (section: string) => sectionRows(section).map((row) => row.dataset.key);

  test('a thread that waits for a permission has only Review there, which opens it at the request', async () => {
    wide();
    found('t6', 't14');
    const respond = vi.spyOn(api, 'respond');
    const { user } = renderApp();
    // Without a search, the news beside the list answer it.
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: 'Needs you' })).getAllByRole('button', { name: 'Allow once' }),
      ).not.toHaveLength(0),
    );
    const { box } = await openSearch(user);
    await user.type(box, 'walrus');
    await waitFor(() => expect(keys('In conversations')).toEqual(['t6', 't14']));
    for (const row of sectionRows('In conversations')) {
      expect(row.closest('li')!.textContent).toContain('an old word of the walrus');
      expect(buttonsOf(row)).toEqual(['Review']);
    }
    await user.click(screen.getByRole('button', { name: 'Review: Tidy zsh startup' }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t6'));
    expect(respond).not.toHaveBeenCalled();
  });

  test('each thread that the words found has one row, by its name or under In conversations, and the arrow keys come to the last one', async () => {
    wide();
    found('t3', 't4', 't10');
    const { user } = renderApp();
    const { box } = await openSearch(user);
    // The name of t4, which t3 started.
    await user.type(box, 'Actions pins');
    await waitFor(() => expect(keys('In conversations')).toEqual(['t3', 't10']));
    const rows = onScreen('ul[aria-label="Results"] [data-key]').map((row) => row.dataset.key);
    expect(rows).toEqual(['t4', 't3', 't10']);
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    await waitFor(() => expect(window.location.hash).toBe('#task=t10'));
  });

  test('Enter opens the thread that the words found, not the one that started it', async () => {
    wide();
    found();
    const { user } = renderApp();
    const { box } = await openSearch(user);
    await user.type(box, 'Actions pins');
    await waitFor(() =>
      expect(onScreen('ul[aria-label="Results"] [data-key]').map((row) => row.dataset.key)).toEqual(['t4']),
    );
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.hash).toBe('#task=t4'));
  });

  test('a screen reader hears which result the arrow keys chose, while the focus stays in the field', async () => {
    wide();
    found();
    const { user } = renderApp();
    const { box } = await openSearch(user);
    await user.type(box, 'Actions pins');
    const nav = box.closest('nav')!;
    const said = () => [...nav.querySelectorAll('output')].map((output) => output.textContent);
    await waitFor(() => expect(said()).toContain('1 result for “Actions pins”'));
    expect(said().join()).not.toMatch(/ of 1/);
    await user.keyboard('{ArrowDown}');
    expect(said()).toContain('Bump GitHub Actions pins, 1 of 1');
    await user.keyboard('{ArrowUp}');
    expect(said().join()).toMatch(/, 1 of 1$/);
    expect(document.activeElement).toBe(box);
    await user.clear(box);
    expect(said().join()).not.toMatch(/ of 1|result/);
  });

  test('a name that matches but is not shown still has its row under In conversations, and counts one time', () => {
    const project = { id: 'p', name: 'Project', dir: '/p', badge: { text: 'P', color: 'blue' } } as Project;
    const thread = data.seed().tasks.find((t) => t.id === 't10')! as SessionSummary;
    const named = ['shown', 'left out'].map((id) => ({ ...thread, id, project_id: 'p', name: `walrus ${id}` }));
    const { sections, count } = searchResult({
      query: 'walrus',
      list: {
        projects: [],
        sessions: named,
        chosen: null,
        projectOf: new Map([['p', project]]),
        doing: {},
      } as unknown as ThreadList,
      named,
      threads: [{ id: 'threads', title: 'Threads', rows: [{ id: 'shown', title: 'walrus shown' }] }],
      conversations: {
        data: { available: true, hits: named.map(({ id }) => ({ thread_id: id, snippet: [{ text: 'walrus' }] })) },
      },
      hits: undefined,
      settings: data.seed().settings,
      meta: null,
      columns: true,
    });
    expect(sections.map(({ id, rows }) => [id, rows.map((row) => row.id)])).toEqual([
      ['threads', ['shown']],
      ['conversations', ['left out']],
    ]);
    expect(count).toBe(2);
  });
});
