// A sign-out of GitLab in Settings takes away what the page read with it: also in a thread and in the draft of a new one,
// which stay behind Settings.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type GitLabPipelineState, type Item } from '../../src/api';
import { putReferences, referencesOf } from '../../src/lib/replyReferences';
import { callBodies } from '../../src/lib/gitlabMemory';
import { checked, composer, renderApp, wide, type User } from './render';
import { closeSettings, savedSettings, toPage } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const HOST = 'gitlab.example.com';
const ISSUE = 'Show the delivery date';
const MERGE = 'Keep the focus after a replay';
const never = () => new Promise<never>(() => {});
/** All that is in the page, also behind Settings. */
const text = () => document.body.textContent;

function start(hash: string) {
  savedSettings({ gitlab_hosts: [{ host: HOST, auth_source: 'pat', token_present: true }] });
  vi.spyOn(api, 'gitlabStatus').mockResolvedValue({
    installed: true,
    authenticated: false,
    checked_at: '2027-01-01T00:00:00Z',
  } as Awaited<ReturnType<typeof api.gitlabStatus>>);
  history.replaceState(null, '', `/?openissues=1${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  return renderApp();
}

async function toAccounts(user: User) {
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await toPage(user, 'Accounts');
}

async function remove(user: User) {
  await toAccounts(user);
  await user.click(await screen.findByRole('button', { name: `Remove ${HOST}` }));
  const asks = within(await screen.findByRole('group', { name: 'The saved token will be lost.' }));
  await user.click(asks.getByRole('button', { name: `Remove ${HOST}` }));
}

async function deleteToken(user: User) {
  await toAccounts(user);
  await user.click(await screen.findByRole('button', { name: `Edit ${HOST}` }));
  const form = within(await screen.findByRole('form', { name: `Edit ${HOST}` }));
  await user.click(form.getByRole('checkbox', { name: 'Delete the saved token' }));
  await user.click(form.getByRole('button', { name: 'Save host' }));
}

/** Another account can have it: the settings say the same of the host as before. */
async function newToken(user: User) {
  await toAccounts(user);
  await user.click(await screen.findByRole('button', { name: `Edit ${HOST}` }));
  const form = within(await screen.findByRole('form', { name: `Edit ${HOST}` }));
  await user.type(form.getByLabelText('Personal access token', { selector: 'input' }), 'glpat-other');
  await user.click(form.getByRole('button', { name: 'Save host' }));
}

/** The settings that come from another window say nothing of the token itself. */
const inAnotherWindow = () =>
  act(async () => {
    await api.updateWebSettings({ gitlab_hosts: [{ host: HOST, auth_source: 'pat', token: 'glpat-other' }] });
  });

test.each([
  ['the host is removed', remove],
  ['its token is deleted', deleteToken],
  ['another token is saved', newToken],
  ['another window saves another token', inAnotherWindow],
])('the issues of a new thread go when %s, and the list is read again', async (_, signOut) => {
  const { user } = start('#new=p3');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  const issue = await screen.findByRole('checkbox', { name: new RegExp(ISSUE) });
  await user.click(issue);
  expect(checked(issue)).toBe('true');
  const read = vi.spyOn(api, 'openIssues').mockImplementation(never);
  await signOut(user);
  await waitFor(() => expect(text()).not.toContain(ISSUE));
  expect(read).toHaveBeenCalledTimes(1);
  read.mockRejectedValue(new Error('Sign in to GitLab.'));
  if (screen.queryByRole('button', { name: 'Close Settings' })) await closeSettings(user);
  expect(screen.getByRole('region', { name: 'Issues' })).toBeTruthy();
  expect(text()).not.toContain(ISSUE);
});

test('the merge request of a thread, and the calls of `glab` that were read in full, go too', async () => {
  wide();
  const state: GitLabPipelineState = {
    supported: true,
    auto_investigate: false,
    can_investigate: false,
    origin: { host: HOST, path: 'group/repo', web_url: `https://${HOST}/group/repo` },
    merge_requests: [
      { iid: 5, title: MERGE, state: 'opened', draft: false, web_url: `https://${HOST}/group/repo/-/merge_requests/5` },
    ],
  };
  const read = vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(state);
  const { user } = start('#task=t3');
  await waitFor(() => expect(text()).toContain(MERGE));
  callBodies.set('t3 call completed', {
    id: 'call',
    kind: 'tool',
    time: '',
    tool: { output: ISSUE },
  } as unknown as Item);
  read.mockClear().mockImplementation(never);
  await remove(user);
  await waitFor(() => expect(text()).not.toContain(MERGE));
  expect(callBodies.size).toBe(0);
  expect(read).toHaveBeenCalled();
});

test('another change of the settings takes nothing away', async () => {
  const { user } = start('#new=p3');
  await screen.findByRole('checkbox', { name: new RegExp(ISSUE) });
  callBodies.set('t3 call completed', { id: 'call' } as Item);
  const read = vi.spyOn(api, 'openIssues');
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await toPage(user, 'Conversation');
  const saved = vi.spyOn(api, 'updateWebSettings');
  await user.click(screen.getAllByRole('switch').find((s) => !(s as HTMLButtonElement).disabled)!);
  await waitFor(() => expect(saved).toHaveBeenCalled());
  await closeSettings(user);
  expect(text()).toContain(ISSUE);
  expect(read).not.toHaveBeenCalled();
  expect(callBodies.size).toBe(1);
});

test('a sign-out of UAM leaves none of it', async () => {
  start('#task=t3');
  await waitFor(() => expect(composer()).toBeTruthy());
  callBodies.set('t3 call completed', { id: 'call' } as Item);
  putReferences('t3', 'reply', { text: ISSUE, end: '', refs: [] });
  expect(referencesOf('t3', 'reply')?.text).toBe(ISSUE);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 401 }));
  await api.listDirs().catch(() => {});
  await screen.findByRole('heading', { name: 'Sign in to UAM' });
  await waitFor(() => expect([callBodies.size, referencesOf('t3', 'reply')]).toEqual([0, undefined]));
});
