import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type SessionSummary } from '../../src/api';
import { withUam, renderApp } from './render';
import { closeSettings, pageRow, setting } from './settings-page';

const NOTICE = 'Copilot CLI update available';
const REQUIRED = 'Copilot CLI update required';
// An update ends at the first poll after it finished: 2 s after it started, in the mock.
const POLLED = { timeout: 8000 };

/** The row of the Copilot CLI in Settings, Accounts. */
async function cli() {
  if (!screen.queryByRole('region', { name: 'Accounts' })) (await pageRow('Accounts')).click();
  await waitFor(() => setting('copilot-cli'));
  return within(setting('copilot-cli'));
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('Copilot CLI version and update', () => {
  test('up to date: the version shows, and neither Settings nor its page Accounts has a notice', async () => {
    const { user } = renderApp('#settings');
    const group = await cli();
    expect(await group.findByText('Copilot CLI 1.0.92')).toBeTruthy();
    expect(group.getByText(/^Up to date, checked/)).toBeTruthy();
    // One Check again, for the sign-in and the CLI: it reads both anew.
    const account = vi.spyOn(api, 'account');
    const version = vi.spyOn(api, 'providerCli');
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(version).toHaveBeenCalledWith('copilot', true));
    expect(account).toHaveBeenCalledWith('copilot');
    expect(await group.findByText(/^Up to date, checked/)).toBeTruthy();
    expect(group.queryByRole('button', { name: /^Update to/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
    expect((await pageRow('Accounts')).textContent?.trim()).toBe('Accounts');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  test('an update on offer names both versions at its row and puts nothing on Settings or in the list', async () => {
    const { user } = renderApp('?cli=outdated');
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const group = await cli();
    expect(await group.findByText('Copilot CLI 1.0.89')).toBeTruthy();
    expect(group.getByText(/^1\.0\.92 available, checked/)).toBeTruthy();
    expect(group.getByRole('button', { name: 'Update to 1.0.92' })).toBeTruthy();
    expect((await pageRow('Accounts')).textContent?.trim()).toBe('Accounts');
    expect(screen.queryByText(NOTICE)).toBeNull();
    await closeSettings(user);
    expect((await screen.findByRole('button', { name: 'Settings' })).querySelector('[data-tone]')).toBeNull();
  });

  test('a CLI too old for this UAM puts a dot on Settings and an error at Accounts until it is updated', async () => {
    const { user } = renderApp('?cli=too-old');
    const settings = await screen.findByRole('button', { name: 'Settings', description: REQUIRED });
    expect(settings.querySelector('[data-tone][aria-hidden="true"]')).toBeTruthy();
    await user.click(settings);
    expect(within(await pageRow('Accounts')).getByTitle(REQUIRED).textContent).toBe('1 error');
    const group = await cli();
    expect(
      await group.findByText(withUam('Copilot CLI 1.0.89 is too old for this UAM. Update to 1.0.90 or newer.')),
    ).toBeTruthy();
    await user.click(group.getByRole('button', { name: 'Update to 1.0.92' }));
    expect(await group.findByText('Copilot CLI updated to 1.0.92.', {}, POLLED)).toBeTruthy();
    await waitFor(async () => expect((await pageRow('Accounts')).textContent?.trim()).toBe('Accounts'));
    await closeSettings(user);
    expect((await screen.findByRole('button', { name: 'Settings' })).querySelector('[data-tone]')).toBeNull();
  });

  test('Update runs on the server until it is done, with no dot on the way', async () => {
    const { user } = renderApp('?cli=outdated#settings');
    const group = await cli();
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect(await group.findByText(/^Updating to 1\.0\.92…/)).toBeTruthy();
    expect(
      group.getByText(/Copilot threads keep running; new ones use the current version until it restarts\./),
    ).toBeTruthy();
    expect(await group.findByText('Copilot CLI updated to 1.0.92.', {}, POLLED)).toBeTruthy();
    expect(group.getByText('Copilot CLI 1.0.92')).toBeTruthy();
    expect(group.getByText(/^Up to date/)).toBeTruthy();
    expect(group.queryByText(/^Still running/)).toBeNull();
    expect((await pageRow('Accounts')).textContent?.trim()).toBe('Accounts');
    await closeSettings(user);
    const gear = await screen.findByRole('button', { name: 'Settings' });
    expect(gear.querySelector('[data-tone]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
  });

  test('an update already running is picked up when Settings opens again', async () => {
    const { user } = renderApp('?cli=hold#settings');
    await user.click(await (await cli()).findByRole('button', { name: 'Update to 1.0.92' }));
    await (await cli()).findByText(/^Updating to 1\.0\.92…/);
    await closeSettings(user);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await (await cli()).findByText(/^Updating to 1\.0\.92…/)).toBeTruthy();
  });

  test('a failed update says why and offers Try again', async () => {
    const { user } = renderApp('?cli=fail#settings');
    const group = await cli();
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect((await group.findByRole('alert', {}, POLLED)).textContent).toMatch(
      /^Could not update to 1\.0\.92: npm install -g @github\/copilot@1\.0\.92 failed/,
    );
    expect(group.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Update to 1.0.92' })).toBeNull();
  });

  test('an update while a Task works installs it and says the CLI restarts once none is busy', async () => {
    const { user } = renderApp('?cli=busy#settings');
    const group = await cli();
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect(await group.findByText('Copilot CLI updated to 1.0.92.', {}, POLLED)).toBeTruthy();
    expect(group.getByText('Copilot CLI 1.0.92')).toBeTruthy();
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
    const group = await cli();
    await user.click(await group.findByRole('button', { name: 'Update to 1.0.92' }));
    expect((await group.findByRole('alert')).textContent?.trim()).toBe(
      'Could not update: no update of the GitHub Copilot CLI is available',
    );
    expect(group.getByRole('button', { name: 'Update to 1.0.92' })).toBeTruthy();
  });

  test('a CLI UAM cannot update says why, with no Update and no notice', async () => {
    const { user } = renderApp('?cli=manual#settings');
    const group = await cli();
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
    const group = await cli();
    expect(await group.findByText(withUam(/^1\.0\.95 needs a newer UAM, checked/))).toBeTruthy();
    expect(group.queryByRole('button', { name: /^Update to/ })).toBeNull();
  });
});

describe('Copilot runtime restart', () => {
  test('a stalled runtime says so; Restart runtime names the working threads, restarts and reports the count', async () => {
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
    const group = await cli();
    expect(await group.findByText(/stopped answering 1 thread twice in a row/)).toBeTruthy();
    await user.click(group.getByRole('button', { name: 'Restart runtime…' }));
    const dialog = within(await group.findByRole('group', { name: '2 threads working or waiting will stop:' }));
    expect(dialog.getByText('Fix the build')).toBeTruthy();
    expect(dialog.getByText('Review notes')).toBeTruthy();
    expect(dialog.queryByText('Done already')).toBeNull();
    expect(dialog.queryByText('Not Copilot')).toBeNull();
    expect(restart).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Restart and stop 2 threads' }));
    expect(restart).toHaveBeenCalledWith('copilot');
    expect(await group.findByText('Copilot restarted. 2 threads stopped; send their message again.')).toBeTruthy();
  });
});
