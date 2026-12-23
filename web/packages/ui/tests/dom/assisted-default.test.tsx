import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Capabilities } from '../../src/api';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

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

async function openSettings(page: string, card = page) {
  const rendered = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await rendered.user.click(
    within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', {
      name: page,
      exact: true,
    }),
  );
  const region = await waitFor(() => {
    const found = screen.getByRole('region', { name: card });
    expect(found.getAttribute('aria-busy')).toBeNull();
    return found;
  });
  return { ...rendered, region: within(region) };
}

/** Opens a new Thread on notes-site from the sidebar. */
async function newThread() {
  localStorage.setItem('uam.sidebar', 'false');
  const { user } = renderApp();
  const nav = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await user.click(await nav.findByRole('button', { name: 'New thread' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
  await screen.findByText('New thread in notes-site');
  return user;
}

describe('Assisted as the New threads default', () => {
  test('the Mode picker offers Assisted and saves it', async () => {
    fixture('safe');
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user, region } = await openSettings('New threads');
    await user.click(region.getByRole('combobox', { name: 'Mode' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Safe', 'Assisted', 'Allow all']);
    await user.click(screen.getByRole('option', { name: 'Assisted', exact: true }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ task_defaults: expect.objectContaining({ mode: 'assisted' }) }),
    );
    expect(region.getByText('A small model approves; the rest ask you')).toBeTruthy();
  });

  test('a provider without assisted permissions offers no Assisted default', async () => {
    fixture('safe', { assisted_permissions: false });
    const { user, region } = await openSettings('New threads');
    await user.click(region.getByRole('combobox', { name: 'Mode' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Safe', 'Allow all']);
  });

  test('a provider that cannot run Assisted does not offer it as a new default', async () => {
    fixture('safe', { assisted_unavailable: 'this account does not offer the gpt-6-luna reviewer model' });
    const { user, region } = await openSettings('New threads');
    await user.click(region.getByRole('combobox', { name: 'Mode' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Safe', 'Allow all']);
  });

  test('an Assisted default the provider withdrew says new threads start in Safe', async () => {
    fixture('assisted', { assisted_unavailable: 'the policy does not enable it' });
    const { region } = await openSettings('New threads');
    expect(
      region.getByText(
        'Assisted is unavailable now (the policy does not enable it): new threads start in Safe until it is offered.',
      ),
    ).toBeTruthy();
  });

  test('a new thread opens in Assisted from the default', async () => {
    fixture('assisted');
    await newThread();
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Assisted/ })).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Safe/ })).toBeTruthy();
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
    const { region } = await openSettings('Background AI');
    expect(region.getByRole('combobox', { name: 'Decision model' }).textContent).toContain(
      'Account default · GPT-6 Luna Decisions',
    );
  });

  test('says why it is unavailable and which features need a decision model', async () => {
    fixture('safe', {
      decision_model: undefined,
      decision_models: undefined,
      decision_unavailable: 'this Copilot CLI has no decisions API; update the Copilot CLI',
    });
    const { region } = await openSettings('Background AI');
    const warning = region.getByText(
      /Decision API unavailable: this Copilot CLI has no decisions API; update the Copilot CLI/,
    );
    expect(warning.textContent).toContain('CI failure classification and settle checks need a decision model');
    expect(warning.textContent).toContain('Project icons use a local choice');
  });

  test('shows no warning when an older service omits decision capabilities', async () => {
    fixture('safe', { decision_model: undefined, decision_models: undefined });
    const { region } = await openSettings('Background AI');
    expect(region.queryByText(/Decision API/)).toBeNull();
    expect(region.getByRole('combobox', { name: 'Decision model' }).textContent).toBe('Account default');
  });
});
