// Settings → Health: the service's checks with a next step for what is not OK, run on open and on request, and the
// report, shown whole before it is saved. The Settings icon marks what is known to be broken without a check.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, ApiError, type Health } from '../../src/api';
import { HealthSettings } from '../../src/components/settings/health';
import * as assist from '../../src/lib/assist';
import { renderApp } from './render';

const health = (over: Partial<Health> = {}): Health => ({
  checked_at: '2026-12-23T10:00:00Z',
  checks: [
    { name: 'UAM', state: 'ok', text: 'v1.2.3 is running.' },
    { name: 'GitHub Copilot sign-in', state: 'broken', text: 'Signed out.', page: 'copilot' },
    {
      name: 'Boot service',
      state: 'look',
      text: 'Not installed.',
      fix: 'On the server, run uam web stop, then uam web.',
    },
    { name: 'GitLab', state: 'ok', text: 'Signed in.', detail: 'gitlab.example.com, alex' },
    { name: 'Later', state: 'look', text: 'From a newer server.', page: 'not-a-page' },
  ],
  ...over,
});

function show(client: Partial<typeof api>) {
  const onOpenPage = vi.fn();
  render(
    <ApiContext.Provider value={{ ...api, ...client }}>
      <HealthSettings onOpenPage={onOpenPage} />
    </ApiContext.Provider>,
  );
  return { user: userEvent.setup(), onOpenPage };
}

const row = async (name: string) =>
  within((await screen.findByText(name, { exact: true })).closest<HTMLElement>('[role="listitem"], li')!);

afterEach(() => {
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

describe('Settings → Health', () => {
  test('each check says its state in words, what it found and the next step', async () => {
    const read = vi.fn(async () => health());
    const { user, onOpenPage } = show({ health: read });
    const uam = await row('UAM');
    expect(uam.getByText('OK')).toBeTruthy();
    // UAM is a word here, not the mark.
    expect(screen.getByRole('list', { name: 'Checks' }).querySelector('[data-uam-name]')).toBeNull();
    expect(uam.getByText('v1.2.3 is running.')).toBeTruthy();
    expect(uam.queryByRole('button')).toBeNull();
    const signIn = await row('GitHub Copilot sign-in');
    expect(signIn.getByText('Broken')).toBeTruthy();
    await user.click(signIn.getByRole('button', { name: 'Open GitHub Copilot' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith('copilot');
    const boot = await row('Boot service');
    expect(boot.getByText('Look at this')).toBeTruthy();
    expect(boot.getByText('On the server, run uam web stop, then uam web.')).toBeTruthy();
    expect((await row('GitLab')).getByText('gitlab.example.com, alex')).toBeTruthy();
    // A page this UI does not have is no button.
    expect((await row('Later')).queryByRole('button')).toBeNull();
    expect(read).toHaveBeenCalledOnce();
  });

  test('Check again runs the checks once more and keeps the list meanwhile', async () => {
    let done: (h: Health) => void = () => {};
    const read = vi.fn<() => Promise<Health>>().mockResolvedValueOnce(health());
    const { user } = show({ health: read });
    await screen.findByText('Signed out.');
    read.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(screen.getByText('Signed out.')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Checks' }).getAttribute('aria-busy')).toBe('true');
    done(health({ checks: [{ name: 'GitHub Copilot sign-in', state: 'ok', text: 'Signed in.' }] }));
    expect(await screen.findByText('Signed in.')).toBeTruthy();
    expect(screen.queryByText('Signed out.')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('a failed run says why and can be tried again', async () => {
    const read = vi.fn<() => Promise<Health>>().mockRejectedValueOnce(new ApiError(0, 'Could not reach the server'));
    const { user } = show({ health: read });
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the server');
    read.mockResolvedValueOnce(health());
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Signed out.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('the report is shown whole before exactly that file is saved', async () => {
    const text = 'UAM report\n\nChecks\n  [OK] UAM: v1.2.3 is running.\n';
    const blob = new Blob([text], { type: 'text/plain' });
    const save = vi.spyOn(assist, 'saveBlob').mockImplementation(() => {});
    const { user } = show({
      health: async () => health(),
      healthReport: async () => ({ blob, name: 'uam-report-2026-12-23.txt' }),
    });
    await screen.findByText('Signed out.');
    await user.click(screen.getByRole('button', { name: 'Download a report' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Report' }));
    expect(dialog.getByRole('region', { name: 'Report text' }).textContent).toBe(text);
    expect(save).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Download' }));
    expect(save).toHaveBeenCalledExactlyOnceWith(blob, 'uam-report-2026-12-23.txt');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a report that cannot be made says why', async () => {
    const { user } = show({
      health: async () => health(),
      healthReport: async () => {
        throw new ApiError(500, 'internal error');
      },
    });
    await screen.findByText('Signed out.');
    await user.click(screen.getByRole('button', { name: 'Download a report' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not make the report: internal error');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('its page is in the rail under Server, runs no check while searching, and opens the page a check names', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await user.type(rail.getByRole('searchbox', { name: 'Find a setting' }), 'diagnose');
    expect(await screen.findByText('Open Health to run the checks.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Checks' })).toBeNull();
    await user.click(rail.getByRole('button', { name: 'Health', exact: true }));
    const backup = await row('Backup');
    await user.click(backup.getByRole('button', { name: 'Open Features' }));
    expect(await screen.findByRole('region', { name: 'Features' })).toBeTruthy();
  });
});

describe('the Settings icon', () => {
  const settings = () => screen.findByRole('button', { name: 'Settings' });
  const description = (el: HTMLElement) =>
    document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '';

  test('marks a signed-out Copilot as broken, unless custom models run without the sign-in', async () => {
    const { user } = renderApp('?copilot=out');
    const icon = await settings();
    // The fake server has a custom chat model.
    await user.click(icon);
    await screen.findByRole('button', { name: 'GitHub Copilot', description: 'Signed out' });
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(description(icon)).not.toContain('Signed out');
    await act(() => api.updateWebSettings({ custom_models: [] }));
    await waitFor(() => expect(description(icon)).toContain('GitHub Copilot: Signed out'));
    expect(icon.querySelector('[data-tone="error"]')).toBeTruthy();
  });

  test('has no mark while nothing is known to be wrong', async () => {
    renderApp();
    expect((await settings()).querySelector('[data-tone]')).toBeNull();
  });
});
