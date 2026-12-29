// Settings → UAM and access, Access: signing out the other browsers and making a new access token, both confirmed first.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, ApiError } from '../../src/api';
import { AccessSettings } from '../../src/components/AccessSettings';
import { FieldHelpProvider } from '../../src/components/TaskDefaults';
import { isRed } from './look';

const TOKEN = 'a1'.repeat(32);

function show(client: Partial<typeof api>) {
  const onLogout = vi.fn();
  render(
    <ApiContext.Provider value={{ ...api, ...client }}>
      <FieldHelpProvider>
        <AccessSettings onLogout={onLogout} />
      </FieldHelpProvider>
    </ApiContext.Provider>,
  );
  return { user: userEvent.setup(), onLogout };
}

/** Gives this browser a push subscription at `endpoint`. */
function subscribed(endpoint: string) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint }) } }) },
  });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('Settings → UAM and access → Access', () => {
  test('signs out all other browsers after a confirmation, and keeps this one’s notifications', async () => {
    subscribed('https://push.example/this');
    const signOutOthers = vi.fn(async () => {});
    const { user, onLogout } = show({ signOutOthers });
    // Red is for the confirm step only.
    for (const name of ['Sign out all other browsers', 'Make a new access token'])
      expect(isRed(screen.getByRole('button', { name }))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Sign out all other browsers' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Sign out all other browsers?' });
    expect(isRed(within(ask).getByRole('button', { name: 'Sign out others' }))).toBe(true);
    expect(signOutOthers).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole('button', { name: 'Sign out others' }));
    expect(await screen.findByText('All other browsers are signed out.')).toBeTruthy();
    expect(signOutOthers).toHaveBeenCalledExactlyOnceWith('https://push.example/this');
    expect(onLogout).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Log out' }));
    expect(onLogout).toHaveBeenCalledOnce();
  });

  test('shows a new access token once, with a copy button', async () => {
    const newAccessToken = vi.fn(async () => ({ token: TOKEN }));
    const { user } = show({ newAccessToken });
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t: string) => void written.push(t) },
    });
    await user.click(screen.getByRole('button', { name: 'Make a new access token' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Make a new access token?' });
    await user.click(within(ask).getByRole('button', { name: 'Make a new token' }));
    expect(await screen.findByText(TOKEN)).toBeTruthy();
    // Without a push subscription there is none to keep.
    expect(newAccessToken).toHaveBeenCalledExactlyOnceWith('');
    await user.click(screen.getByRole('button', { name: 'Copy the new access token' }));
    await waitFor(() => expect(written).toEqual([TOKEN]));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(TOKEN)).toBeNull();
  });

  test('reports unsaved notifications and still shows a new token', async () => {
    const warning = 'Other browsers are signed out, but their notifications may continue.';
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ code: 'notifications_not_saved', error: warning }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ token: TOKEN, warning }));
    try {
      const { user } = show({});
      await user.click(screen.getByRole('button', { name: 'Sign out all other browsers' }));
      await user.click(await screen.findByRole('button', { name: 'Sign out others' }));
      expect((await screen.findByRole('alert')).textContent).toBe(warning);
      expect(screen.queryByText('All other browsers are signed out.')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Make a new access token' }));
      await user.click(await screen.findByRole('button', { name: 'Make a new token' }));
      expect(await screen.findByText(TOKEN)).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toBe(warning);
    } finally {
      send.mockRestore();
    }
  });

  test('a failure says why and claims nothing', async () => {
    const fail = async () => {
      throw new ApiError(500, 'the new key could not be saved, so nothing changed');
    };
    const { user } = show({ signOutOthers: fail, newAccessToken: fail });
    await user.click(screen.getByRole('button', { name: 'Sign out all other browsers' }));
    await user.click(await screen.findByRole('button', { name: 'Sign out others' }));
    expect((await screen.findByRole('alert')).textContent).toContain('so nothing changed');
    expect(screen.queryByText('All other browsers are signed out.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Make a new access token' }));
    await user.click(await screen.findByRole('button', { name: 'Make a new token' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/^Could not make a new access token/));
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });
});
