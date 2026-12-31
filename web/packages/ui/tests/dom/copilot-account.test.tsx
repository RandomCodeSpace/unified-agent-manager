import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Meta, type ProviderAccount, type ProviderInfo } from '../../src/api';
import { CopilotAccount } from '../../src/components/CopilotAccount';
import { AppProvider } from '../../src/components/common';
import { DEFAULT_SETTINGS } from '../../src/state/connection';
import { install } from '../../src/mock/install';
import { fill, renderApp, sidebar, withUam } from './render';

async function account() {
  (await screen.findByRole('button', { name: 'GitHub Copilot', exact: true })).click();
  return within(await screen.findByRole('region', { name: 'GitHub Copilot' }));
}

/** Renders CopilotAccount directly against the in-browser mock (no full UamApp shell). */
async function renderAccount(query = '') {
  if (query) history.replaceState(null, '', `/${query}`);
  install();
  const meta = await api.meta();
  const provider = meta.providers.find((p) => p.name === 'copilot')!;
  const user = userEvent.setup();
  const view = render(
    <section aria-label="GitHub Copilot">
      <CopilotAccount provider={provider} />
    </section>,
  );
  const card = within(screen.getByRole('region', { name: 'GitHub Copilot' }));
  return { user, card, ...view };
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

const SIGNED_IN = 'Signed in as octocat. Every thread on this server uses this account from its next message.';

function fakeDevicePolling() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  onTestFinished(() => vi.useRealTimers());
}

describe('GitHub Copilot sign-in', () => {
  test('signed out: a banner says so; a refused token says why and the field is cleared; a good one signs in', async () => {
    const { user } = renderApp('?copilot=out&device=off#settings');
    const banner = await screen.findByText('GitHub Copilot is signed out. Sign in in Settings.');
    expect(banner).toBeTruthy();
    const card = await account();
    expect(await card.findByText('Signed out')).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
    const field = card.getByLabelText('Sign in with a token') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(card.getByRole('link', { name: 'Create one on GitHub' }).getAttribute('href')).toBe(
      'https://github.com/settings/personal-access-tokens/new',
    );
    expect(card.getByText(/every thread on this server/)).toBeTruthy();
    expect(card.getByText(/not supported here/)).toBeTruthy();

    await fill(user, field, 'not-a-token');
    await user.click(card.getByRole('button', { name: 'Sign in' }));
    expect((await card.findByRole('alert')).textContent).toMatch(
      /^Could not sign in: Failed to fetch Copilot user info: 401/,
    );
    expect(field.value).toBe('');

    await fill(user, field, 'github_pat_example');
    await user.click(card.getByRole('button', { name: 'Sign in' }));
    expect(await card.findByText(SIGNED_IN)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('GitHub Copilot is signed out. Sign in in Settings.')).toBeNull());
  });

  test('without a Copilot CLI: a banner names what is missing and leads to Settings, also before the first Project', async () => {
    const reason =
      'GitHub Copilot CLI (copilot) is not installed or not on PATH. On the server, run the install command';
    const real = api.meta.bind(api);
    vi.spyOn(api, 'meta').mockImplementation(async () => {
      const meta = await real();
      return { ...meta, providers: meta.providers.map((p) => ({ ...p, available: false, reason, models: [] })) };
    });
    const { user } = renderApp();
    const banner = (await screen.findByText(reason)).closest('[role="status"]')!;
    await user.click(within(banner).getByRole('button', { name: 'Open Settings' }));
    expect(await screen.findByRole('region', { name: 'GitHub Copilot' })).toBeTruthy();
    // One line, also in Settings.
    expect(screen.getAllByText(reason)).toHaveLength(1);
  });

  test('signed out, a new thread on an account model is refused with the sign-in reason, and one on a custom model starts', async () => {
    const { user } = renderApp('?copilot=out');
    expect(await screen.findByText('GitHub Copilot is signed out. Sign in in Settings.')).toBeTruthy();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    const box = await screen.findByRole('textbox', { name: 'Message' });
    await fill(user, box, 'Add a sitemap');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(
      await screen.findByText(/Could not start the thread: GitHub Copilot is signed out\. Sign in in Settings\./),
    ).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: /^Model: / }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /Qwen3 Coder/ }));
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(
      await within(await screen.findByRole('region', { name: 'Conversation' })).findByText('Add a sitemap'),
    ).toBeTruthy();
    // The banner still says the account is signed out.
    expect(screen.getByText('GitHub Copilot is signed out. Sign in in Settings.')).toBeTruthy();
  });

  test('Sign in with GitHub shows the code and the link, copies the code, and signs in once GitHub approves', async () => {
    fakeDevicePolling();
    const { user, card } = await renderAccount('?copilot=out');
    const start = await card.findByRole('button', { name: 'Sign in with GitHub' });
    expect(card.getByLabelText('Or sign in with a token')).toBeTruthy();
    expect(card.queryByText(/not supported here/)).toBeNull();

    const opened: unknown[][] = [];
    const open = window.open;
    window.open = (...args: unknown[]) => {
      opened.push(args);
      return null;
    };
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (t: string) => {
          written.push(t);
        },
      },
    });
    await user.click(start);
    const code = within(await card.findByRole('group', { name: 'Device code' }));
    expect(code.getByText('B4F2-9C1D')).toBeTruthy();
    // The click copies the code, then opens GitHub's device page.
    await waitFor(() => expect(opened).toEqual([['https://github.com/login/device', '_blank', 'noopener,noreferrer']]));
    expect(written).toEqual(['B4F2-9C1D']);
    window.open = open;
    expect(
      card.getByText(
        'The code is copied. Paste it on GitHub and approve Copilot CLI. If no GitHub tab opened, use Open GitHub. This page updates when you are done.',
      ),
    ).toBeTruthy();
    const copy = code.getByRole('button', { name: 'Copy code' });
    await waitFor(() => expect(document.activeElement).toBe(copy));
    const link = card.getByRole('link', { name: 'Open GitHub' });
    expect(link.getAttribute('href')).toBe('https://github.com/login/device');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(card.getByText('Waiting for approval on GitHub…').getAttribute('role')).toBe('status');
    expect(card.queryByLabelText('Or sign in with a token')).toBeNull();

    await user.click(copy);
    expect(await code.findByRole('button', { name: 'Copied' })).toBeTruthy();

    await vi.advanceTimersByTimeAsync(2000);
    expect(await card.findByText(SIGNED_IN)).toBeTruthy();
    expect(card.queryByRole('group', { name: 'Device code' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
  });

  test('a code the page could not copy is to be entered on GitHub, with Open GitHub named for a tab that did not open', async () => {
    fakeDevicePolling();
    const { user, card } = await renderAccount('?copilot=out');
    const open = window.open;
    window.open = () => null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => Promise.reject(new Error('denied')) },
    });
    await user.click(await card.findByRole('button', { name: 'Sign in with GitHub' }));
    expect(await card.findByText('B4F2-9C1D')).toBeTruthy();
    expect(
      await card.findByText(
        'Enter the code on GitHub and approve Copilot CLI. If no GitHub tab opened, use Open GitHub. This page updates when you are done.',
      ),
    ).toBeTruthy();
    window.open = open;
  });

  test('a failed device sign-in says why and starts again with Try again', async () => {
    fakeDevicePolling();
    const { user, card } = await renderAccount('?copilot=out&device=fail');
    await user.click(await card.findByRole('button', { name: 'Sign in with GitHub' }));
    expect(await card.findByText('B4F2-9C1D')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(2000);
    expect((await card.findByRole('alert')).textContent).toMatch(
      /^Could not sign in: the code expired before it was approved on GitHub/,
    );
    await user.click(card.getByRole('button', { name: 'Try again' }));
    expect(await card.findByText('B4F2-9C1D')).toBeTruthy();
    expect(card.queryByRole('alert')).toBeNull();
  });

  test('Cancel ends the device sign-in and returns to the start', async () => {
    const cancel = vi.spyOn(api, 'cancelDeviceSignIn');
    const { user, card } = await renderAccount('?copilot=out&device=hold');
    await user.click(await card.findByRole('button', { name: 'Sign in with GitHub' }));
    expect(await card.findByText('B4F2-9C1D')).toBeTruthy();
    await user.click(card.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledWith('copilot');
    expect(await card.findByRole('button', { name: 'Sign in with GitHub' })).toBeTruthy();
    expect(card.queryByText('B4F2-9C1D')).toBeNull();
    expect(card.getByLabelText('Or sign in with a token')).toBeTruthy();
  });

  test('a device sign-in already waiting shows its code on open and finishes', async () => {
    fakeDevicePolling();
    const { card } = await renderAccount('?copilot=out&device=waiting');
    expect(within(await card.findByRole('group', { name: 'Device code' })).getByText('B4F2-9C1D')).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await card.findByText(SIGNED_IN)).toBeTruthy();
  });

  test('with device sign-in on offer, the token form still signs in', async () => {
    const { user, card } = await renderAccount('?copilot=out');
    await fill(user, await card.findByLabelText('Or sign in with a token'), 'github_pat_example');
    await user.click(card.getByRole('button', { name: 'Sign in' }));
    expect(await card.findByText(SIGNED_IN)).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
  });

  test('a stored sign-in signs out only after confirming', async () => {
    const { user } = renderApp('#settings');
    const card = await account();
    expect(await card.findByText('Signed in as octocat')).toBeTruthy();
    expect(card.queryByLabelText('Sign in with a token')).toBeNull();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
    await user.click(card.getByRole('button', { name: 'Sign out' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/Every thread on this server stops working/)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Sign out' }));
    expect(await card.findByText('Signed out')).toBeTruthy();
    expect(await screen.findByText('GitHub Copilot is signed out. Sign in in Settings.')).toBeTruthy();
  });

  test('an environment token is named, and signing in and out is off', async () => {
    const { card } = await renderAccount('?copilot=env');
    expect(await card.findByText(/takes precedence over any sign-in made here/)).toBeTruthy();
    expect(card.getAllByText('GH_TOKEN').length).toBeGreaterThan(0);
    expect(card.queryByLabelText('Sign in with a token')).toBeNull();
    expect(card.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Use another token' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
  });

  test('a sign-in GitHub revoked says so, marks the page, and Sign in again replaces it', async () => {
    fakeDevicePolling();
    const { user, card } = await renderAccount('?copilot=revoked');
    expect(await card.findByText('GitHub rejects the sign-in for octocat')).toBeTruthy();
    expect(
      card.getByText(
        'The saved sign-in was revoked or expired, so threads cannot start or run. GitHub answered 401: unauthorized: token authentication failed.',
      ),
    ).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Use another token' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
    expect(card.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    const meta = await api.meta();
    const copilot = meta.providers.find((p) => p.name === 'copilot')!;
    expect([copilot.available, copilot.signed_out, copilot.sign_in_rejected]).toEqual([false, true, true]);

    window.open = () => null;
    await user.click(card.getByRole('button', { name: 'Sign in again' }));
    expect(await card.findByRole('group', { name: 'Device code' })).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Sign in again' })).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await card.findByText(SIGNED_IN)).toBeTruthy();
    expect(card.queryByText(/GitHub rejects the sign-in/)).toBeNull();
  });

  test('Settings marks GitHub Copilot while GitHub rejects its sign-in', async () => {
    renderApp('?copilot=revoked#settings');
    expect(
      await screen.findByRole('button', { name: 'GitHub Copilot', description: 'GitHub rejects the sign-in' }),
    ).toBeTruthy();
  });

  test('a gh sign-in says so in the headline; how to sign it out is its help', async () => {
    const { card } = await renderAccount('?copilot=gh');
    expect(await card.findByText('Signed in as octocat · via gh')).toBeTruthy();
    expect(card.queryByText(/^Through the GitHub CLI/)).toBeNull();
    expect(card.getByRole('button', { name: 'About gh sign-in' })).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  test('Open Settings in the signed-out banner lands on the Copilot account', async () => {
    const { user } = renderApp('?copilot=out&device=off');
    const banner = (await screen.findByText('GitHub Copilot is signed out. Sign in in Settings.')).closest(
      '[role="status"]',
    )!;
    await user.click(within(banner).getByRole('button', { name: 'Open Settings' }));
    const card = within(await screen.findByRole('region', { name: 'GitHub Copilot' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('account-copilot-title'));
    expect(await card.findByText('Signed out')).toBeTruthy();
  });

  test('an open card reads the sign-in again after a service restart, not on a reconnect to the same service', async () => {
    const { meta, provider, read, shell } = await renderShell();
    read.mockResolvedValue({ signed_in: false, message: 'Not authenticated' });
    const before = { ...meta, started: '2026-12-15T10:00:00Z' };
    const view = render(shell(before, provider));
    const card = within(screen.getByRole('region', { name: 'GitHub Copilot' }));
    expect(await card.findByText('Signed out')).toBeTruthy();
    // The service now starts with a token in GH_TOKEN.
    read.mockResolvedValue({ ...ENV_ACCOUNT });
    view.rerender(shell({ ...before }, { ...provider }));
    expect(read).toHaveBeenCalledTimes(1);
    view.rerender(shell({ ...before, started: '2026-12-15T10:05:00Z' }, { ...provider }));
    expect(await card.findByText(/takes precedence over any sign-in made here/)).toBeTruthy();
    expect(card.queryByLabelText('Sign in with a token')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('an open card reads the sign-in again once the CLI is no longer too old', async () => {
    const { meta, provider, read, shell } = await renderShell();
    read.mockRejectedValue(new Error('the installed Copilot CLI 1.0.120 is too old'));
    const view = render(shell(meta, { ...provider, available: false, cli_too_old: true }));
    const card = within(screen.getByRole('region', { name: 'GitHub Copilot' }));
    expect(
      await card.findByText(/Could not read the Copilot sign-in: the installed Copilot CLI 1.0.120 is too old/),
    ).toBeTruthy();
    read.mockResolvedValue({ ...ENV_ACCOUNT });
    view.rerender(shell(meta, { ...provider }));
    expect(await card.findByText(/takes precedence over any sign-in made here/)).toBeTruthy();
    expect(card.queryByText(/Could not read the Copilot sign-in/)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  test.each([
    [{ ...ENV_ACCOUNT }, 'The token in GH_TOKEN'],
    [{ ...ENV_ACCOUNT, env_var: undefined }, 'The token in the service environment'],
    [{ ...ENV_ACCOUNT, source: 'gh-cli', env_var: undefined }, 'The GitHub CLI (gh) sign-in'],
    [{ ...ENV_ACCOUNT, source: 'other', env_var: undefined }, 'The sign-in'],
  ] as [ProviderAccount, string][])('a revoked sign-in says where it came from: %#', async (acct, says) => {
    const { meta, provider, read, shell } = await renderShell();
    read.mockResolvedValue({ ...acct, rejected: 'GitHub answered 401' });
    render(shell(meta, { ...provider }));
    const card = within(screen.getByRole('region', { name: 'GitHub Copilot' }));
    expect(
      await card.findByText(`${says} was revoked or expired, so threads cannot start or run. GitHub answered 401.`),
    ).toBeTruthy();
  });
});

const ENV_ACCOUNT: ProviderAccount = {
  signed_in: true,
  login: 'octocat',
  host: 'https://github.com',
  source: 'env',
  env_var: 'GH_TOKEN',
  message: 'octocat (via GH_TOKEN)',
};

/** The card inside an app context whose catalogs a test replaces, with its account reads spied on. */
async function renderShell() {
  install();
  const meta = await api.meta();
  const provider = meta.providers.find((p) => p.name === 'copilot')!;
  const read = vi.spyOn(api, 'account');
  const shell = (m: Meta, p: ProviderInfo) => (
    <AppProvider
      value={{
        meta: m,
        metaError: null,
        loaded: true,
        dispatch: () => {},
        narrow: false,
        settings: DEFAULT_SETTINGS,
        refreshMeta: () => {},
      }}
    >
      <section aria-label="GitHub Copilot">
        <CopilotAccount provider={p} />
      </section>
    </AppProvider>
  );
  return { meta, provider, read, shell };
}

describe('one linked Copilot account', () => {
  const MISMATCH =
    'GitHub Copilot is signed in as octocat, but this server is linked to monalisa. Sign in as monalisa, or change the account.';

  const NOT_LINKED = 'This server is linked to Copilot account monalisa. Sign in with that account.';

  test('the linked account, the one signed in, is not said again; Change account asks first, then clears the link and signs out', async () => {
    const unlink = vi.spyOn(api, 'unlink');
    const { user } = renderApp('#settings');
    const card = await account();
    await user.click(await card.findByRole('button', { name: 'Change account' }));
    // The two actions beside each other say how they differ before one is pressed.
    expect(
      card.getByText('Sign out keeps this server for octocat. Change account lets another account sign in.'),
    ).toBeTruthy();
    expect(card.queryByText(/^Account of this server:/)).toBeNull();
    expect(card.queryByText(MISMATCH)).toBeNull();
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Change the account from octocat?')).toBeTruthy();
    expect(
      dialog.getByText(
        'Copilot signs out on this server. Every thread on this server uses the next account that signs in.',
      ),
    ).toBeTruthy();
    expect(unlink).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Change account' }));
    expect(unlink).toHaveBeenCalledWith('copilot');
    expect(
      await card.findByText('Signed out octocat. Sign in with the account that this server uses from now on.'),
    ).toBeTruthy();
    expect(card.queryByText(/^Account of this server:/)).toBeNull();
    expect(card.getByText('Signed out')).toBeTruthy();
    expect(await screen.findByText('GitHub Copilot is signed out. Sign in in Settings.')).toBeTruthy();
  });

  test('Change account with a gh sign-in says Copilot stays signed in and its account is linked', async () => {
    const { user, card } = await renderAccount('?copilot=gh');
    await user.click(await card.findByRole('button', { name: 'Change account' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(
      dialog.getByText(
        withUam(
          'Copilot stays signed in as octocat in a way UAM cannot sign out, so every thread on this server uses that account right away.',
        ),
      ),
    ).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Change account' }));
    expect(
      await card.findByText(
        withUam(
          'Copilot is still signed in as octocat in a way UAM cannot sign out, so this server uses that account now.',
        ),
      ),
    ).toBeTruthy();
  });

  test('Change account while signed out says there is nothing to sign out', async () => {
    const { user, card } = await renderAccount('?copilot=out&linked=monalisa');
    await user.click(await card.findByRole('button', { name: 'Change account' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(
      dialog.getByText(
        'Copilot is already signed out. Every thread on this server uses the next account that signs in.',
      ),
    ).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Change account' }));
    expect(
      await card.findByText(
        'This server no longer uses monalisa. Sign in with the account that this server uses from now on.',
      ),
    ).toBeTruthy();
  });

  test('signed in as another account than the linked one: a warning, with Change account and Sign out', async () => {
    const { card } = await renderAccount('?mismatch=1');
    expect(await card.findByText(MISMATCH)).toBeTruthy();
    expect(card.getByText('Account of this server: monalisa')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Change account' })).toBeTruthy();
    expect(card.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  test('signed out but linked: the start says which account; another one is refused with the server reason', async () => {
    fakeDevicePolling();
    const { user, card } = await renderAccount('?copilot=out&linked=monalisa');
    expect(await card.findByText('Use the GitHub account monalisa; this server is linked to it.')).toBeTruthy();
    await user.click(card.getByRole('button', { name: 'Sign in with GitHub' }));
    await card.findByText('B4F2-9C1D');
    await vi.advanceTimersByTimeAsync(2000);
    expect((await card.findByRole('alert')).textContent).toBe(`Could not sign in: ${NOT_LINKED}Try again`);
  });

  test('a token for another account than the linked one shows the 409 message', async () => {
    const { user, card } = await renderAccount('?copilot=out&device=off&linked=monalisa');
    await fill(user, await card.findByLabelText('Sign in with a token'), 'github_pat_example');
    await user.click(card.getByRole('button', { name: 'Sign in' }));
    expect((await card.findByRole('alert')).textContent).toBe(`Could not sign in: ${NOT_LINKED}`);
    expect(card.getByText('Signed out')).toBeTruthy();
  });
});

describe('the app while Copilot is signed in to another account', () => {
  const blocked = () => screen.findByRole('heading', { name: 'Copilot is signed in to another account' });

  test('the block shows on open, and Tasks and New task open nothing', async () => {
    const { user } = renderApp('?mismatch=1');
    const aside = await sidebar();
    expect(await blocked()).toBeTruthy();
    expect(
      screen.getByText(/^GitHub Copilot is signed in as octocat, but this server is linked to monalisa\./),
    ).toBeTruthy();
    await user.click(aside.getByRole('button', { name: /Fix re-attach redraw regression/ }));
    expect(await blocked()).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Conversation' })).toBeNull();
    await user.click(aside.getByRole('button', { name: 'New thread' }));
    await user.keyboard('{Alt>}n{/Alt}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(await blocked()).toBeTruthy();
  });

  test('Open Settings lands on the Copilot account; after Change account the block lifts', async () => {
    const { user } = renderApp('?mismatch=1');
    await blocked();
    await user.click(screen.getByRole('button', { name: 'Open Settings' }));
    const card = within(await screen.findByRole('region', { name: 'GitHub Copilot' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('account-copilot-title'));
    expect(await card.findByText('Account of this server: monalisa')).toBeTruthy();
    await user.click(card.getByRole('button', { name: 'Change account' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Change account' }));
    expect(await card.findByText(/^Signed out monalisa\./)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Copilot is signed in to another account' })).toBeNull(),
    );
    expect(await screen.findByText('GitHub Copilot is signed out. Sign in in Settings.')).toBeTruthy();
  });
});
