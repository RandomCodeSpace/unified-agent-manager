import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Capabilities } from '../../src/api';
import * as data from '../../src/mock/data';
import { findNewThread, modelButton, offered, pickOption, projectRow, renderApp, shown } from './render';
import { openSettings } from './settings-page';

/** The mock's state with New threads defaulting to `mode` and Copilot's capabilities changed by `caps`. */
function fixture(mode: 'safe' | 'assisted', caps: Partial<Capabilities> = {}) {
  // The last test's spy would hand its state back.
  vi.restoreAllMocks();
  const state = data.seed();
  state.settings.task_defaults = { ...state.settings.task_defaults!, mode };
  const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
  copilot.capabilities = { ...copilot.capabilities, ...caps };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  return state;
}

/** Opens a new Thread on notes-site from the sidebar. */
async function newThread() {
  localStorage.setItem('uam.sidebar', 'false');
  const { user } = renderApp();
  const nav = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await user.click(await nav.findByRole('button', { name: 'New thread' }));
  await user.click(await projectRow(/notes-site/));
  await findNewThread('notes-site');
  return user;
}

describe('Assisted as the New threads default', () => {
  const modes = async (page: Awaited<ReturnType<typeof openSettings>>['page']) =>
    within(await page.findByRole('radiogroup', { name: 'Approval mode' }))
      .getAllByRole('radio')
      .map((radio) => (radio as HTMLInputElement).labels![0].textContent);

  test('Approval mode offers Assisted and saves it', async () => {
    fixture('safe');
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user, page } = await openSettings('New threads');
    expect(await modes(page)).toEqual(['Safe', 'Assisted', 'Allow all']);
    await user.click(page.getByRole('radio', { name: 'Assisted' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ task_defaults: expect.objectContaining({ mode: 'assisted' }) }),
    );
  });

  test('a provider without assisted permissions offers no Assisted default', async () => {
    fixture('safe', { assisted_permissions: false });
    expect(await modes((await openSettings('New threads')).page)).toEqual(['Safe', 'Allow all']);
  });

  test('a provider that cannot run Assisted does not offer it as a new default', async () => {
    fixture('safe', { assisted_unavailable: 'this account does not offer the gpt-6-luna reviewer model' });
    expect(await modes((await openSettings('New threads')).page)).toEqual(['Safe', 'Allow all']);
  });

  test('an Assisted default the provider withdrew says new threads start in Safe', async () => {
    fixture('assisted', { assisted_unavailable: 'the policy does not enable it' });
    const { page } = await openSettings('New threads');
    expect(
      await page.findByText(
        'Assisted is not available now (the policy does not enable it): new threads start in Safe until it is offered.',
      ),
    ).toBeTruthy();
  });

  test('a new thread opens in Assisted from the default', async () => {
    fixture('assisted');
    await newThread();
    expect(await modelButton(/, Permissions: Assisted$/)).toBeTruthy();
    expect(screen.queryByText(/so this thread starts in Safe/)).toBeNull();
  });

  test('when the server falls back to Safe the notice stays on the created Thread', async () => {
    fixture('assisted');
    const user = await newThread();
    const create = api.createSession;
    vi.spyOn(api, 'createSession').mockImplementationOnce((request) => create({ ...request, mode: 'safe' }));
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('region', { name: 'Conversation' });
    expect(screen.getByText('Assisted is unavailable, so this thread starts in Safe.')).toBeTruthy();
  });

  test('a later message clears the failed first-send sentence and keeps the fall back to Safe', async () => {
    fixture('assisted');
    const user = await newThread();
    const create = api.createSession;
    vi.spyOn(api, 'createSession').mockImplementationOnce((request) => create({ ...request, mode: 'safe' }));
    vi.spyOn(api, 'prompt').mockRejectedValueOnce(new ApiError(413, 'prompt is too large'));
    const message = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await user.type(message(), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/its first message was not sent: prompt is too large/)).toBeTruthy();
    expect(screen.getByText(/^Assisted is unavailable, so this thread starts in Safe\. /)).toBeTruthy();
    // The message is back in the composer; sent again, the service takes it.
    await waitFor(() => expect(message().value).toBe('Hello'));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.queryByText(/its first message was not sent/)).toBeNull());
    expect(screen.getByText('Assisted is unavailable, so this thread starts in Safe.')).toBeTruthy();
  });

  test('a new thread whose provider cannot offer Assisted opens in Safe and says why, never Allow all', async () => {
    fixture('assisted', { assisted_unavailable: 'this account does not offer the gpt-6-luna reviewer model' });
    await newThread();
    expect(await modelButton(/, Permissions: Safe$/)).toBeTruthy();
    expect(
      screen.getByText(
        'Assisted is unavailable (this account does not offer the gpt-6-luna reviewer model), so this thread starts in Safe.',
      ),
    ).toBeTruthy();
  });
});

describe('the decision model in Background AI', () => {
  test('names the account default when it is available', async () => {
    fixture('safe', { decision_model: 'GPT-6 Luna Decisions' });
    const { page } = await openSettings('Background AI');
    expect(shown(await page.findByRole('combobox', { name: 'Decision model' }))).toContain(
      'Account default, GPT-6 Luna Decisions',
    );
  });

  test('says why it is unavailable and which features need a decision model', async () => {
    fixture('safe', {
      decision_model: undefined,
      decision_models: undefined,
      decision_unavailable: 'this Copilot CLI has no decisions API; update the Copilot CLI',
    });
    const { page } = await openSettings('Background AI');
    const warning = await page.findByText(
      /^It does not answer: this Copilot CLI has no decisions API; update the Copilot CLI\./,
    );
    expect(warning.textContent).toContain('The names of failures and the settle checks wait.');
    expect(warning.textContent).toContain('Project icons use a local choice.');
  });

  test('shows no warning when an older service omits decision capabilities', async () => {
    fixture('safe', { decision_model: undefined, decision_models: undefined });
    const { page } = await openSettings('Background AI');
    expect(shown(await page.findByRole('combobox', { name: 'Decision model' }))).toBe('Account default');
    expect(page.queryByText(/^It does not answer/)).toBeNull();
  });
});
