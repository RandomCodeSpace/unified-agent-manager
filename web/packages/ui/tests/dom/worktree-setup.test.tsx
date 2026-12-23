// A new worktree's setup (worktree_setup.go): the command's row in Settings, and the Thread while it runs.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import * as mockData from '../../src/mock/data';
import { composer, fill, openTask, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

const patched = (calls: Parameters<typeof window.fetch>[], url: string, body: string) =>
  calls.some(([u, init]) => u === url && init?.method === 'PATCH' && init.body === body);

/** Opens t3 as the service reports a Thread whose first message waits for the setup. */
async function openSettingUp() {
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  Object.assign(task, {
    state: 'starting',
    setup_started_at: new Date(Date.now() - 12_000).toISOString(),
    queued: 1,
    queue: [
      {
        request_id: 'q1',
        text: 'Add dark mode',
        queued_at: new Date().toISOString(),
        settings: { model: '', effort: '', context_size: 'default' },
      },
    ],
  });
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  return { ...(await openTask('t3')), task };
}

test('Settings has a setup command for each Project that can have a worktree, off until one is typed and nothing suggested', async () => {
  const state = mockData.seed();
  state.projects.find((p) => p.id === 'p2')!.unavailable = ['worktree'];
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await user.click(screen.getByRole('button', { name: 'Projects & worktrees', exact: true }));
  const card = within(await screen.findByRole('region', { name: 'Worktree setup' }));
  const names = card.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
  expect(names).toContain('Set the setup command of notes-site');
  expect(names).toHaveLength(state.projects.filter((p) => !p.scratch).length - 1);
  const row = within(
    card
      .getAllByRole('listitem')
      .find((li) => within(li).queryByRole('button', { name: 'Set the setup command of notes-site' }))!,
  );
  expect(row.getByText('Off')).toBeTruthy();
  await user.click(row.getByRole('button', { name: 'Set the setup command of notes-site' }));
  const field = row.getByRole<HTMLInputElement>('textbox', { name: 'Setup command of notes-site' });
  expect(field.value).toBe('');
  const fetch = vi.spyOn(window, 'fetch');
  await user.type(field, 'npm ci{Enter}');
  await waitFor(() => expect(patched(fetch.mock.calls, '/api/projects/p3', '{"setup_command":"npm ci"}')).toBe(true));
  expect(await row.findByText('Runs in each new worktree')).toBeTruthy();
  expect(row.getByText('npm ci')).toBeTruthy();
  // Saved empty, it is off again.
  await user.click(row.getByRole('button', { name: 'Change the setup command of notes-site' }));
  await user.clear(row.getByRole('textbox', { name: 'Setup command of notes-site' }));
  await user.click(row.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patched(fetch.mock.calls, '/api/projects/p3', '{"setup_command":""}')).toBe(true));
  expect(await row.findByText('Off')).toBeTruthy();
});

test('while the setup runs, the live line says so with its time, the message waits for it, and Stop is there', async () => {
  const { task, mock } = await openSettingUp();
  const conversation = await screen.findByRole('region', { name: 'Conversation' });
  const line = (await within(conversation).findByText('Setting up the worktree')).closest('[data-live-line]')!;
  expect(line.textContent).toMatch(/1[2-9]s/);
  expect(conversation.querySelectorAll('[data-live-line]')).toHaveLength(1);
  expect(await screen.findByText('Sent after the setup')).toBeTruthy();
  expect(screen.getByTitle('Add dark mode')).toBeTruthy();
  expect(within(composer().form!).getByRole('button', { name: /^Stop/ })).toBeTruthy();
  // It ends: the line goes with it.
  Object.assign(task, { state: 'working', setup_started_at: undefined });
  mock.broadcast('session', { session: task });
  await waitFor(() => expect(within(conversation).queryByText('Setting up the worktree')).toBeNull());
});

test('a message sent while the setup runs waits behind the first, with one Send and no turn to join', async () => {
  const { user, mock } = await openSettingUp();
  await screen.findByText('Sent after the setup');
  await fill(user, composer(), 'and a test');
  expect(within(composer().form!).queryByRole('button', { name: 'More send options' })).toBeNull();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(1));
  expect(mock.received.find((r) => r.route === 'prompt')!.body).toMatchObject({ text: 'and a test', mode: 'queue' });
});
