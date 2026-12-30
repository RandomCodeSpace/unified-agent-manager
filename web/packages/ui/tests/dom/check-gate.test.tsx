// The check gate (check_gate.go): its Settings card in Projects & worktrees, and its note in the transcript.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Item } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import { openDetails, titleOf } from './details';
import { renderApp, checked } from './render';

afterEach(() => vi.restoreAllMocks());

const patched = (calls: Parameters<typeof window.fetch>[], url: string, body: string) =>
  calls.some(([u, init]) => u === url && init?.method === 'PATCH' && init.body === body);

describe('Check gate', () => {
  test('is off by default; on, each Project shows its found command, and Set saves one', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Projects & worktrees', exact: true }));
    expect(await screen.findByRole('region', { name: 'Folders' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Check commands' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Features', exact: true }));
    const features = within(await screen.findByRole('region', { name: 'Features' }));
    const toggle = features.getByRole('switch', { name: 'Check gate' });
    expect(checked(toggle)).toBe('false');
    expect(features.queryByRole('button', { name: 'Check commands' })).toBeNull();
    const fetch = vi.spyOn(window, 'fetch');
    await user.click(toggle);
    await waitFor(() => expect(patched(fetch.mock.calls, '/api/settings', '{"check_gate":true}')).toBe(true));
    await user.click(features.getByRole('button', { name: 'Check commands' }));
    const card = within(await screen.findByRole('region', { name: 'Check commands' }));
    const rows = within(await card.findByRole('list', { name: 'Check commands' }));
    await waitFor(() => expect(rows.getAllByRole('listitem')[2].textContent).toMatch(/Found in Makefile/));
    // By name, whatever the order the service has them in.
    const [dotfiles, notes, uam] = rows.getAllByRole('listitem').map((li) => within(li));
    expect(uam.getByText('make test')).toBeTruthy();
    expect(uam.getByRole('button', { name: 'Change the check command of unified-agent-manager' })).toBeTruthy();
    expect(dotfiles.getByText('Found in package.json')).toBeTruthy();
    expect(dotfiles.getByText('pnpm test')).toBeTruthy();
    expect(notes.getByText('No check command found; the gate skips this Project.')).toBeTruthy();
    await user.click(notes.getByRole('button', { name: 'Set the check command of notes-site' }));
    const field = notes.getByRole('textbox', { name: 'Check command of notes-site' });
    expect(document.activeElement).toBe(field);
    await user.type(field, 'go test ./...{Enter}');
    await waitFor(() =>
      expect(patched(fetch.mock.calls, '/api/projects/p3', '{"check_command":"go test ./..."}')).toBe(true),
    );
    await waitFor(() => expect(notes.getByText('Set here')).toBeTruthy());
    expect(notes.getByText('go test ./...')).toBeTruthy();
  });

  test('a failed check is a note in the error tone with its output a click away; a pass is one line; the prompt has no bubble', async () => {
    const prompt =
      "[uam] check gate: uam ran `make test` in this thread's folder after your last turn, and it failed (exit 2; 3 passed, 2 failed).";
    const items: Item[] = [
      { id: 'u', kind: 'user', time: '2026-12-10T00:00:00Z', text: 'Add the retry to the queue drain.' },
      { id: 'a', kind: 'assistant', time: '2026-12-10T00:00:05Z', text: 'Added a bounded retry and a test.' },
      {
        id: 'n1',
        kind: 'notice',
        time: '2026-12-10T00:00:06Z',
        text: 'UAM ran `make test` · 2 failed · sent the failures back (1 of 2)\n\n```text\n--- FAIL: TestDrainRetry (0.01s)\n    queue_test.go:88: retries = 3, want 2\n```',
      },
      { id: 'u2', kind: 'user', time: '2026-12-10T00:00:10Z', text: prompt },
      {
        id: 'a2',
        kind: 'assistant',
        time: '2026-12-10T00:00:20Z',
        text: 'Fixed the off-by-one; the check passes now.',
      },
      { id: 'n2', kind: 'notice', time: '2026-12-10T00:00:21Z', text: 'UAM ran `make test` · passed in 41s' },
    ];
    const view = render(
      <Transcript
        sessionId="s"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect(view.queryByText(/\[uam\] check gate/)).toBeNull();
    // The conversation has the words of the agent; the check is in the details.
    expect(view.queryByText('2 failed')).toBeNull();
    openDetails();
    expect(view.getByText(/ran the check, and it failed/).closest('[data-turn-inner]')).toBeTruthy();
    const failed = view.getByText('2 failed');
    const line = failed.closest('li')!;
    expect(titleOf(line)).toBe('UAM ran make test · sent the failures back (1 of 2)');
    expect(failed.closest<HTMLElement>('[data-tone]')!.dataset.tone).toBe('danger');
    const show = within(line).getByRole('button', { name: /UAM ran make test .*2 failed/ });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByText(/retries = 3/)).toBeNull();
    await userEvent.setup().click(show);
    expect(view.getByText(/retries = 3, want 2/).closest('pre')).toBeTruthy();
    expect(view.getByText(/retries = 3, want 2/).textContent).not.toContain('```');
    const passed = view.getByText('passed');
    expect(titleOf(passed.closest('li')!)).toBe('UAM ran make test · in 41s');
  });
});
