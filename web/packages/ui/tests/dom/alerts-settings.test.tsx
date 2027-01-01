// Settings → Alerts: the notices UAM also sends to a web address. The saved address shows as its host only, a refused
// change says why and keeps what was typed, and Send a test says what happened.
import { waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type Alerts, type AlertsChange } from '../../src/api';
import { checked, off as disabled } from './render';
import { openSettings, setting } from './settings-page';

const off: Alerts = {
  on: false,
  host: '',
  format: 'json',
  notices: ['question', 'permission', 'failed', 'finished', 'ship', 'disk'],
};
const saved: Alerts = { ...off, host: 'ntfy.example.com' };

async function show(client: Partial<Pick<typeof api, 'alerts' | 'changeAlerts' | 'testAlerts'>>) {
  for (const [name, answer] of Object.entries(client))
    vi.spyOn(api, name as 'alerts').mockImplementation(answer as never);
  onTestFinished(() => void vi.restoreAllMocks());
  const view = await openSettings('Alerts');
  return { ...view, toggle: () => view.page.findByRole('switch', { name: 'Send alerts' }) };
}

describe('Settings → Alerts', () => {
  test('an address is saved first and then shows as its host only; then the switch can turn alerts on', async () => {
    const changeAlerts = vi
      .fn<(body: AlertsChange) => Promise<Alerts>>()
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ ...saved, on: true })
      .mockResolvedValueOnce(off);
    const { user, page, toggle } = await show({ alerts: async () => off, changeAlerts });
    expect(disabled(await toggle())).toBe(true);
    expect(disabled(page.getByRole('button', { name: 'Send a test' }))).toBe(true);
    expect(disabled(page.getByRole('button', { name: 'Save' }))).toBe(true);
    // What goes to the address is said only while one is typed.
    const leaves = 'An alert has the title of the thread.';
    expect(page.queryByText(leaves)).toBeNull();
    await user.type(page.getByRole('textbox', { name: 'Address' }), 'https://ntfy.example.com/my-secret-topic');
    expect(page.getByText(leaves)).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(await page.findByText('ntfy.example.com')).toBeTruthy();
    expect(page.queryByText(leaves)).toBeNull();
    expect(changeAlerts).toHaveBeenLastCalledWith({ url: 'https://ntfy.example.com/my-secret-topic' });
    expect(page.queryByRole('textbox')).toBeNull();
    expect(document.body.innerHTML).not.toContain('my-secret-topic');

    await user.click(await toggle());
    expect(changeAlerts).toHaveBeenLastCalledWith({ on: true });
    await waitFor(async () => expect(checked(await toggle())).toBe('true'));

    // Change starts empty and can be left; Remove asks first, as the address cannot come back.
    await user.click(page.getByRole('button', { name: 'Change' }));
    expect(page.getByRole<HTMLInputElement>('textbox', { name: 'Address' }).value).toBe('');
    expect(page.getByText(leaves)).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Cancel' }));
    expect(page.queryByText(leaves)).toBeNull();
    await user.click(page.getByRole('button', { name: 'Remove…' }));
    expect(changeAlerts).toHaveBeenCalledTimes(2);
    expect(page.getByText('The address will be lost, and alerts stop.')).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Remove the address' }));
    expect(changeAlerts).toHaveBeenLastCalledWith({ url: '' });
    expect(await page.findByRole('textbox', { name: 'Address' })).toBeTruthy();
  });

  test('format and notices save at once', async () => {
    let now = saved;
    const changeAlerts = vi.fn(async (body: AlertsChange) => (now = { ...now, ...body } as Alerts));
    const { user, page } = await show({ alerts: async () => saved, changeAlerts });
    await user.click(await page.findByRole('radio', { name: 'ntfy' }));
    expect(changeAlerts).toHaveBeenLastCalledWith({ format: 'ntfy' });
    const finished = page.getByRole('checkbox', { name: 'A thread finished' });
    await user.click(finished);
    expect(changeAlerts).toHaveBeenLastCalledWith({ notices: ['question', 'permission', 'failed', 'ship', 'disk'] });
    await waitFor(() => expect(checked(finished)).toBe('false'));
    await user.click(finished);
    const { notices } = changeAlerts.mock.lastCall![0];
    expect(notices?.toSorted()).toEqual(saved.notices.toSorted());
  });

  test('a second tick before the answer of the first one goes on from it, and a refusal takes back both', async () => {
    let now = saved;
    const answers: (() => void)[] = [];
    const changeAlerts = vi.fn(
      (body: AlertsChange) =>
        new Promise<Alerts>((resolve, reject) =>
          answers.push(() =>
            answers.length > 2 ? reject(new Error('the disk is full')) : resolve((now = { ...now, ...body } as Alerts)),
          ),
        ),
    );
    const { user, page } = await show({ alerts: async () => saved, changeAlerts });
    const box = (name: string) => page.getByRole('checkbox', { name });
    await waitFor(() => box('A thread finished'));
    const before = saved.notices.length;
    await user.click(box('A thread finished'));
    await user.click(box('A thread failed'));
    expect([box('A thread finished'), box('A thread failed')].map(checked)).toEqual(['false', 'false']);
    // The focus stays where the person is.
    expect(document.activeElement).toBe(box('A thread failed'));
    // One after the other, so that the last one is the one that stays.
    expect(changeAlerts).toHaveBeenCalledTimes(1);
    answers[0]!();
    await waitFor(() => expect(changeAlerts).toHaveBeenCalledTimes(2));
    answers[1]!();
    await waitFor(() => expect(now.notices).toHaveLength(before - 2));
    expect([box('A thread finished'), box('A thread failed')].map(checked)).toEqual(['false', 'false']);
    await user.click(box('A thread failed'));
    await waitFor(() => expect(answers).toHaveLength(3));
    answers[2]!();
    expect(await page.findByText(/the disk is full/)).toBeTruthy();
    expect(checked(box('A thread failed'))).toBe('false');
  });

  test('a refused address says why at its row and stays to be corrected; one that cannot be used says so', async () => {
    const { user, page } = await show({
      alerts: async () => ({ ...off, error: 'the saved alert address cannot be used' }),
      changeAlerts: async () => {
        throw new ApiError(400, 'the address must start with https://');
      },
    });
    expect(await page.findByText('the saved alert address cannot be used')).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Change' }));
    const box = page.getByRole<HTMLInputElement>('textbox', { name: 'Address' });
    await user.type(box, 'ftp://x');
    await user.click(page.getByRole('button', { name: 'Save' }));
    const row = within(setting('alerts-address'));
    expect(await row.findByText('Not saved. the address must start with https://')).toBeTruthy();
    expect(box.value).toBe('ftp://x');
  });

  test('an address that cannot be used can be removed, and alerts can be turned off with it', async () => {
    const lost: Alerts = { ...off, on: true, error: 'the saved alert address cannot be used' };
    const changeAlerts = vi
      .fn<(body: AlertsChange) => Promise<Alerts>>()
      .mockResolvedValueOnce({ ...lost, on: false })
      .mockResolvedValueOnce(off);
    const { user, page, toggle } = await show({ alerts: async () => lost, changeAlerts });
    await user.click(await toggle());
    expect(changeAlerts).toHaveBeenLastCalledWith({ on: false });
    await user.click(page.getByRole('button', { name: 'Remove…' }));
    await user.click(page.getByRole('button', { name: 'Remove the address' }));
    expect(changeAlerts).toHaveBeenLastCalledWith({ url: '' });
    await waitFor(() => expect(page.queryByText('the saved alert address cannot be used')).toBeNull());
    expect(page.queryByRole('button', { name: 'Remove…' })).toBeNull();
  });

  test('Send a test says what happened, in success and in failure', async () => {
    const testAlerts = vi
      .fn<() => Promise<{ ok: boolean; text: string }>>()
      .mockResolvedValueOnce({ ok: true, text: 'The address took the test alert.' })
      .mockResolvedValueOnce({ ok: false, text: 'The address answered with error 403.' })
      .mockRejectedValueOnce(new ApiError(500, 'internal error'));
    const { user, page } = await show({ alerts: async () => saved, testAlerts });
    const send = await page.findByRole('button', { name: 'Send a test' });
    for (const text of ['The address took the test alert.', 'The address answered with error 403.', 'internal error']) {
      await user.click(send);
      expect(await page.findByText(text)).toBeTruthy();
      expect(page.getByText(text).closest('[role="status"]')).not.toBeNull();
    }
  });

  test('settings that cannot be read say why and can be read again', async () => {
    const alerts = vi
      .fn<() => Promise<Alerts>>()
      .mockRejectedValueOnce(new ApiError(500, 'internal error'))
      .mockResolvedValueOnce(saved);
    const { user, page } = await show({ alerts });
    expect((await page.findByRole('alert')).textContent).toContain('The alert settings could not be read');
    await user.click(page.getByRole('button', { name: 'Try again' }));
    expect(await page.findByText('ntfy.example.com')).toBeTruthy();
  });
});
