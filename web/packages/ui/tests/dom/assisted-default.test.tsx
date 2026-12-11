import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { api, type Capabilities } from '../../src/api';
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
    expect(region.getByText(/gpt-6-luna reviews each permission request/)).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: /^Permissions and execution: Assisted/ })).toBeTruthy();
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

  test('a new thread whose provider cannot offer Assisted opens in Safe and says why, never Allow all', async () => {
    fixture('assisted', { assisted_unavailable: 'this account does not offer the gpt-6-luna reviewer model' });
    await newThread();
    expect(await screen.findByRole('button', { name: /^Permissions and execution: Safe/ })).toBeTruthy();
    expect(
      screen.getByText(
        'Assisted is unavailable (this account does not offer the gpt-6-luna reviewer model), so this thread starts in Safe.',
      ),
    ).toBeTruthy();
  });
});

describe('the decision API line under a provider in Models', () => {
  const line = async () =>
    within((await openSettings('Models')).region.getByRole('group', { name: 'GitHub Copilot models' }));

  test('names the decision model when it is available', async () => {
    fixture('safe', { decision_model: 'GPT-6 Luna Decisions' });
    expect((await line()).getByText('Decision API · GPT-6 Luna Decisions')).toBeTruthy();
  });

  test('says why it is unavailable and what does not run', async () => {
    fixture('safe', { decision_unavailable: 'this Copilot CLI has no decisions API; update the Copilot CLI' });
    expect(
      (await line()).getByText(
        "Decision API unavailable: this Copilot CLI has no decisions API; update the Copilot CLI. Suggested replies and CI failure kinds don't run without it.",
      ),
    ).toBeTruthy();
  });

  test('shows nothing when the service does not say (an older one)', async () => {
    fixture('safe');
    expect((await line()).queryByText(/Decision API/)).toBeNull();
  });
});

describe('the Mind map decision model picker', () => {
  const picker = /mind map decision model/i;
  const models = [
    { id: 'd1', name: 'Luna Decisions', default: true },
    { id: 'd2', name: 'Sol Decisions' },
  ];

  test('is offered when the account lists more than one decision model, and saves the choice', async () => {
    fixture('safe', { decision_model: 'Luna Decisions', decision_models: models });
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user, region } = await openSettings('Models');
    const group = within(region.getByRole('group', { name: 'GitHub Copilot models' }));
    await user.click(group.getByRole('combobox', { name: 'GitHub Copilot mind map decision model' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'Account default (Luna Decisions)',
      'Luna Decisions',
      'Sol Decisions',
    ]);
    await user.click(screen.getByRole('option', { name: 'Sol Decisions' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ mind_map_decision_model: { copilot: 'd2' } }));
  });

  test('is not offered with one decision model or none', async () => {
    fixture('safe', { decision_model: 'Luna Decisions', decision_models: models.slice(0, 1) });
    const { region } = await openSettings('Models');
    expect(region.queryByRole('combobox', { name: picker })).toBeNull();
    expect(region.queryByText('Mind map decision model')).toBeNull();
  });
});
