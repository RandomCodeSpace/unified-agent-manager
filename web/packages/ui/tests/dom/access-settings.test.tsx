// Settings → Access: signing out the other browsers and making a new access token, both asked first in their row.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { isRed } from './look';
import { openSettings, setting } from './settings-page';

const TOKEN = 'a1'.repeat(32);

/** Settings on Access, for a service that asks for a sign-in. */
async function show(client: Partial<Pick<typeof api, 'signOutOthers' | 'newAccessToken' | 'logout'>>) {
  for (const [name, answer] of Object.entries(client))
    vi.spyOn(api, name as 'signOutOthers').mockImplementation(answer as never);
  onTestFinished(() => void vi.restoreAllMocks());
  return openSettings('Access');
}
const others = () => within(setting('logout-others'));
const token = () => within(setting('access-token'));

/** Gives this browser a push subscription at `endpoint`. */
function subscribed(endpoint: string) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
      startMessages() {},
      getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint }) } }),
    },
  });
}

beforeEach(() => {
  vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('Settings → Access', () => {
  test('signs out all other browsers after a question in the row, and keeps this one’s notifications', async () => {
    subscribed('https://push.example/this');
    const signOutOthers = vi.fn(async () => {});
    const logout = vi.fn(async () => {});
    const { user, page } = await show({ signOutOthers, logout });
    const ask = page.getByRole('button', { name: 'Sign out all others…' });
    // Red is for the question only.
    for (const button of [ask, page.getByRole('button', { name: 'Make a new token…' })])
      expect(isRed(button)).toBe(false);
    await user.click(ask);
    expect(others().getByText('All other browsers are signed out.')).toBeTruthy();
    expect(isRed(others().getByRole('button', { name: 'Sign out others' }))).toBe(true);
    // Cancel changes nothing.
    await user.click(others().getByRole('button', { name: /^Cancel/ }));
    expect(others().queryByRole('button', { name: 'Sign out others' })).toBeNull();
    await user.click(page.getByRole('button', { name: 'Sign out all others…' }));
    expect(signOutOthers).not.toHaveBeenCalled();
    await user.click(others().getByRole('button', { name: 'Sign out others' }));
    expect(await others().findByText('All other browsers are signed out')).toBeTruthy();
    expect(signOutOthers).toHaveBeenCalledExactlyOnceWith('https://push.example/this');
    expect(logout).not.toHaveBeenCalled();
    await user.click(page.getByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(logout).toHaveBeenCalledOnce());
  });

  test('shows a new access token once, with a copy button', async () => {
    const newAccessToken = vi.fn(async () => ({ token: TOKEN }));
    const { user, page } = await show({ newAccessToken });
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t: string) => void written.push(t) },
    });
    await user.click(page.getByRole('button', { name: 'Make a new token…' }));
    await user.click(token().getByRole('button', { name: 'Make a new token' }));
    expect(await page.findByText(TOKEN)).toBeTruthy();
    // Without a push subscription there is none to keep.
    expect(newAccessToken).toHaveBeenCalledExactlyOnceWith('');
    await user.click(page.getByRole('button', { name: 'Copy the new access token' }));
    await waitFor(() => expect(written).toEqual([TOKEN]));
    await user.click(page.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(TOKEN)).toBeNull();
  });

  test('reports unsaved notifications and still shows a new token', async () => {
    const warning = 'Other browsers are signed out, but their notifications may continue.';
    const { user, page } = await show({
      signOutOthers: async () => {
        throw new ApiError(500, warning, { code: 'notifications_not_saved' });
      },
      newAccessToken: async () => ({ token: TOKEN, warning }),
    });
    await user.click(page.getByRole('button', { name: 'Sign out all others…' }));
    await user.click(others().getByRole('button', { name: 'Sign out others' }));
    expect(await others().findByText(warning)).toBeTruthy();
    expect(others().queryByText('All other browsers are signed out')).toBeNull();
    await user.click(page.getByRole('button', { name: 'Make a new token…' }));
    await user.click(token().getByRole('button', { name: 'Make a new token' }));
    const card = (await page.findByText(TOKEN)).closest<HTMLElement>('[role="status"]')!;
    expect(within(card).getByRole('alert').textContent).toBe(warning);
  });

  test('a failure says why at its row and claims nothing', async () => {
    const fail = async () => {
      throw new ApiError(500, 'the new key could not be saved, so nothing changed');
    };
    const { user, page } = await show({ signOutOthers: fail, newAccessToken: fail });
    await user.click(page.getByRole('button', { name: 'Sign out all others…' }));
    await user.click(others().getByRole('button', { name: 'Sign out others' }));
    expect(await others().findByText(/^Could not sign out the other browsers.*so nothing changed/)).toBeTruthy();
    expect(others().queryByText('All other browsers are signed out')).toBeNull();
    await user.click(page.getByRole('button', { name: 'Make a new token…' }));
    await user.click(token().getByRole('button', { name: 'Make a new token' }));
    expect(await token().findByText(/^Could not make a new access token/)).toBeTruthy();
    expect(page.queryByRole('button', { name: 'Done' })).toBeNull();
  });
});
