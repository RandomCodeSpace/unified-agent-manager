// One value says which page is open over the Thread: a page that opens takes the place of the one before, and what is
// behind it stays.
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { ADD_PROJECT, ALL_ROUTINES, hashPage } from '../../src/lib/useHashRoute';
import { useViewState, type OpenPage } from '../../src/lib/useViewState';
import { renderApp } from './render';

afterEach(() => void vi.restoreAllMocks());

const PAGES: [hash: string, page: OpenPage][] = [
  ['#settings', { kind: 'settings', at: { page: '' } }],
  ['#settings/git', { kind: 'settings', at: { page: 'git' } }],
  ['#routines', { kind: 'routines', project: ALL_ROUTINES, request: 0 }],
  ['#routines=all', { kind: 'routines', project: ALL_ROUTINES, request: 0 }],
  ['#routines=p%201', { kind: 'routines', project: 'p 1', request: 0 }],
  ['#add-project', { kind: 'project', project: ADD_PROJECT }],
  ['#project=p3', { kind: 'project', project: 'p3' }],
];

test.each(PAGES)('the address %s names its page', (hash, page) => expect(hashPage(hash)).toEqual(page));

test.each(['', '#task=t1', '#task=t1&agent=a1', '#new=p1', '#project=', '#settingsx', '#usage'])(
  'the address "%s" names no page',
  (hash) => expect(hashPage(hash)).toBeNull(),
);

test('each page takes the place of the one before, and the draft and the subagent stay behind it', () => {
  const { result } = renderHook(() => useViewState());
  const { set } = result.current;
  const draft = { projectId: 'p1', defaults: { provider: 'copilot', model: 'm' }, tick: 1 };
  act(() => {
    set.setNewTask(draft as Parameters<typeof set.setNewTask>[0]);
    set.setAgentView({ task: 't1', agent: 'a1' });
  });
  for (const [, page] of PAGES.slice(1)) {
    act(() => set.putPage(page));
    expect(result.current.page).toEqual(page);
    expect(result.current.viewOpen).toBe(true);
  }
  expect(result.current.newTask).toBe(draft);
  expect(result.current.agentView).toEqual({ task: 't1', agent: 'a1' });
  act(() => set.leaveFor('t1'));
  expect(result.current).toMatchObject({ page: null, viewOpen: false, newTask: null });
  expect(result.current.agentView).toEqual({ task: 't1', agent: 'a1' });
  act(() => set.leaveFor('t2'));
  expect(result.current.agentView).toBeNull();
});

test('a page that is open already draws nothing when it opens again, and Settings show their setting once more', () => {
  let draws = 0;
  const { result } = renderHook(() => {
    draws++;
    return useViewState();
  });
  const { set } = result.current;
  for (const [, page] of PAGES.slice(2)) {
    act(() => set.putPage(page));
    const was = { page: result.current.page, draws };
    act(() => set.putPage({ ...page }));
    expect(result.current.page).toBe(was.page);
    // React can run the hook one time more before it finds that nothing changed.
    expect(draws).toBeLessThanOrEqual(was.draws + 1);
  }
  const at = { page: 'git', setting: 'gitlab' };
  act(() => set.putPage({ kind: 'settings', at }));
  const first = result.current.page;
  act(() => set.putPage({ kind: 'settings', at }));
  expect(result.current.page).toEqual(first);
  expect(result.current.page).not.toBe(first);
});

test('each press for a new routine asks again, also with the page open, and another Project keeps the request', () => {
  const { result } = renderHook(() => useViewState());
  const { set } = result.current;
  const request = () => (result.current.page?.kind === 'routines' ? result.current.page.request : -1);
  act(() => set.putRoutines('p1', true));
  const first = request();
  expect(first).toBeGreaterThan(0);
  act(() => set.turnRoutines(ALL_ROUTINES));
  expect(result.current.page).toEqual({ kind: 'routines', project: ALL_ROUTINES, request: first });
  act(() => set.putRoutines('p1', true));
  expect(request()).toBeGreaterThan(first);
  act(() => set.putRoutines('p1', false));
  expect(request()).toBe(0);
  act(() => set.putPage({ kind: 'project', project: 'p3' }));
  act(() => set.turnRoutines('p2'));
  expect(result.current.page).toEqual({ kind: 'project', project: 'p3' });
});

test('a page whose Project is gone closes, and not the one that opened meanwhile', () => {
  const { result } = renderHook(() => useViewState());
  const { set } = result.current;
  act(() => set.putPage({ kind: 'project', project: 'gone' }));
  const gone = result.current.page;
  act(() => {
    set.putPage({ kind: 'project', project: 'p3' });
    set.dropPage(gone);
  });
  expect(result.current.page).toEqual({ kind: 'project', project: 'p3' });
  act(() => set.dropPage(result.current.page));
  expect(result.current.page).toBeNull();
});

test('a session that ends closes the page of a Project too: no view stays', async () => {
  renderApp('#project=p3');
  await screen.findByRole('region', { name: 'Edit project' });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 401 }));
  await api.listDirs().catch(() => {});
  expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
  await waitFor(() => expect(window.location.hash).toBe(''));
});
