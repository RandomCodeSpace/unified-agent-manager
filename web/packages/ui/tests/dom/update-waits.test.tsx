// A new version of UAM loads the page again by itself, but not while something is written that only the page has.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type SnapshotData } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, fill, renderApp, type User } from './render';

beforeEach(() => void vi.spyOn(window.location, 'reload').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

function start(hash: string, change?: (state: ReturnType<typeof data.seed>) => void) {
  const state = data.seed();
  change?.(state);
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  let version = 1;
  /** UAM was updated, and the page comes back into view. */
  const update = async () => {
    state.meta = { ...state.meta, version: `dev-mock-${++version}` };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + version * 120_000);
    const read = vi.spyOn(api, 'meta');
    // The field that has the focus holds the page too.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    fireEvent(document, new Event('visibilitychange'));
    clock.mockRestore();
    await waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => void (await read.mock.results.at(-1)!.value));
    read.mockRestore();
  };
  const rendered = renderApp(hash);
  const Source = window.EventSource;
  let last: { stream: EventSource; data: SnapshotData } | undefined;
  window.EventSource = class extends Source {
    constructor(url: string | URL, options?: EventSourceInit) {
      super(url, options);
      if (String(url).startsWith('/api/events?'))
        this.addEventListener('snapshot', (e) => {
          last = { stream: e.target as EventSource, data: JSON.parse((e as MessageEvent).data) as SnapshotData };
        });
    }
  };
  /** The next snapshot, as after a lost connection. */
  const lists = (change: (snapshot: SnapshotData) => SnapshotData) =>
    act(async () => {
      const data = JSON.stringify({ ...change(last!.data), seq: 1_000_000 });
      last!.stream.dispatchEvent(new MessageEvent('snapshot', { data }));
    });
  return { ...rendered, update, lists };
}
const toHome = (user: User) => user.click(screen.getByRole('button', { name: 'Home' }));
const reloads = () => vi.mocked(window.location.reload).mock.calls.length;
const region = async (name: string) => within(await screen.findByRole('region', { name }));

test('the draft of a new routine holds it, open and closed, until the routine is made', async () => {
  const { user, update } = start('#routines=p1');
  await user.click(await screen.findByRole('button', { name: 'New routine' }));
  const page = await region('New routine');
  await fill(user, page.getByLabelText('What the agent should do'), 'Verify local changes');
  await update();
  await user.click(page.getByRole('button', { name: 'Close new routine' }));
  await update();
  await toHome(user);
  await update();
  expect(reloads()).toBe(0);
  act(() => void (window.location.hash = '#routines=p1'));
  await user.click(await screen.findByRole('button', { name: 'New routine' }));
  const again = await region('New routine');
  await user.click(again.getAllByRole('button', { name: 'Create routine' })[0]!);
  await region('Verify local changes');
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('a change of a routine that is not saved holds it, until it is saved', async () => {
  const { user, update } = start('#routines=p1');
  const row = await region('Dependency check');
  await user.click(row.getByRole('button', { name: 'Dependency check' }));
  const save = vi.spyOn(api, 'updateRoutine').mockRejectedValueOnce(new Error('the disk is full'));
  const prompt = row.getByLabelText('What the agent should do');
  await fill(user, prompt, ' And the licences.');
  act(() => prompt.blur());
  await waitFor(() => expect(save).toHaveBeenCalled());
  await update();
  await toHome(user);
  await update();
  expect(reloads()).toBe(0);
  act(() => void (window.location.hash = '#routines=p1'));
  await user.click((await region('Dependency check')).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('a value that Edit project could not save holds it, also behind another page', async () => {
  const { user, update } = start('#project=p3');
  const name = (await region('Edit project')).getByRole<HTMLInputElement>('textbox', { name: 'Name' });
  const before = name.value;
  const save = vi.spyOn(api, 'updateProject').mockRejectedValueOnce(new Error('the disk is full'));
  await user.clear(name);
  await user.type(name, 'Another name{Enter}');
  await waitFor(() => expect(save).toHaveBeenCalled());
  await update();
  await toHome(user);
  await update();
  expect(reloads()).toBe(0);
  act(() => void (window.location.hash = '#project=p3'));
  const again = (await region('Edit project')).getByRole<HTMLInputElement>('textbox', { name: 'Name' });
  expect(again.value).toBe('Another name');
  await user.clear(again);
  await user.type(again, `${before}{Enter}`);
  await toHome(user);
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('pages where nothing is written do not hold it', async () => {
  const { update } = start('#routines=p1');
  await region('Dependency check');
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('a name that is saved as the page of the project closes holds it only until the save ends', async () => {
  const { user, update } = start('#project=p3');
  const name = (await region('Edit project')).getByRole<HTMLInputElement>('textbox', { name: 'Name' });
  const real = api.updateProject.bind(api);
  let answer = () => {};
  const save = vi
    .spyOn(api, 'updateProject')
    .mockImplementationOnce((...sent) => new Promise((resolve) => (answer = () => resolve(real(...sent)))));
  await user.type(name, ' two');
  const written = name.value;
  await toHome(user);
  await waitFor(() => expect(save).toHaveBeenCalledWith('p3', { name: written }));
  await update();
  expect(reloads()).toBe(0);
  await act(async () => answer());
  await waitFor(async () => expect((await api.projects()).find((p) => p.id === 'p3')!.name).toBe(written));
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('what was written for a project that is removed meanwhile does not hold it', async () => {
  const { user, update } = start('#project=p3', (state) => {
    state.tasks = state.tasks.filter((t) => t.project_id !== 'p3');
  });
  const name = (await region('Edit project')).getByRole<HTMLInputElement>('textbox', { name: 'Name' });
  vi.spyOn(api, 'updateProject').mockRejectedValue(new Error('the disk is full'));
  await user.type(name, ' two{Enter}');
  await toHome(user);
  await update();
  expect(reloads()).toBe(0);
  await act(async () => void (await api.deleteProject('p3')));
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('a new routine holds it while something differs from its start, and not once all is set back', async () => {
  const { user, update } = start('#routines=p1');
  await user.click(await screen.findByRole('button', { name: 'New routine' }));
  const page = await region('New routine');
  const prompt = page.getByLabelText('What the agent should do');
  const subagents = page.getByRole('switch', { name: 'Subagents' });
  await user.type(prompt, 'Verify');
  await update();
  await user.clear(prompt);
  await user.click(subagents);
  await update();
  expect(reloads()).toBe(0);
  await user.click(subagents);
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('a draft that only the page has goes with its thread, also when that is deleted without a connection', async () => {
  const { user, update, lists } = start('#task=t3');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError');
  });
  onTestFinished(() => full.mockRestore());
  await fill(user, composer(), 'Cover vt100 too');
  await toHome(user);
  await update();
  expect(reloads()).toBe(0);
  await lists((snapshot) => ({ ...snapshot, sessions: snapshot.sessions.filter((s) => s.id !== 't3') }));
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});

test('a message that the full storage did not take holds it, until it is stored', async () => {
  const { user, update } = start('#new=p1');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError');
  });
  onTestFinished(() => full.mockRestore());
  await fill(user, composer(), 'Add a sitemap');
  await toHome(user);
  await update();
  expect(reloads()).toBe(0);
  full.mockRestore();
  act(() => void (window.location.hash = '#new=p1'));
  await waitFor(() => expect(composer()?.value).toBe('Add a sitemap'));
  await toHome(user);
  await update();
  await waitFor(() => expect(reloads()).toBe(1));
});
