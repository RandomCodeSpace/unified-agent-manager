import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type GitLabHostSetting, type GitLabStatus } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { AppProvider } from '../../src/components/common';
import { AccountsPage } from '../../src/components/settings/accounts';
import { SettingsRows } from '../../src/components/settings/save';
import { about } from './about';
import { offered, pickOption, renderApp } from './render';
import { appValue, openSettings, pageRow, savedSettings, setting, toPage } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const status: GitLabStatus = {
  installed: true,
  checked_at: '2026-10-11T15:00:00Z',
  hostname: 'gitlab.example.test',
  authenticated: true,
  auth_source: 'pat',
  username: 'alex',
  name: 'Alex Morgan',
  token: { scopes: ['api', 'read_repository'], expires_at: '2027-01-31' },
};
const ACCOUNT = 'Alex Morgan @alex';

/** The GitLab group of the page Accounts. */
const group = () => within(setting('gitlab'));

/** The page Accounts with these saved hosts, and the changes of the settings that it sends. */
async function accounts(hosts: GitLabHostSetting[] = []) {
  savedSettings({ gitlab_hosts: hosts });
  const save = vi.spyOn(api, 'updateWebSettings');
  const app = await openSettings('Accounts');
  await waitFor(() => setting('gitlab'));
  return { ...app, save };
}

test('GitLab is found in Settings and is checked only when its page opens', async () => {
  const check = vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user } = renderApp('#settings');
  await pageRow('Accounts');
  expect(check).not.toHaveBeenCalled();
  await toPage(user, 'Accounts');
  expect(await screen.findByText(ACCOUNT)).toBeTruthy();
  expect(group().getByText('gitlab.example.test')).toBeTruthy();
  expect(group().getByText('api read_repository')).toBeTruthy();
  expect(group().getByText('2027-01-31')).toBeTruthy();
  expect(group().getByText('personal access token')).toBeTruthy();
  const checks = check.mock.calls.length;
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(checks + 1));
});

test('unavailable scopes and an unreported role are not presented as permissions', async () => {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue({
    ...status,
    token: undefined,
    project: { path: 'group/platform', readable: true },
  });
  await accounts();
  await screen.findByText(ACCOUNT);
  expect(group().getAllByText('Not available')).toHaveLength(2);
  expect(group().getByText('Readable, role not reported')).toBeTruthy();
  expect(group().getByText(/GitLab did not return token details/)).toBeTruthy();
  expect(group().queryByText('Maintainer')).toBeNull();
});

test('changing the UAM instance hides the previous account until that instance answers', async () => {
  let resolve!: (value: GitLabStatus) => void;
  const first = { ...api, gitlabStatus: vi.fn().mockResolvedValue(status) };
  const second = { ...api, gitlabStatus: vi.fn(() => new Promise<GitLabStatus>((done) => (resolve = done))) };
  const kept = new Map<string, unknown>();
  const page = (client: typeof api) => (
    <ApiContext.Provider value={client}>
      <AppProvider value={appValue({ metaError: 'no catalog' })}>
        <SettingsRows page="accounts" kept={kept}>
          <AccountsPage />
        </SettingsRows>
      </AppProvider>
    </ApiContext.Provider>
  );
  const { rerender } = render(page(first));
  await screen.findByText(ACCOUNT);
  rerender(page(second));
  expect(screen.queryByText(ACCOUNT)).toBeNull();
  await waitFor(() => expect(second.gitlabStatus).toHaveBeenCalled());
  resolve({ ...status, username: 'sam', name: 'Sam', hostname: 'other.example.test' });
  expect(await screen.findByText('Sam @sam')).toBeTruthy();
  expect(screen.queryByText('gitlab.example.test')).toBeNull();
});

test.each([false, true])(
  'not signed in (glab on the server: %s) shows the way back, never a missing glab',
  async (installed) => {
    const message = 'Add a personal access token for gitlab.example.test.';
    vi.spyOn(api, 'gitlabStatus').mockResolvedValue({
      installed,
      authenticated: false,
      auth_source: 'none',
      checked_at: status.checked_at,
      message,
    });
    await accounts();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/glab not installed/i)).toBeNull();
    expect(group().queryByText('Signed in with')).toBeNull();
    expect(group().queryByText('Token scopes')).toBeNull();
  },
);

test('a failed check can be repeated and keeps no earlier success', async () => {
  const check = vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user } = await accounts();
  await screen.findByText(ACCOUNT);
  check.mockRejectedValueOnce(new Error('Server is unavailable'));
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect((await group().findByRole('alert')).textContent).toContain('Server is unavailable');
  expect(screen.queryByText(ACCOUNT)).toBeNull();
  await user.click(group().getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(ACCOUNT)).toBeTruthy();
});

test('opened again, the page shows the last check at once while it checks; a failed check leaves nothing to show', async () => {
  let answer!: (value: GitLabStatus) => void;
  let fail!: (error: Error) => void;
  const check = vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user } = await accounts();
  await screen.findByText(ACCOUNT);
  await toPage(user, 'Access');
  check.mockImplementationOnce(() => new Promise((done) => (answer = done)));
  await toPage(user, 'Accounts');
  expect(screen.getByText(ACCOUNT)).toBeTruthy();
  expect(screen.getByText(/^Checking again\./)).toBeTruthy();
  expect(screen.queryByText('Checking GitLab access…')).toBeNull();
  answer({ ...status, username: 'sam' });
  expect(await screen.findByText('Alex Morgan @sam')).toBeTruthy();
  await toPage(user, 'Access');
  // A failed check drops the last result: the next open shows none.
  check.mockImplementationOnce(() => new Promise((_done, reject) => (fail = reject)));
  await toPage(user, 'Accounts');
  expect(screen.getByText('Alex Morgan @sam')).toBeTruthy();
  fail(new Error('Server is unavailable'));
  expect((await group().findByRole('alert')).textContent).toContain('Server is unavailable');
  await toPage(user, 'Access');
  check.mockImplementationOnce(() => new Promise(() => {}));
  await toPage(user, 'Accounts');
  expect(screen.queryByText('Alex Morgan @sam')).toBeNull();
  expect(screen.getByText('Checking GitLab access…')).toBeTruthy();
});

/* ---------- per-host authentication ---------- */

const saved: GitLabHostSetting = { host: 'gitlab.example.test', auth_source: 'pat', token_present: true };
const row = (name = saved.host) => within(screen.getByRole('list', { name }));
const lastHosts = (save: { mock: { calls: Parameters<typeof api.updateWebSettings>[] } }) =>
  save.mock.calls.at(-1)?.[0].gitlab_hosts;

test('a new host takes a sign-in source and a masked token; Save host sends the token once, and it is not shown again', async () => {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue({ ...status, hostname: undefined });
  const { user, save } = await accounts();
  await user.click(group().getByRole('button', { name: 'Add host' }));
  const form = within(await screen.findByRole('form', { name: 'Add a GitLab host' }));
  await user.type(form.getByRole('textbox', { name: 'Host' }), saved.host);
  const source = form.getByRole('combobox', { name: 'Sign in with' });
  expect(offered(source)).toEqual([
    'Auto',
    'Personal access token',
    'Environment variable (GITLAB_TOKEN, GL_TOKEN)',
    'Git Credential Manager',
    'glab CLI',
  ]);
  await pickOption(user, source, 'Personal access token');
  const token = form.getByLabelText('Personal access token', { selector: 'input' });
  expect(token.getAttribute('type')).toBe('password');
  await user.type(token, 'glpat-secret');
  await user.click(form.getByRole('button', { name: 'Save host' }));
  expect(await screen.findByText('Personal access token, token saved')).toBeTruthy();
  expect(save.mock.calls).toEqual([
    [{ gitlab_hosts: [{ host: saved.host, auth_source: 'pat', token: 'glpat-secret' }] }],
  ]);
  expect(screen.queryByRole('form')).toBeNull();
  expect(document.body.innerHTML).not.toContain('glpat-secret');
});

test('Edit never shows the saved token; an empty field keeps it and a new one replaces it', async () => {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user, save } = await accounts([
    saved,
    { host: 'gitlab.other.test', auth_source: 'auto', token_present: true },
  ]);
  expect(row().getByText('Personal access token, token saved')).toBeTruthy();
  await user.click(row().getByRole('button', { name: `Edit ${saved.host}` }));
  const form = within(await screen.findByRole('form', { name: `Edit ${saved.host}` }));
  const token = form.getByLabelText('Personal access token', { selector: 'input' }) as HTMLInputElement;
  expect(token.value).toBe('');
  expect(form.getByText('Empty keeps the saved token.')).toBeTruthy();
  expect(await about(user, 'Personal access token')).toBe('UAM keeps it on the server and never shows it again.');
  await user.type(token, 'glpat-new');
  // A typed token is only in this page: the line says so while it is there.
  expect(form.queryByText('Empty keeps the saved token.')).toBeNull();
  expect(form.getByText('Another page forgets it before you save.')).toBeTruthy();
  await user.click(form.getByRole('button', { name: 'Save host' }));
  await waitFor(() =>
    expect(lastHosts(save)).toEqual([
      { host: saved.host, auth_source: 'pat', token: 'glpat-new' },
      { host: 'gitlab.other.test', auth_source: 'auto' },
    ]),
  );
});

test('Delete the saved token goes with Save host, and a new token takes that back', async () => {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user, save } = await accounts([saved]);
  await user.click(row().getByRole('button', { name: `Edit ${saved.host}` }));
  const form = within(await screen.findByRole('form', { name: `Edit ${saved.host}` }));
  const drop = () => form.queryByRole('checkbox', { name: 'Delete the saved token' }) as HTMLInputElement | null;
  await user.click(drop()!);
  const token = form.getByLabelText<HTMLInputElement>('Personal access token', { selector: 'input' });
  await user.type(token, 'x');
  expect(drop()).toBeNull();
  await user.clear(token);
  expect(drop()!.checked).toBe(false);
  await user.click(drop()!);
  await user.click(form.getByRole('button', { name: 'Save host' }));
  await waitFor(() => expect(lastHosts(save)).toEqual([{ host: saved.host, auth_source: 'pat', clear_token: true }]));
});

test('a host shows why its token was refused; Remove asks first and says what is lost', async () => {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user, save } = await accounts([{ ...saved, token_error: 'The token was rejected (401).' }]);
  expect(row().getByText('The token was rejected (401).')).toBeTruthy();
  await user.click(row().getByRole('button', { name: `Remove ${saved.host}` }));
  const asks = within(await screen.findByRole('group', { name: 'The saved token will be lost.' }));
  expect(save).not.toHaveBeenCalled();
  await user.click(asks.getByRole('button', { name: `Remove ${saved.host}` }));
  await waitFor(() => expect(lastHosts(save)).toEqual([]));
});

test('what is typed for a host stays on another page, but its token does not', async () => {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  const { user } = await accounts();
  await user.click(group().getByRole('button', { name: 'Add host' }));
  await user.type(screen.getByRole('textbox', { name: 'Host' }), 'gitlab.new.test');
  await user.type(screen.getByLabelText('Personal access token', { selector: 'input' }), 'glpat-secret');
  await toPage(user, 'Access');
  await toPage(user, 'Accounts');
  expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Host' })).value).toBe('gitlab.new.test');
  expect(screen.getByLabelText<HTMLInputElement>('Personal access token', { selector: 'input' }).value).toBe('');
});
