import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type ServiceStatus } from '../../src/api';
import { restartWaitCaption } from '../../src/lib/restart';
import { about } from './about';
import { pageRow } from './settings-page';
import { withUam, renderApp } from './render';

const NOTICE = 'UAM v0.16.0 installed; restart to run it';

/** The row of UAM in Settings, Health. */
async function card() {
  if (!screen.queryByRole('region', { name: 'Health' })) (await pageRow('Health')).click();
  const page = within(await screen.findByRole('region', { name: 'Health' }));
  return within(await page.findByRole('list', { name: 'UAM' }));
}

/** What the row asks while Threads are busy. */
const question = async () => within(await screen.findByRole('group', { name: /^Restart UAM\? / }));

/** Opens the sidebar logo's right-click menu and returns its popup. */
async function openLogoMenu() {
  const logo = await screen.findByRole('button', { name: /Hide sidebar/ });
  fireEvent.contextMenu(logo);
  return within(await screen.findByRole('menu'));
}

afterEach(() => {
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('UAM version and restart', () => {
  test('same version running: Restart UAM is always there, no word at Health, and a press while idle restarts at once', async () => {
    const { user } = renderApp('#settings');
    const group = await card();
    expect(await group.findByRole('heading', { name: 'UAM dev-mock is running' })).toBeTruthy();
    expect(group.queryByText(/A restart keeps/)).toBeNull();
    expect(await about(user, 'UAM dev-mock is running')).toBe('A restart keeps the flags and the environment.');
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
    expect(within(await pageRow('Health')).queryByTitle('Restart available')).toBeNull();

    const restart = group.getByRole('button', { name: 'Restart UAM' });
    await user.click(restart);
    expect(screen.queryByRole('group', { name: /^Restart UAM\?/ })).toBeNull();
    expect(await group.findByText(withUam('Restarting UAM dev-mock…'))).toBeTruthy();
  });

  test('a newer version installed puts a dot on Settings and Restart at Health, names both versions and offers Restart onto vX', async () => {
    const { user } = renderApp('?uam=installed');
    const settings = await screen.findByRole('button', { name: 'Settings', description: NOTICE });
    expect(settings.querySelector('[data-tone="warning"][aria-hidden="true"]')).toBeTruthy();
    await user.click(settings);
    expect(within(await pageRow('Health')).getByTitle('Restart available').textContent).toBe('Restart');
    const group = await card();
    expect(await group.findByRole('heading', { name: 'UAM dev-mock is running' })).toBeTruthy();
    expect(group.getByText('UAM v0.16.0 is installed. A restart runs it.')).toBeTruthy();
    await user.click(group.getByRole('button', { name: 'Restart onto v0.16.0' }));
    expect(screen.queryByRole('group', { name: /^Restart UAM\?/ })).toBeNull();
    expect(await group.findByText(withUam('Restarting UAM v0.16.0…'))).toBeTruthy();
  });

  test('Restart with busy threads asks in its row with their names and states, and supports Cancel, Restart when idle and Restart now', async () => {
    const { user } = renderApp('?uam=busy#settings');
    const group = await card();
    const trigger = await group.findByRole('button', { name: 'Restart onto v0.16.0' });
    await user.click(trigger);

    const dialog = await question();
    expect(dialog.getByText('Restart UAM? 2 threads are busy')).toBeTruthy();
    expect(
      dialog.getByText(
        'Restart now stops them. Those in Allow all go on by themselves afterwards; the others show Interrupted.',
      ),
    ).toBeTruthy();
    expect(dialog.getByText('Fix session timeout')).toBeTruthy();
    expect(dialog.getByText('Working')).toBeTruthy();
    expect(dialog.getByText('Bump katex override')).toBeTruthy();
    expect(dialog.getByText('Needs answer')).toBeTruthy();

    expect(dialog.getByRole('button', { name: 'Restart now (stops 2 threads)' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Restart when idle' })).toBeTruthy();
    // Cancel stands where the first press was, with the focus. It leaves the service unchanged.
    const cancel = group.getByRole('button', { name: /^Cancel/ });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await user.click(cancel);
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Restart UAM\?/ })).toBeNull());
    expect(group.getByRole('button', { name: 'Restart onto v0.16.0' })).toBeTruthy();

    // Restart when idle enters waiting state with busy thread names, Restart now and Cancel restart.
    await user.click(group.getByRole('button', { name: 'Restart onto v0.16.0' }));
    const confirm2 = await question();
    await user.click(confirm2.getByRole('button', { name: 'Restart when idle' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Restart UAM\?/ })).toBeNull());
    expect(
      await group.findByText(
        'Restarts when no thread is working or waiting. Waiting for Fix session timeout (Working) and Bump katex override (Needs answer).',
      ),
    ).toBeTruthy();
    expect(group.queryByRole('button', { name: 'Restart onto v0.16.0' })).toBeNull();
    expect(group.getByRole('button', { name: 'Restart now (stops 2 threads)' })).toBeTruthy();
    expect(group.getByRole('button', { name: 'Cancel restart' })).toBeTruthy();

    // Cancel restart returns to the offered button.
    await user.click(group.getByRole('button', { name: 'Cancel restart' }));
    expect(await group.findByRole('button', { name: 'Restart onto v0.16.0' })).toBeTruthy();

    // Restart now from the confirm sends { now: true } and starts restarting.
    const spy = vi.spyOn(api, 'restartService');
    await user.click(group.getByRole('button', { name: 'Restart onto v0.16.0' }));
    const confirm3 = await question();
    await user.click(confirm3.getByRole('button', { name: 'Restart now (stops 2 threads)' }));
    expect(spy).toHaveBeenCalledWith({ now: true });
    expect(await group.findByText(withUam('Restarting UAM v0.16.0…'))).toBeTruthy();
  });

  test('waiting state Restart now forces the pending restart immediately', async () => {
    const { user } = renderApp('?uam=busy-same#settings');
    const group = await card();
    await user.click(await group.findByRole('button', { name: 'Restart UAM…' }));
    const dialog = await question();
    await user.click(dialog.getByRole('button', { name: 'Restart when idle' }));

    const force = await group.findByRole('button', { name: 'Restart now (stops 2 threads)' });
    const spy = vi.spyOn(api, 'restartService');
    await user.click(force);
    expect(spy).toHaveBeenCalledWith({ now: true });
    expect(await group.findByText(withUam('Restarting UAM dev-mock…'))).toBeTruthy();
  });

  test('a restart that waits for a backup says so, in Settings and above the logo menu', async () => {
    const waits: ServiceStatus = {
      running: 'dev-mock',
      installed: 'dev-mock',
      restart: 'pending',
      started_at: new Date().toISOString(),
      backup: true,
    };
    vi.spyOn(api, 'service').mockResolvedValue(waits);
    renderApp('#settings');
    const group = await card();
    expect(
      await group.findByText(
        withUam('Restarts when no thread is working or waiting. Waiting for the backup to end. Restart now stops it.'),
      ),
    ).toBeTruthy();
    expect(group.getByRole('button', { name: 'Restart now' })).toBeTruthy();
    expect(restartWaitCaption(0, true)).toBe('Restart waits for a backup');
    expect(restartWaitCaption(2, true)).toBe('Restart waits for 2 threads and a backup');
  });

  test('sidebar logo menu offers Restart UAM (and warning Restart onto vX when newer), idle restart, busy confirm and waiting state', async () => {
    const { user } = renderApp('?uam=busy');
    const menu = await openLogoMenu();
    expect(menu.getByRole('menuitem', { name: 'Suggest auto settle' })).toBeTruthy();
    const restartItem = menu.getByRole('menuitem', { name: 'Restart onto v0.16.0' });
    expect(restartItem.getAttribute('data-tone')).toBe('attention');

    // Selecting while busy opens the same confirm anchored to the logo.
    await user.click(restartItem);
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Restart UAM? 2 threads are busy')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Restart when idle' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    // Reopening the logo menu while waiting shows the caption, Restart now and Cancel restart.
    const waitingMenu = await openLogoMenu();
    expect(waitingMenu.getByText('Restart waits for 2 threads')).toBeTruthy();
    expect(waitingMenu.getByRole('menuitem', { name: 'Restart now (stops 2 threads)' })).toBeTruthy();
    const cancelItem = waitingMenu.getByRole('menuitem', { name: 'Cancel restart' });
    await user.click(cancelItem);

    // After cancelling, Restart onto v0.16.0 is back; forcing restarts immediately and shows Restarting UAM vX…
    const afterCancel = await openLogoMenu();
    await user.click(afterCancel.getByRole('menuitem', { name: 'Restart onto v0.16.0' }));
    const dialog2 = within(await screen.findByRole('alertdialog'));
    await user.click(dialog2.getByRole('button', { name: 'Restart now (stops 2 threads)' }));
    expect(await screen.findByText(withUam('Restarting UAM v0.16.0…'))).toBeTruthy();
    const restartingMenu = await openLogoMenu();
    expect(restartingMenu.getByRole('menuitem', { name: 'Restarting UAM v0.16.0…' })).toBeTruthy();
  });

  test('sidebar logo menu same-version idle press restarts at once without confirm', async () => {
    const { user } = renderApp();
    const menu = await openLogoMenu();
    const item = menu.getByRole('menuitem', { name: 'Restart UAM' });
    expect(item.className).not.toContain('text-warning');
    await user.click(item);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await screen.findByText(withUam('Restarting UAM dev-mock…'))).toBeTruthy();
  });

  test('post-restart notes detect a same-version restart by started_at and report interrupted threads after reload', async () => {
    // Forced restart recorded in sessionStorage before reload onto the same version with a new started_at.
    sessionStorage.setItem(
      'uam.restart',
      JSON.stringify({
        from_version: 'dev-mock',
        from_started_at: '2026-12-17T04:00:00Z',
        forced: true,
        interrupted: ['Fix session timeout', 'Bump katex override'],
      }),
    );
    const restarted: ServiceStatus = {
      running: 'dev-mock',
      installed: 'dev-mock',
      restart: 'none',
      started_at: '2026-12-17T05:00:00Z',
    };
    vi.spyOn(api, 'service').mockResolvedValue(restarted);

    renderApp('#settings');
    const group = await card();
    expect(
      await group.findByText('UAM restarted on dev-mock. Interrupted: Fix session timeout and Bump katex override.'),
    ).toBeTruthy();
    expect(sessionStorage.getItem('uam.restart')).toBeNull();
  });

  test('post-restart note after a clean same-version restart reports the version without Interrupted', async () => {
    sessionStorage.setItem(
      'uam.restart',
      JSON.stringify({
        from_version: 'dev-mock',
        from_started_at: '2026-12-17T04:00:00Z',
      }),
    );
    vi.spyOn(api, 'service').mockResolvedValue({
      running: 'dev-mock',
      installed: 'dev-mock',
      restart: 'none',
      started_at: '2026-12-17T05:00:00Z',
    });

    renderApp('#settings');
    const group = await card();
    expect(await group.findByText(withUam('UAM restarted on dev-mock.'))).toBeTruthy();
    expect(group.queryByText(/Interrupted:/)).toBeNull();
  });

  test('an installed binary that cannot be read says why, with no Restart and no notice', async () => {
    renderApp('?uam=error#settings');
    const group = await card();
    expect(
      await group.findByText(withUam('Could not read the installed UAM: run uam version: exit status 2')),
    ).toBeTruthy();
    expect(group.queryByRole('button', { name: /Restart/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings', description: NOTICE })).toBeNull();
  });

  test('a refused restart shows the server message', async () => {
    vi.spyOn(api, 'restartService').mockRejectedValue(
      new ApiError(409, 'cannot restart: run uam version: exit status 2'),
    );
    const { user } = renderApp('?uam=installed#settings');
    const group = await card();
    await user.click(await group.findByRole('button', { name: 'Restart onto v0.16.0' }));
    expect((await group.findByRole('alert')).textContent).toBe(
      'Could not restart: cannot restart: run uam version: exit status 2',
    );
  });

  test('a refused restart reads the status again: an installed binary that cannot be read loses Restart', async () => {
    const { user } = renderApp('?uam=installed#settings');
    const group = await card();
    const restart = await group.findByRole('button', { name: 'Restart onto v0.16.0' });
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
    expect(
      await group.findByText(withUam('Could not read the installed UAM: run uam version: exit status 3')),
    ).toBeTruthy();
    expect(group.queryByRole('button', { name: /Restart/ })).toBeNull();
    expect(group.queryByText(/is installed/)).toBeNull();
  });

  test('Health shown again reads the status again', async () => {
    const { user } = renderApp('?uam=installed#settings');
    const group = await card();
    expect(await group.findByText('UAM v0.16.0 is installed. A restart runs it.')).toBeTruthy();
    const read = vi.spyOn(api, 'service').mockResolvedValue({
      running: 'dev-mock',
      restart: 'none',
      error: 'run uam version: exit status 3',
    });
    await user.click(await pageRow('New threads'));
    expect(read).not.toHaveBeenCalled();
    const again = await card();
    expect(
      await again.findByText(withUam('Could not read the installed UAM: run uam version: exit status 3')),
    ).toBeTruthy();
    expect(again.queryByRole('button', { name: /Restart/ })).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('the busy confirm names every state a Thread can hold a restart with', async () => {
    const { user } = renderApp('#settings');
    const group = await card();
    expect(await group.findByRole('button', { name: 'Restart UAM' })).toBeTruthy();
    vi.spyOn(api, 'service').mockResolvedValue({
      running: 'dev-mock',
      installed: 'dev-mock',
      restart: 'none',
      started_at: '2026-12-17T00:00:00Z',
      busy: [
        { id: 't1', title: 'Open the repo', state: 'starting' },
        { id: 't2', title: 'Run migrations', state: 'awaiting_permission' },
        { id: 't3', title: 'Reply waits', state: 'queued' },
        { id: 't4', title: 'Shrink context', state: 'compacting' },
      ],
      busy_total: 4,
    });
    // Showing the page again reads the status with the busy Threads.
    await user.click(await pageRow('New threads'));
    const again = await card();
    await user.click(await again.findByRole('button', { name: 'Restart UAM…' }));
    const dialog = await question();
    expect(dialog.getByText('Restart UAM? 4 threads are busy')).toBeTruthy();
    for (const label of ['Starting', 'Needs permission', 'Queued', 'compacting'])
      expect(dialog.getByText(label)).toBeTruthy();
  });

  test('a refused Cancel restart in Settings says why and keeps the waiting restart', async () => {
    const { user } = renderApp('?uam=busy-same#settings');
    const group = await card();
    await user.click(await group.findByRole('button', { name: 'Restart UAM…' }));
    await user.click((await question()).getByRole('button', { name: 'Restart when idle' }));
    const cancel = await group.findByRole('button', { name: 'Cancel restart' });
    vi.spyOn(api, 'cancelRestartService').mockRejectedValue(new ApiError(500, 'disk full'));
    await user.click(cancel);
    expect((await group.findByRole('alert')).textContent).toBe('Could not cancel restart: disk full');
  });

  test('the logo menu says why a restart or a cancel was refused', async () => {
    vi.spyOn(api, 'restartService').mockRejectedValueOnce(
      new ApiError(409, 'cannot restart: run uam version: exit status 2'),
    );
    const { user } = renderApp('?uam=busy');
    await user.click((await openLogoMenu()).getByRole('menuitem', { name: 'Restart onto v0.16.0' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Restart when idle' }));
    expect(await screen.findByText('Could not restart: cannot restart: run uam version: exit status 2')).toBeTruthy();
    // The question stays after a refusal, says so, and Cancel leaves it.
    const refused = within(screen.getByRole('alertdialog'));
    expect((await refused.findByRole('alert')).textContent).toBe('Could not restart.');
    await user.click(refused.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await user.click((await openLogoMenu()).getByRole('menuitem', { name: 'Restart onto v0.16.0' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Restart when idle' }));
    vi.spyOn(api, 'cancelRestartService').mockRejectedValue(new ApiError(500, 'disk full'));
    await user.click((await openLogoMenu()).getByRole('menuitem', { name: 'Cancel restart' }));
    expect(await screen.findByText('Could not cancel restart: disk full')).toBeTruthy();
  });

  test('a restart record that is not JSON is ignored', async () => {
    sessionStorage.setItem('uam.restart', '{not json');
    renderApp('#settings');
    const group = await card();
    expect(await group.findByRole('heading', { name: 'UAM dev-mock is running' })).toBeTruthy();
    expect(group.getByRole('status').textContent).toBe('');
    expect(group.queryByText(withUam(/UAM restarted on/))).toBeNull();
  });

  test('the logo menu follows a restart and says when UAM is back', async () => {
    const { user } = renderApp();
    await user.click((await openLogoMenu()).getByRole('menuitem', { name: 'Restart UAM' }));
    expect(await screen.findByText(withUam('Restarting UAM dev-mock…'))).toBeTruthy();
    vi.spyOn(api, 'service').mockResolvedValue({
      running: 'dev-mock',
      installed: 'dev-mock',
      restart: 'none',
      started_at: '2099-01-01T00:00:00Z',
    });
    expect(await screen.findByText(withUam('UAM restarted on dev-mock.'), {}, { timeout: 5000 })).toBeTruthy();
  });
});
