import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { findNewThread, projectRow, renderApp } from './render';

const seed = data.seed;

afterEach(() => vi.restoreAllMocks());

function workspace(projects = true, tasks = false, url = '') {
  const state = seed();
  if (!projects) state.projects = [];
  if (!tasks) state.tasks = [];
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const rendered = renderApp(url);
  const Source = window.EventSource;
  const streams: EventSource[] = [];
  window.EventSource = class extends Source {
    constructor(url: string | URL, options?: EventSourceInit) {
      super(url, options);
      streams.push(this);
    }
  };
  return { ...rendered, state, streams };
}

const rail = () => screen.findByRole('navigation', { name: 'Sidebar' });
const taskList = () => screen.findByRole('navigation', { name: 'Threads' });

// Home is the list of threads itself, so an empty one takes nothing from the page: the sidebar stays as it was chosen.
describe('the sidebar without a thread', () => {
  test.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    'projects: %s, open: %s: Home keeps the choice, and the list says that it has no thread',
    async (projects, open) => {
      localStorage.setItem('uam.sidebar', JSON.stringify(open));
      workspace(projects);
      expect(await screen.findByRole('heading', { level: 1, name: 'Start your first thread' })).toBeTruthy();
      expect(within(await taskList()).getByText('No threads yet.')).toBeTruthy();
      expect(!!screen.queryByRole('navigation', { name: 'Sidebar' })).toBe(!open);
      expect(localStorage.getItem('uam.sidebar')).toBe(JSON.stringify(open));
    },
  );

  test('waits for a snapshot before it calls the page empty', async () => {
    workspace(false, false, '?slow=300');
    expect(await screen.findByRole('heading', { level: 1, name: 'Loading threads…' })).toBeTruthy();
    expect(screen.queryByText('No threads yet.')).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'Start your first thread' })).toBeTruthy();
    expect(localStorage.getItem('uam.sidebar')).toBeNull();
  });

  test('another empty snapshot leaves a sidebar that was opened as it is, and the toggle still closes it', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user, state, streams } = workspace();
    await user.click(within(await rail()).getByRole('button', { name: /^Show sidebar/ }));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Sidebar' })).toBeNull());
    act(() =>
      streams.at(-1)!.dispatchEvent(
        new MessageEvent('snapshot', {
          data: JSON.stringify({
            seq: 100,
            projects: state.projects,
            sessions: [],
            settings: state.settings,
            session: null,
          }),
        }),
      ),
    );
    expect(screen.queryByRole('navigation', { name: 'Sidebar' })).toBeNull();
    await user.click(within(await taskList()).getByRole('button', { name: /^Hide sidebar/ }));
    expect(await rail()).toBeTruthy();
    expect(localStorage.getItem('uam.sidebar')).toBe('false');
  });

  test('the first thread stands in the list beside the page that started it', async () => {
    const { user } = workspace();
    await user.click((await screen.findAllByRole('button', { name: 'New thread' }))[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    await act(async () => {
      await api.createSession({ project_id: 'p3', provider: 'copilot', request_id: 'empty-sidebar-first-task' });
    });
    const list = within(await taskList());
    await waitFor(() => expect(list.getByRole('list', { name: 'Unsettled threads' }).children).toHaveLength(1));
  });

  test('removing the last thread brings the first start, and the choice stays', async () => {
    localStorage.setItem('uam.sidebar', 'true');
    const { state } = workspace(true, true);
    const archived = state.tasks.find((task) => task.stage === 'archived')!;
    state.tasks = [archived];
    expect(await screen.findByRole('heading', { level: 1, name: 'Nothing needs you' })).toBeTruthy();
    await act(async () => {
      await api.deleteSession(archived.id);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Start your first thread' })).toBeTruthy();
    expect(localStorage.getItem('uam.sidebar')).toBe('true');
  });
});
