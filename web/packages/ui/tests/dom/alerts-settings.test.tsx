// Settings → Alerts: the notices UAM also sends to a web address. The saved address shows as its host only, a refused
// change says why and keeps what was typed, and Send a test says what happened.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, ApiError, type Alerts, type AlertsChange } from '../../src/api';
import { AlertsSettings } from '../../src/components/settings/alerts';
import { checked } from './render';

const off: Alerts = {
  on: false,
  host: '',
  format: 'json',
  notices: ['question', 'permission', 'failed', 'finished', 'ship', 'disk'],
};
const saved: Alerts = { ...off, host: 'ntfy.example.com' };

function show(client: Partial<typeof api>) {
  render(
    <ApiContext.Provider value={{ ...api, ...client }}>
      <AlertsSettings />
    </ApiContext.Provider>,
  );
  return userEvent.setup();
}

const toggle = () => screen.findByRole('switch', { name: 'Send alerts to a web address' });
const disabled = (el: HTMLElement) =>
  el.hasAttribute('data-disabled') || el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';

describe('Settings → Alerts', () => {
  test('an address is saved first and then shows as its host only; then the switch can turn alerts on', async () => {
    const changeAlerts = vi
      .fn<(body: AlertsChange) => Promise<Alerts>>()
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ ...saved, on: true })
      .mockResolvedValueOnce(off);
    const user = show({ alerts: async () => off, changeAlerts });
    expect(disabled(await toggle())).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Send a test' }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Save' }))).toBe(true);
    await user.type(
      screen.getByRole('textbox', { name: 'Address' }),
      'https://ntfy.example.com/my-secret-topic{Enter}',
    );
    expect(await screen.findByText('ntfy.example.com')).toBeTruthy();
    expect(changeAlerts).toHaveBeenLastCalledWith({ url: 'https://ntfy.example.com/my-secret-topic' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.body.innerHTML).not.toContain('my-secret-topic');

    await user.click(await toggle());
    expect(changeAlerts).toHaveBeenLastCalledWith({ on: true });
    await waitFor(async () => expect(checked(await toggle())).toBe('true'));

    // Change starts empty and can be left; Remove ends the alerts.
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Address' }).value).toBe('');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(changeAlerts).toHaveBeenLastCalledWith({ url: '' });
    expect(await screen.findByRole('textbox', { name: 'Address' })).toBeTruthy();
  });

  test('format and notices save at once', async () => {
    let now = saved;
    const changeAlerts = vi.fn(async (body: AlertsChange) => (now = { ...now, ...body }));
    const user = show({ alerts: async () => saved, changeAlerts });
    await user.click(await screen.findByRole('radio', { name: 'ntfy' }));
    expect(changeAlerts).toHaveBeenLastCalledWith({ format: 'ntfy' });
    const finished = screen.getByRole('checkbox', { name: 'A thread finished' });
    await user.click(finished);
    expect(changeAlerts).toHaveBeenLastCalledWith({ notices: ['question', 'permission', 'failed', 'ship', 'disk'] });
    await user.click(finished);
    expect(changeAlerts).toHaveBeenLastCalledWith({
      notices: ['question', 'permission', 'failed', 'ship', 'disk', 'finished'],
    });
  });

  test('a refused address says why and stays to be corrected; an address that cannot be used says so', async () => {
    const user = show({
      alerts: async () => ({ ...off, error: 'the saved alert address cannot be used' }),
      changeAlerts: async () => {
        throw new ApiError(400, 'the address must start with https://');
      },
    });
    expect(await screen.findByText('the saved alert address cannot be used')).toBeTruthy();
    const box = screen.getByRole<HTMLInputElement>('textbox', { name: 'Address' });
    await user.type(box, 'ftp://x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not save: the address must start with https://');
    expect(box.value).toBe('ftp://x');
  });

  test('an address that cannot be used can be removed, and alerts can be turned off with it', async () => {
    const lost: Alerts = { ...off, on: true, error: 'the saved alert address cannot be used' };
    const changeAlerts = vi
      .fn<(body: AlertsChange) => Promise<Alerts>>()
      .mockResolvedValueOnce({ ...lost, on: false })
      .mockResolvedValueOnce(off);
    const user = show({ alerts: async () => lost, changeAlerts });
    await user.click(await toggle());
    expect(changeAlerts).toHaveBeenLastCalledWith({ on: false });
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(changeAlerts).toHaveBeenLastCalledWith({ url: '' });
    await waitFor(() => expect(screen.queryByText('the saved alert address cannot be used')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  test('Send a test says what happened, in success and in failure', async () => {
    const testAlerts = vi
      .fn<() => Promise<{ ok: boolean; text: string }>>()
      .mockResolvedValueOnce({ ok: true, text: 'The address took the test alert.' })
      .mockResolvedValueOnce({ ok: false, text: 'The address answered with error 403.' })
      .mockRejectedValueOnce(new ApiError(500, 'internal error'));
    const user = show({ alerts: async () => saved, testAlerts });
    const send = await screen.findByRole('button', { name: 'Send a test' });
    for (const text of ['The address took the test alert.', 'The address answered with error 403.', 'internal error']) {
      await user.click(send);
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(text));
    }
  });

  test('settings that cannot be read say why and can be read again', async () => {
    const alerts = vi
      .fn<() => Promise<Alerts>>()
      .mockRejectedValueOnce(new ApiError(500, 'internal error'))
      .mockResolvedValueOnce(saved);
    const user = show({ alerts });
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read the alert settings');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('ntfy.example.com')).toBeTruthy();
  });
});
