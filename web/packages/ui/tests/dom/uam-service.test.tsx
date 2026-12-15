import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { renderApp } from './render';

const NOTICE = 'UAM v0.16.0 installed; restart to run it';

/** The Version group of Settings → UAM and access → UAM. */
async function card() {
  const page = await screen.findByRole('button', { name: 'UAM and access', exact: true });
  if (page.getAttribute('aria-current') !== 'page') page.click();
  const region = within(await screen.findByRole('region', { name: 'UAM' }));
  return within(await region.findByRole('group', { name: 'Version' }));
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('UAM version and restart', () => {
  test('the installed version running: the version shows, no Restart and no notice', async () => {
    renderApp('#settings');
    const group = await card();
    expect(await group.findByText('dev-mock')).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Restart' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
    expect(screen.queryByRole('button', { name: 'UAM and access', description: 'Restart available' })).toBeNull();
  });

  test('a newer version installed puts a dot on Settings and UAM and access, names both versions and offers Restart', async () => {
    const { user } = renderApp('?uam=installed');
    const settings = await screen.findByRole('button', { name: 'Settings', description: NOTICE });
    expect(settings.querySelector('[data-tone="warning"][aria-hidden="true"]')).toBeTruthy();
    await user.click(settings);
    const tab = await screen.findByRole('button', { name: 'UAM and access', description: 'Restart available' });
    expect(tab.querySelector('[data-tone="warning"][aria-hidden="true"]')).toBeTruthy();
    const group = await card();
    expect(await group.findByText('UAM v0.16.0 is installed (running dev-mock).')).toBeTruthy();
    await user.click(group.getByRole('button', { name: 'Restart' }));
    expect(await group.findByText('Restarting onto UAM v0.16.0…')).toBeTruthy();
  });

  test('a restart while a task works waits, and says so', async () => {
    const { user } = renderApp('?uam=busy#settings');
    const group = await card();
    await user.click(await group.findByRole('button', { name: 'Restart' }));
    expect(await group.findByText('Restarts when no thread is working or waiting.')).toBeTruthy();
    expect(group.getByText('UAM v0.16.0 is installed (running dev-mock).')).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Restart' })).toBeNull();
  });

  test('an installed binary that cannot be read says why, with no Restart and no notice', async () => {
    renderApp('?uam=error#settings');
    const group = await card();
    expect(await group.findByText('Could not read the installed UAM: run uam version: exit status 2')).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Restart' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
  });

  test('a refused restart shows the server message', async () => {
    vi.spyOn(api, 'restartService').mockRejectedValue(
      new ApiError(409, 'cannot restart: run uam version: exit status 2'),
    );
    const { user } = renderApp('?uam=installed#settings');
    const group = await card();
    await user.click(await group.findByRole('button', { name: 'Restart' }));
    expect((await group.findByRole('alert')).textContent).toBe(
      'Could not restart: cannot restart: run uam version: exit status 2',
    );
  });

  test('a refused restart reads the status again: an installed binary that cannot be read loses Restart', async () => {
    const { user } = renderApp('?uam=installed#settings');
    const group = await card();
    const restart = await group.findByRole('button', { name: 'Restart' });
    vi.spyOn(api, 'restartService').mockRejectedValue(
      new ApiError(409, 'cannot restart: run uam version: exit status 3'),
    );
    vi.spyOn(api, 'service').mockResolvedValue({
      running: 'dev-mock',
      restart: 'none',
      error: 'run uam version: exit status 3',
    });
    await user.click(restart);
    expect((await group.findByRole('alert')).textContent).toBe(
      'Could not restart: cannot restart: run uam version: exit status 3',
    );
    expect(await group.findByText('Could not read the installed UAM: run uam version: exit status 3')).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Restart' })).toBeNull();
    expect(group.queryByText(/is installed \(running/)).toBeNull();
  });

  test('UAM and access shown again reads the status again', async () => {
    const { user } = renderApp('?uam=installed#settings');
    const group = await card();
    expect(await group.findByText('UAM v0.16.0 is installed (running dev-mock).')).toBeTruthy();
    const read = vi.spyOn(api, 'service').mockResolvedValue({
      running: 'dev-mock',
      restart: 'none',
      error: 'run uam version: exit status 3',
    });
    await user.click(screen.getByRole('button', { name: 'New threads', exact: true }));
    expect(read).not.toHaveBeenCalled();
    const again = await card();
    expect(await again.findByText('Could not read the installed UAM: run uam version: exit status 3')).toBeTruthy();
    expect(again.queryByRole('button', { name: 'Restart' })).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
