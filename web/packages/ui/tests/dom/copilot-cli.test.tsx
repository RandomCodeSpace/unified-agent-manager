import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type SessionSummary } from '../../src/api';
import { withUam, renderApp, type User } from './render';

const NOTICE = 'Copilot CLI update available';
const REQUIRED = 'Copilot CLI update required';
// An update ends at the first poll after it finished: 2 s after it started, in the mock.
const POLLED = { timeout: 8000 };

/** The Copilot CLI group in Settings → GitHub Copilot. */
async function cli(user: User) {
  await user.click(await screen.findByRole('button', { name: 'GitHub Copilot', exact: true }));
  const card = within(await screen.findByRole('region', { name: 'GitHub Copilot' }));
  return within(await card.findByRole('group', { name: 'Copilot CLI' }));
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('Copilot CLI version and update', () => {
  test('up to date: the version shows, and neither Settings nor its GitHub Copilot page carries a notice', async () => {
    const { user } = renderApp('#settings');
    const group = await cli(user);
    expect(await group.findByText('1.0.92')).toBeTruthy();
    expect(group.getByText(/^Up to date · Checked/)).toBeTruthy();
    // One Check again, for the sign-in and the CLI: it reads both anew.
    const account = vi.spyOn(api, 'account');
    const version = vi.spyOn(api, 'providerCli');
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(version).toHaveBeenCalledWith('copilot', true));
    expect(account).toHaveBeenCalledWith('copilot');
    expect(await group.findByText(/^Up to date · Checked/)).toBeTruthy();
    expect(group.queryByRole('button', { name: /^Update to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'GitHub Copilot', description: NOTICE })).toBeNull();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  test('an update on offer names both versions on the GitHub Copilot page and puts no dot on Settings or the page', async () => {
    const { user } = renderApp('?cli=outdated');
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const group = await cli(user);
    expect(await group.findByText('1.0.89')).toBeTruthy();
    expect(group.getByText(/^1\.0\.92 available · Checked/)).toBeTruthy();
    expect(group.getByRole('button', { name: 'Update to 1.0.92' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'GitHub Copilot', exact: true }).querySelector('[data-tone]')).toBeNull();
    expect(screen.queryByText(NOTICE)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect((await screen.findByRole('button', { name: 'Settings' })).querySelector('[data-tone]')).toBeNull();
  });

  test('a CLI too old for this UAM puts a dot on Settings and on GitHub Copilot, said in words, until it is updated', async () => {
    const { user } = renderApp('?cli=too-old');
    const settings = await screen.findByRole('button', { name: 'Settings', description: REQUIRED });
    expect(settings.querySelector('[data-tone][aria-hidden="true"]')).toBeTruthy();
    await user.click(settings);
    const tab = await screen.findByRole('button', { name: 'GitHub Copilot', description: REQUIRED });
    expect(tab.querySelector('[data-tone="error"][aria-hidden="true"]')).toBeTruthy();
    const group = await cli(user);
    expect(
      await group.findByText(withUam('Copilot CLI 1.0.89 is too old for this UAM. Update to 1.0.90 or newer.')),
    ).toBeTruthy();
    await user.click(group.getByRole('button', { name: 'Update to 1.0.92' }));
    expect(await group.findByText('Copilot CLI updated to 1.0.92.', {}, POLLED)).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'GitHub Copilot', description: REQUIRED })).toBeNull(),
    );
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect((await screen.findByRole('button', { name: 'Settings' })).querySelector('[data-tone]')).toBeNull();
  });

  test('Update runs on the server until it is done, with no dot on the way', async () => {
    const { user } = renderApp('?cli=outdated#settings');
    const group = await cli(user);
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect(await group.findByText('Updating to 1.0.92…')).toBeTruthy();
    expect(
      group.getByText('Copilot threads keep running; new ones use the current version until it restarts.'),
    ).toBeTruthy();
    expect(await group.findByText('Copilot CLI updated to 1.0.92.', {}, POLLED)).toBeTruthy();
    expect(group.getByText('1.0.92')).toBeTruthy();
    expect(group.getByText(/^Up to date/)).toBeTruthy();
    expect(group.queryByText(/^Still running/)).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'GitHub Copilot', description: NOTICE })).toBeNull(),
    );
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const gear = await screen.findByRole('button', { name: 'Settings' });
    expect(gear.querySelector('[data-tone]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
  });

  test('an update already running is picked up when Settings opens again', async () => {
    const { user } = renderApp('?cli=hold#settings');
    await user.click(await (await cli(user)).findByRole('button', { name: 'Update to 1.0.92' }));
    await (await cli(user)).findByText('Updating to 1.0.92…');
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Copilot CLI' })).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await (await cli(user)).findByText('Updating to 1.0.92…')).toBeTruthy();
  });

  test('a failed update says why and offers Retry', async () => {
    const { user } = renderApp('?cli=fail#settings');
    const group = await cli(user);
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect((await group.findByRole('alert', {}, POLLED)).textContent).toMatch(
      /^Could not update to 1\.0\.92: npm install -g @github\/copilot@1\.0\.92 failed/,
    );
    expect(group.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Update to 1.0.92' })).toBeNull();
  });

  test('an update while a Task works installs it and says the CLI restarts once none is busy', async () => {
    const { user } = renderApp('?cli=busy#settings');
    const group = await cli(user);
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect(await group.findByText('Copilot CLI updated to 1.0.92.', {}, POLLED)).toBeTruthy();
    expect(group.getByText('1.0.92')).toBeTruthy();
    expect(
      group.getByText('Still running 1.0.89; restarts when no Copilot thread is working or waiting.'),
    ).toBeTruthy();
    expect(group.queryByRole('button', { name: /^Update to/ })).toBeNull();
  });

  test('a refused update shows the server message', async () => {
    vi.spyOn(api, 'updateProviderCli').mockRejectedValue(
      new ApiError(409, 'no update of the GitHub Copilot CLI is available'),
    );
    const { user } = renderApp('?cli=outdated#settings');
    const group = await cli(user);
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect((await group.findByRole('alert')).textContent).toBe(
      'Could not update: no update of the GitHub Copilot CLI is available',
    );
    expect(group.getByRole('button', { name: 'Update to 1.0.92' })).toBeTruthy();
  });

  test('a CLI UAM cannot update says why, with no Update and no notice', async () => {
    const { user } = renderApp('?cli=manual#settings');
    const group = await cli(user);
    expect(
      await group.findByText(
        withUam(/^UAM cannot update it here: copilot at \/usr\/local\/bin\/copilot is not an npm global install/),
      ),
    ).toBeTruthy();
    expect(group.queryByRole('button', { name: /^Update to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
  });

  test('a release the SDK refused is named, not offered', async () => {
    const { user } = renderApp('?cli=incompatible#settings');
    const group = await cli(user);
    expect(await group.findByText(withUam(/^1\.0\.95 needs a newer UAM · Checked/))).toBeTruthy();
    expect(group.queryByRole('button', { name: /^Update to/ })).toBeNull();
  });
});

describe('Copilot runtime restart', () => {
  test('a stalled runtime shows the amber note; Restart names the working threads, restarts and reports the count', async () => {
    vi.spyOn(api, 'providerCli').mockResolvedValue({
      installed: '1.0.92',
      latest: '1.0.92',
      update_available: false,
      state: 'idle',
      checked_at: '2026-10-25T10:00:00Z',
      stalled: 1,
    });
    vi.spyOn(api, 'sessions').mockResolvedValue([
      { id: 't-1', provider: 'copilot', state: 'working', name: 'Fix the build', title: '' },
      { id: 't-2', provider: 'copilot', state: 'awaiting_answer', name: '', title: 'Review notes' },
      { id: 't-3', provider: 'copilot', state: 'completed', name: 'Done already', title: '' },
      { id: 't-4', provider: 'other', state: 'working', name: 'Not Copilot', title: '' },
    ] as unknown as SessionSummary[]);
    const restart = vi.spyOn(api, 'restartProviderCli').mockResolvedValue({ interrupted: 2 });
    const { user } = renderApp('#settings');
    const group = await cli(user);
    expect(await group.findByText(/stopped answering 1 thread twice in a row/)).toBeTruthy();
    await user.click(group.getByRole('button', { name: 'Restart Copilot runtime' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Fix the build')).toBeTruthy();
    expect(dialog.getByText('Review notes')).toBeTruthy();
    expect(dialog.queryByText('Done already')).toBeNull();
    expect(dialog.queryByText('Not Copilot')).toBeNull();
    expect(restart).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Restart' }));
    expect(restart).toHaveBeenCalledWith('copilot');
    expect(await group.findByText('Copilot restarted. 2 threads stopped; send their message again.')).toBeTruthy();
  });
});
