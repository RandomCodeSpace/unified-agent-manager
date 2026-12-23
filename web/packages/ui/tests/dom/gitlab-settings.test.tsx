import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api, type GitLabHostSetting, type GitLabStatus } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { forgetGitLabStatus, GitLabSettings } from '../../src/components/settings/gitlab';
import { renderApp } from './render';

// Each test starts as a fresh page, with no earlier GitLab check to show.
beforeEach(() => forgetGitLabStatus());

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

test('GitLab is discoverable in Settings and only checks when its page opens', async () => {
  const check = vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  try {
    const { user } = renderApp('#settings');
    const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
    expect(check).not.toHaveBeenCalled();
    await user.click(rail.getByRole('button', { name: 'GitLab' }));
    expect(await screen.findByText('@alex')).toBeTruthy();
    expect(screen.getByText('gitlab.example.test')).toBeTruthy();
    expect(screen.getByText('api', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText('2027-01-31')).toBeTruthy();
    expect(screen.getByText('Signed in with personal access token')).toBeTruthy();
    const initialChecks = check.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Check access' }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(initialChecks + 1));
  } finally {
    check.mockRestore();
  }
});

test('one global switch saves both modes without a project selector', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  try {
    const { user } = renderApp('#settings');
    const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
    await user.click(rail.getByRole('button', { name: 'GitLab' }));
    const toggle = await screen.findByRole('switch', { name: 'Automatic investigation' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('combobox', { name: 'Check access for' })).toBeNull();
    await user.click(toggle);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ gitlab_auto_investigate: true }));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(toggle.hasAttribute('data-disabled')).toBe(false));
    await user.click(toggle);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ gitlab_auto_investigate: false }));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  } finally {
    save.mockRestore();
  }
});

test('a rejected automatic setting restores its saved value and explains the failure', async () => {
  const save = vi
    .spyOn(api, 'updateWebSettings')
    .mockRejectedValueOnce(new Error('The setting could not be persisted.'));
  try {
    const { user } = renderApp('#settings');
    const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
    await user.click(rail.getByRole('button', { name: 'GitLab' }));
    const toggle = await screen.findByRole('switch', { name: 'Automatic investigation' });
    await user.click(toggle);
    expect((await screen.findByRole('alert')).textContent).toContain('The setting could not be persisted.');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  } finally {
    save.mockRestore();
  }
});

test('unavailable scopes and an unreported role are not presented as permissions', async () => {
  const check = vi
    .spyOn(api, 'gitlabStatus')
    .mockResolvedValue({ ...status, token: undefined, project: { path: 'group/platform', readable: true } });
  try {
    render(<GitLabSettings />);
    await screen.findByText('@alex');
    expect(screen.getAllByText('Not available')).toHaveLength(2);
    expect(screen.getByText('Readable · role not reported')).toBeTruthy();
    expect(screen.getByText(/GitLab did not return token details/)).toBeTruthy();
    expect(screen.queryByText('Maintainer')).toBeNull();
  } finally {
    check.mockRestore();
  }
});

test('changing the UAM instance hides the previous account until that instance answers', async () => {
  let resolve!: (value: GitLabStatus) => void;
  const first = { ...api, gitlabStatus: vi.fn().mockResolvedValue(status) };
  const second = {
    ...api,
    gitlabStatus: vi.fn(
      () =>
        new Promise<GitLabStatus>((done) => {
          resolve = done;
        }),
    ),
  };
  const { rerender } = render(
    <ApiContext.Provider value={first}>
      <GitLabSettings />
    </ApiContext.Provider>,
  );
  await screen.findByText('@alex');
  rerender(
    <ApiContext.Provider value={second}>
      <GitLabSettings />
    </ApiContext.Provider>,
  );
  expect(screen.queryByText('@alex')).toBeNull();
  resolve({ ...status, username: 'sam', name: 'Sam', hostname: 'other.example.test' });
  expect(await screen.findByText('@sam')).toBeTruthy();
  expect(screen.queryByText('gitlab.example.test')).toBeNull();
});

test.each([false, true])(
  'not signed in (glab on the server: %s) shows Not verified with the recovery message, never a missing glab',
  async (installed) => {
    const message = 'Add a personal access token for gitlab.example.test.';
    const check = vi.spyOn(api, 'gitlabStatus').mockResolvedValue({
      installed,
      authenticated: false,
      auth_source: 'none',
      checked_at: status.checked_at,
      message,
    });
    try {
      render(<GitLabSettings />);
      expect(await screen.findByText('Not verified')).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByText(/glab not installed/i)).toBeNull();
      expect(screen.queryByText(/Signed in with/)).toBeNull();
      expect(screen.queryByText('Token scopes')).toBeNull();
    } finally {
      check.mockRestore();
    }
  },
);

test('a failed check can be retried without retaining a successful status', async () => {
  const check = vi
    .spyOn(api, 'gitlabStatus')
    .mockResolvedValueOnce(status)
    .mockRejectedValueOnce(new Error('Server is unavailable'))
    .mockResolvedValueOnce(status);
  try {
    const user = userEvent.setup();
    render(<GitLabSettings />);
    await screen.findByText('@alex');
    await user.click(screen.getByRole('button', { name: 'Check access' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Server is unavailable');
    expect(screen.queryByText('@alex')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Check access' }));
    expect(await screen.findByText('@alex')).toBeTruthy();
  } finally {
    check.mockRestore();
  }
});

test('reopened, the page shows the last check at once while it checks again; a failed check leaves nothing to show', async () => {
  let answer!: (value: GitLabStatus) => void;
  let fail!: (error: Error) => void;
  const check = vi
    .spyOn(api, 'gitlabStatus')
    .mockResolvedValueOnce(status)
    .mockImplementationOnce(() => new Promise<GitLabStatus>((done) => (answer = done)))
    .mockImplementationOnce(() => new Promise<GitLabStatus>((_done, reject) => (fail = reject)))
    .mockImplementationOnce(() => new Promise<GitLabStatus>(() => {}));
  try {
    const first = render(<GitLabSettings />);
    await screen.findByText('@alex');
    first.unmount();
    // Open again: the last result shows while the new check runs, then the new one replaces it.
    const second = render(<GitLabSettings />);
    expect(screen.getByText('@alex')).toBeTruthy();
    expect(screen.getByText('Checking…')).toBeTruthy();
    expect(screen.queryByText('Checking GitLab access…')).toBeNull();
    expect(check).toHaveBeenCalledTimes(2);
    answer({ ...status, username: 'sam' });
    expect(await screen.findByText('@sam')).toBeTruthy();
    second.unmount();
    // A failed check drops the last result: the next open shows none.
    const third = render(<GitLabSettings />);
    expect(screen.getByText('@sam')).toBeTruthy();
    fail(new Error('Server is unavailable'));
    expect((await screen.findByRole('alert')).textContent).toContain('Server is unavailable');
    third.unmount();
    render(<GitLabSettings />);
    expect(screen.queryByText('@sam')).toBeNull();
    expect(screen.getByText('Checking GitLab access…')).toBeTruthy();
  } finally {
    check.mockRestore();
  }
});

/* ---------- per-host authentication ---------- */

function hosts(list: GitLabHostSetting[], onSave = vi.fn().mockResolvedValue(true)) {
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue(status);
  render(<GitLabSettings hosts={{ list, saving: false, onSave }} />);
  return { onSave, user: userEvent.setup() };
}
const saved: GitLabHostSetting = { host: 'gitlab.example.test', auth_source: 'pat', token_present: true };

test('a new host takes a sign-in source and a masked token; Save sends the token once', async () => {
  const { onSave, user } = hosts([]);
  try {
    await user.click(screen.getByRole('button', { name: 'Add host' }));
    await user.type(screen.getByRole('textbox', { name: 'Host' }), 'gitlab.example.test');
    await user.click(screen.getByRole('combobox', { name: 'Sign in with' }));
    for (const name of ['Auto', 'Environment variable (GITLAB_TOKEN, GL_TOKEN)', 'Git Credential Manager', 'glab CLI'])
      expect(await screen.findByRole('option', { name })).toBeTruthy();
    await user.click(screen.getByRole('option', { name: 'Personal access token' }));
    const token = screen.getByLabelText('Personal access token');
    expect(token.getAttribute('type')).toBe('password');
    await user.type(token, 'glpat-secret');
    await user.click(screen.getByRole('button', { name: 'Save hosts' }));
    expect(onSave).toHaveBeenCalledWith([{ host: 'gitlab.example.test', auth_source: 'pat', token: 'glpat-secret' }]);
  } finally {
    vi.restoreAllMocks();
  }
});

test('a saved token shows as Saved, never its value; Replace sends only the new one', async () => {
  const { onSave, user } = hosts([saved]);
  try {
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.queryByLabelText('Personal access token')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    const token = screen.getByLabelText('Personal access token') as HTMLInputElement;
    expect(token.value).toBe('');
    expect(token.placeholder).toBe('Leave blank to keep the saved token');
    await user.type(token, 'glpat-new');
    await user.click(screen.getByRole('button', { name: 'Save hosts' }));
    expect(onSave).toHaveBeenCalledWith([{ host: 'gitlab.example.test', auth_source: 'pat', token: 'glpat-new' }]);
  } finally {
    vi.restoreAllMocks();
  }
});

test('Clear drops the saved token; an unchanged host keeps it without sending it', async () => {
  const { onSave, user } = hosts([saved, { host: 'gitlab.other.test', auth_source: 'auto', token_present: true }]);
  try {
    const first = within(screen.getByRole('region', { name: 'gitlab.example.test' }));
    await user.click(first.getByRole('button', { name: 'Clear' }));
    expect(first.getByText('The saved token is removed when you save.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save hosts' }));
    expect(onSave).toHaveBeenCalledWith([
      { host: 'gitlab.example.test', auth_source: 'pat', clear_token: true },
      { host: 'gitlab.other.test', auth_source: 'auto' },
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

test('typing a replacement token after Clear removes the pending removal notice and keeps the field editable', async () => {
  const { onSave, user } = hosts([saved]);
  try {
    const region = within(screen.getByRole('region', { name: 'gitlab.example.test' }));
    await user.click(region.getByRole('button', { name: 'Clear' }));
    expect(region.getByText('The saved token is removed when you save.')).toBeTruthy();
    const token = region.getByLabelText<HTMLInputElement>('Personal access token');
    await user.type(token, 'glpat-replacement');
    expect(token.value).toBe('glpat-replacement');
    expect(region.queryByText('The saved token is removed when you save.')).toBeNull();
    expect(region.getByText('Saved privately on the server. The token is never shown again.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save hosts' }));
    expect(onSave).toHaveBeenCalledWith([
      { host: 'gitlab.example.test', auth_source: 'pat', token: 'glpat-replacement' },
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

test('a host the server could not sign in to shows its error; Remove leaves it out of the list', async () => {
  const { onSave, user } = hosts([{ ...saved, token_error: 'The token was rejected (401).' }]);
  try {
    expect(screen.getByText('The token was rejected (401).')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove gitlab.example.test' }));
    await user.click(screen.getByRole('button', { name: 'Save hosts' }));
    expect(onSave).toHaveBeenCalledWith([]);
  } finally {
    vi.restoreAllMocks();
  }
});

test('in Settings a saved token comes back as Saved: the PATCH carries it, the page never shows it', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  try {
    const { user } = renderApp('#settings');
    const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
    await user.click(rail.getByRole('button', { name: 'GitLab' }));
    await user.click(await screen.findByRole('button', { name: 'Add host' }));
    await user.type(screen.getByRole('textbox', { name: 'Host' }), 'gitlab.example.test');
    await user.type(screen.getByLabelText('Personal access token'), 'glpat-secret');
    await user.click(screen.getByRole('button', { name: 'Save hosts' }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({
        gitlab_hosts: [{ host: 'gitlab.example.test', auth_source: 'auto', token: 'glpat-secret' }],
      }),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(document.body.innerHTML).not.toContain('glpat-secret');
  } finally {
    save.mockRestore();
  }
});
