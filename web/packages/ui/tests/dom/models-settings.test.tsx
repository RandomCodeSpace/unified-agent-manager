// Settings → Models: what the menus offer, and the providers of the owner.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type CustomModel, type Meta } from '../../src/api';
import * as data from '../../src/mock/data';
import { checked, fill, off, pickOption, shown, type User } from './render';
import { openSettings, savedSettings, setting, toPage } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const group = (name: string) => within(screen.getByRole('group', { name }));
const customModels = async () => (await api.webSettings()).custom_models ?? [];
const offered = async (id: string) => (await api.meta()).providers[0].models.find((m) => m.id === id);

describe('what the menus offer', () => {
  test('the models of a provider stand in the order of their names', async () => {
    await openSettings('Models');
    const names = group('GitHub Copilot')
      .getAllByRole('switch')
      .map((s) => s.getAttribute('aria-label')!.replace(/^Show /, ''));
    expect(names.length).toBeGreaterThan(5);
    expect(names).toEqual([...names].sort(new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare));
  });

  test('a model that is hidden is saved at once, reads the catalog again, and a second press shows it again', async () => {
    const { user, page } = await openSettings('Models');
    const save = vi.spyOn(api, 'updateWebSettings');
    const meta = vi.spyOn(api, 'meta');
    const toggle = () => page.getByRole('switch', { name: 'Show Kimi K3' });
    const all = group('GitHub Copilot').getAllByRole('switch').length;
    expect(page.getByText(new RegExp(`^${all} of ${all} in the menus$`))).toBeTruthy();
    await user.click(toggle());
    await waitFor(() => expect(save).toHaveBeenCalledWith({ hidden_models: { copilot: ['kimi-k3'] } }));
    await waitFor(() => expect(meta).toHaveBeenCalled());
    expect(checked(toggle())).toBe('false');
    expect(page.getByText(new RegExp(`^${all - 1} of ${all} in the menus$`))).toBeTruthy();
    await user.click(toggle());
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ hidden_models: { copilot: [] } }));
    expect(checked(toggle())).toBe('true');
  });

  test('the models that are out of the menus are in a closed line, each time that the page opens', async () => {
    savedSettings({ hidden_models: { copilot: ['kimi-k3'] } });
    const { user, ...app } = await openSettings('Models');
    let { page } = app;
    const line = () => page.getByText('Not in the menus').closest('details')!;
    expect(line().open).toBe(false);
    expect(within(line()).getByText('1 model')).toBeTruthy();
    expect(line().contains(page.getByLabelText('Show Kimi K3'))).toBe(true);
    await user.click(page.getByText('Not in the menus'));
    expect(line().open).toBe(true);
    await user.click(page.getByRole('switch', { name: 'Show Kimi K3' }));
    await waitFor(async () => expect((await api.webSettings()).hidden_models?.copilot ?? []).toEqual([]));
    // It stays at its place until the page opens again.
    expect(line().contains(page.getByRole('switch', { name: 'Show Kimi K3' }))).toBe(true);
    await toPage(user, 'Alerts');
    page = await toPage(user, 'Models');
    expect(page.queryByText('Not in the menus')).toBeNull();
    await user.click(page.getByRole('switch', { name: 'Show Claude Haiku 4.5' }));
    await toPage(user, 'Alerts');
    page = await toPage(user, 'Models');
    expect(line().open).toBe(false);
    // What Find a model finds is in view.
    await user.type(page.getByRole('searchbox', { name: 'Find a model' }), 'haiku 4.5');
    expect(line().open).toBe(true);
  });

  test('a change that the service refuses goes back and says why at its row', async () => {
    const { user, page } = await openSettings('Models');
    vi.spyOn(api, 'updateWebSettings').mockRejectedValue(new Error('the settings file is read-only'));
    const toggle = page.getByRole('switch', { name: 'Show Kimi K3' });
    await user.click(toggle);
    const row = within(toggle.closest('li')!);
    expect(await row.findByText(/Not saved\. the settings file is read-only/)).toBeTruthy();
    expect(checked(page.getByRole('switch', { name: 'Show Kimi K3' }))).toBe('true');
  });

  test('Find a model shows what fits, in all groups', async () => {
    const { user, page } = await openSettings('Models');
    await user.type(page.getByRole('searchbox', { name: 'Find a model' }), 'qwen');
    expect(page.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual(['Show Qwen3 Coder']);
    await user.clear(page.getByRole('searchbox', { name: 'Find a model' }));
    await user.type(page.getByRole('searchbox', { name: 'Find a model' }), 'zz');
    expect(page.getByText('No model matches “zz”.')).toBeTruthy();
  });
});

const OLLAMA: CustomModel = {
  name: 'ollama',
  base_url: 'https://ollama.com/v1',
  api_key_env: 'UAM_BYOM_OLLAMA',
  model_id: 'deepseek-v4.1-flash',
  display_name: 'DeepSeek V4.1 Flash',
  key_present: true,
};
const DEEPSEEK = 'ollama/deepseek-v4.1-flash';

describe('the models of an own provider', () => {
  /** The service with the model of OLLAMA, which its catalog offers unless `missing`. */
  async function openOllama(model: Partial<CustomModel> = {}, hidden = {}, missing = false) {
    savedSettings({ custom_models: [{ ...OLLAMA, ...model }], hidden_models: hidden });
    const real = api.meta.bind(api);
    vi.spyOn(api, 'meta').mockImplementation(async () => {
      const meta = structuredClone(await real()) as Meta;
      const copilot = meta.providers.find((p) => p.name === 'copilot')!;
      copilot.models = copilot.models.filter((m) => m.id !== DEEPSEEK);
      if (!missing) copilot.models.push({ id: DEEPSEEK, name: 'DeepSeek V4.1 Flash' });
      return meta;
    });
    return openSettings('Models');
  }

  test('they have a group of their own, and hide as models of Copilot', async () => {
    const { user, page } = await openOllama({}, { copilot: ['old-native-model'], another: ['other-hidden-model'] });
    expect(page.getAllByRole('switch', { name: 'Show DeepSeek V4.1 Flash' })).toHaveLength(1);
    const own = group('ollama');
    expect(own.getByText('https://ollama.com/v1, key from UAM_BYOM_OLLAMA')).toBeTruthy();
    const save = vi.spyOn(api, 'updateWebSettings');
    await user.click(own.getByRole('switch', { name: 'Show DeepSeek V4.1 Flash' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        hidden_models: { copilot: ['old-native-model', DEEPSEEK], another: ['other-hidden-model'] },
      }),
    );
  });

  test('without its key and out of the catalog, a model stays listed and says why it does not work', async () => {
    const { user, page } = await openOllama({ key_present: false }, { copilot: [DEEPSEEK] }, true);
    const own = group('ollama');
    expect(own.getByText('DeepSeek V4.1 Flash')).toBeTruthy();
    expect(own.getByText('Not offered now')).toBeTruthy();
    expect(own.getByText('The key is missing')).toBeTruthy();
    expect(own.getByText(/is not set where the service starts\. Set it there and restart UAM/)).toBeTruthy();
    expect(page.queryByRole('switch', { name: 'Show DeepSeek V4.1 Flash' })).toBeNull();
    // The entry of a model that is hidden and gone can still be removed.
    const save = vi.spyOn(api, 'updateWebSettings');
    await user.click(own.getByRole('button', { name: 'Remove DeepSeek V4.1 Flash from hidden models' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ hidden_models: { copilot: [] } }));
    // Shown, but not offered: its switch cannot be used.
    expect(off(await own.findByRole('switch', { name: 'Show DeepSeek V4.1 Flash' }))).toBe(true);
  });

  test('they stay listed while the catalog did not load', async () => {
    savedSettings({ custom_models: [OLLAMA] });
    vi.spyOn(api, 'meta').mockRejectedValue(new Error('Catalog unavailable'));
    const { page } = await openSettings('Models');
    expect(await page.findByText('The model catalog did not load')).toBeTruthy();
    expect(page.getByText('Catalog unavailable')).toBeTruthy();
    expect(group('ollama').getByText('DeepSeek V4.1 Flash')).toBeTruthy();
  });
});

describe('Add provider', () => {
  const KEY = 'fixture-only-secret';
  const form = (name = 'Add a provider') => within(screen.getByRole('form', { name }));
  const keyField = (name?: string) =>
    form(name).getByLabelText<HTMLInputElement>('API key', { selector: 'input[type="password"]' });

  async function openForm() {
    const app = await openSettings('Models');
    await app.user.click(app.page.getByRole('button', { name: 'Add provider' }));
    return app;
  }
  async function write(user: User, name: string, key?: string, url = 'https://test.example/v1') {
    await fill(user, form().getByRole('textbox', { name: 'Provider name' }), name);
    await fill(user, form().getByRole('textbox', { name: 'Base URL' }), url);
    if (key) await fill(user, keyField(), key);
  }
  async function addId(user: User, id: string) {
    await fill(user, form().getByRole('textbox', { name: 'An ID that the endpoint does not list' }), id);
    await user.click(form().getByRole('button', { name: 'Add an ID' }));
  }

  test('the form opens in the page with the focus; Escape closes it only while nobody wrote, and Cancel always', async () => {
    const { user, page } = await openForm();
    const name = form().getByRole('textbox', { name: 'Provider name' });
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(off(page.getByRole('button', { name: 'Edit openrouter' }))).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('form')).toBeNull());
    expect(screen.getByRole('region', { name: 'Models' })).toBeTruthy();
    const add = page.getByRole('button', { name: 'Add provider' });
    await waitFor(() => expect(document.activeElement).toBe(add));
    await user.click(add);
    await user.type(form().getByRole('textbox', { name: 'Provider name' }), 'draft');
    await user.keyboard('{Escape}');
    expect(form().getByRole<HTMLInputElement>('textbox', { name: 'Provider name' }).value).toBe('draft');
    await user.click(form().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(page.queryByRole('form')).toBeNull());
  });

  test('what is typed stays on another page, but the key does not', async () => {
    const { user } = await openForm();
    await write(user, 'draft-provider', KEY);
    await toPage(user, 'Conversation');
    await toPage(user, 'Models');
    expect(form().getByRole<HTMLInputElement>('textbox', { name: 'Provider name' }).value).toBe('draft-provider');
    expect(keyField().value).toBe('');
  });

  test('the models of the endpoint are loaded, chosen and saved, also one that it does not list', async () => {
    const { user, page } = await openForm();
    await write(user, 'ollama', undefined, 'https://ollama.com/v1');
    await user.click(form().getByRole('radio', { name: 'Environment variable' }));
    const variable = form().getByRole('textbox', { name: 'Name of the variable' });
    await fill(user, variable, 'OLLAMA_KEY');
    await user.click(form().getByRole('button', { name: 'Load models' }));
    expect((await form().findByRole('alert')).textContent).toMatch(/must be named UAM_BYOM_<NAME>/);
    await user.clear(variable);
    await fill(user, variable, 'UAM_BYOM_OLLAMA');
    await user.click(form().getByRole('button', { name: 'Load models' }));
    const list = within(await form().findByRole('group', { name: 'Models to offer' }));
    await fill(user, form().getByRole('searchbox', { name: 'Search models' }), 'gpt-oss');
    await waitFor(() => expect(list.getAllByRole('checkbox', { name: /^gpt-oss/ })).toHaveLength(2));
    await user.click(form().getByRole('button', { name: 'Select all' }));
    expect(form().getByText('2 chosen')).toBeTruthy();
    await user.clear(form().getByRole('searchbox', { name: 'Search models' }));
    // What a model can do is asked only of one that is chosen.
    expect(list.queryByRole('checkbox', { name: 'Enable vision for gemma3:27b' })).toBeNull();
    await user.click(list.getByRole('checkbox', { name: 'gemma3:27b' }));
    await user.click(list.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }));
    await addId(user, 'llama4:scout');
    await user.click(list.getByRole('checkbox', { name: 'Enable vision for llama4:scout' }));
    expect(form().getByText('4 chosen')).toBeTruthy();
    await user.click(form().getByRole('button', { name: 'Save provider' }));
    const saved = within(await page.findByRole('group', { name: 'ollama' }));
    expect(saved.getByText(/llama4:scout/)).toBeTruthy();
    expect(saved.getByText(/gpt-oss:120b/)).toBeTruthy();
    const vision = async () => (await customModels()).filter((m) => m.vision).map((m) => m.model_id);
    expect(await vision()).toEqual(['gemma3:27b', 'llama4:scout']);
    expect((await offered('ollama/gemma3:27b'))?.media).toEqual({ images: true, pdf: false });

    await user.click(saved.getByRole('button', { name: 'Edit ollama' }));
    const edit = form('Edit ollama');
    expect(checked(edit.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }))).toBe('true');
    expect(checked(edit.getByRole('checkbox', { name: 'Enable vision for gpt-oss:120b' }))).toBe('false');
    await user.click(edit.getByRole('button', { name: 'Load models' }));
    await waitFor(() => expect(off(edit.getByRole('button', { name: 'Load models' }))).toBe(false));
    expect(checked(edit.getByRole('checkbox', { name: 'Enable vision for llama4:scout' }))).toBe('true');
    await user.click(edit.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }));
    await user.click(edit.getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(page.queryByRole('form')).toBeNull());
    expect(await vision()).toEqual(['llama4:scout']);
    expect((await offered('ollama/gemma3:27b'))?.media).toEqual({ images: false, pdf: false });
  });

  test('a key goes to the service once, is not shown again, and can change to an environment variable', async () => {
    const { user, page } = await openForm();
    await write(user, 'direct', KEY);
    await user.click(form().getByRole('button', { name: 'Load models' }));
    await user.click(await form().findByRole('checkbox', { name: 'gpt-oss:120b' }));
    await user.click(form().getByRole('button', { name: 'Save provider' }));
    const saved = within(await page.findByRole('group', { name: 'direct' }));
    expect(saved.getByText('https://test.example/v1, key saved')).toBeTruthy();
    expect(JSON.stringify(await api.webSettings())).not.toContain(KEY);
    expect(document.body.innerHTML).not.toContain(KEY);
    await user.click(saved.getByRole('button', { name: 'Edit direct' }));
    expect([keyField('Edit direct').value, keyField('Edit direct').required]).toEqual(['', false]);
    // The saved key also loads the models.
    await user.click(form('Edit direct').getByRole('button', { name: 'Load models' }));
    await waitFor(() => expect(off(form('Edit direct').getByRole('button', { name: 'Load models' }))).toBe(false));
    await user.click(form('Edit direct').getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(page.queryByRole('form')).toBeNull());
    expect(group('direct').getByText('https://test.example/v1, key saved')).toBeTruthy();
    await user.click(group('direct').getByRole('button', { name: 'Edit direct' }));
    await user.click(form('Edit direct').getByRole('radio', { name: 'Environment variable' }));
    expect(form('Edit direct').queryByLabelText('API key', { selector: 'input[type="password"]' })).toBeNull();
    await fill(user, form('Edit direct').getByRole('textbox', { name: 'Name of the variable' }), 'UAM_BYOM_DIRECT');
    await user.click(form('Edit direct').getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(page.queryByRole('form')).toBeNull());
    expect(group('direct').getByText('The key is missing')).toBeTruthy();
    expect(group('direct').getByText('UAM_BYOM_DIRECT')).toBeTruthy();
  });

  test('a refused save says why in the form, which stays as it was', async () => {
    const { user } = await openForm();
    await write(user, 'direct', KEY);
    await addId(user, 'm1');
    vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('base URL must not hold a user'));
    await user.click(form().getByRole('button', { name: 'Save provider' }));
    expect((await form().findByRole('alert')).textContent).toContain('Not saved. base URL must not hold a user');
    expect(form().getByRole<HTMLInputElement>('textbox', { name: 'Provider name' }).value).toBe('direct');
    expect(keyField().value).toBe(KEY);
  });

  test('a model of the Responses API offers the levels that are chosen for it, and can return to Default', async () => {
    const { user, page } = await openForm();
    await write(user, 'direct', KEY);
    await pickOption(user, form().getByRole('combobox', { name: 'Chat API' }), 'Responses');
    await addId(user, 'think');
    await user.click(form().getByText('Reasoning effort of think'));
    await user.click(form().getByRole('checkbox', { name: 'Extra high' }));
    await user.click(form().getByRole('checkbox', { name: 'Low' }));
    await user.click(form().getByRole('button', { name: 'Save provider' }));
    const saved = within(await page.findByRole('group', { name: 'direct' }));
    await waitFor(async () => expect((await offered('direct/think'))?.efforts).toEqual(['low', 'xhigh']));
    await user.click(saved.getByRole('button', { name: 'Edit direct' }));
    const edit = form('Edit direct');
    expect(shown(edit.getByRole('combobox', { name: 'Chat API' }))).toContain('Responses');
    await user.click(edit.getByText('Reasoning effort of think'));
    for (const name of ['Low', 'Extra high']) {
      expect(checked(edit.getByRole('checkbox', { name }))).toBe('true');
      await user.click(edit.getByRole('checkbox', { name }));
    }
    await user.click(edit.getByRole('button', { name: 'Save provider' }));
    await waitFor(async () => expect((await offered('direct/think'))?.efforts).toEqual([]));
  });

  test('a model for decisions is tested before it is saved, chosen in Background AI and not offered in the menus', async () => {
    const { user, page } = await openForm();
    await write(user, 'local', KEY);
    await user.click(form().getByRole('button', { name: 'Load models' }));
    await user.click(await form().findByRole('checkbox', { name: 'gemma3:27b' }));
    await pickOption(user, form().getByRole('combobox', { name: 'Role for gemma3:27b' }), 'Decision only');
    expect(form().queryByText(/^Reasoning effort/)).toBeNull();
    const probe = vi.spyOn(api, 'testDecisionModel').mockRejectedValueOnce(new Error('Wrong decision'));
    const decisionAPI = form().getByRole('combobox', { name: 'Decision API for gemma3:27b' });
    expect(shown(decisionAPI)).toContain('/systemone');
    await pickOption(user, decisionAPI, /Chat Completions/);
    await user.click(form().getByRole('button', { name: 'Test decision for gemma3:27b' }));
    expect((await form().findByRole('alert')).textContent).toBe('Wrong decision');
    expect(probe).toHaveBeenLastCalledWith(expect.objectContaining({ system_one: false }));
    await pickOption(user, decisionAPI, /System One/);
    expect(form().queryByRole('alert')).toBeNull();
    await user.click(form().getByRole('button', { name: 'Test decision for gemma3:27b' }));
    expect(await form().findByText('The decision test passed.')).toBeTruthy();
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ model_id: 'gemma3:27b', base_url: 'https://test.example/v1', system_one: true }),
    );
    expect((await customModels()).some((m) => m.name === 'local')).toBe(false);
    await user.click(form().getByRole('button', { name: 'Save provider' }));
    const saved = within(await page.findByRole('group', { name: 'local' }));
    expect(saved.getByText('Decision only')).toBeTruthy();
    expect(saved.queryByRole('switch')).toBeNull();
    expect((await customModels()).find((m) => m.name === 'local')?.system_one).toBe(true);
    expect(await offered('local/gemma3:27b')).toBeUndefined();
    await toPage(user, 'Background AI');
    const decision = within(setting('decision-model')).getByRole('combobox');
    await pickOption(user, decision, 'local, gemma3:27b');
    await waitFor(async () => expect((await api.webSettings()).decision_model).toBe('custom:local/gemma3:27b'));
  });
});

describe('a saved provider', () => {
  const ID = 'openrouter/qwen/qwen3-coder';

  test('Remove… asks in its group and names the models; Cancel leaves it', async () => {
    const { user } = await openSettings('Models');
    const own = group('openrouter');
    const [{ model_id }] = (await customModels()).filter((m) => m.name === 'openrouter');
    await user.click(own.getByRole('button', { name: 'Remove openrouter' }));
    const asks = within(await own.findByRole('group', { name: '1 model leaves the menus:' }));
    expect(asks.getByText(model_id)).toBeTruthy();
    expect(asks.getByText(/^Threads that use it keep it until you change their model\./)).toBeTruthy();
    await user.click(own.getByRole('button', { name: /^Cancel/ }));
    expect((await customModels()).some((m) => m.name === 'openrouter')).toBe(true);
    await user.click(own.getByRole('button', { name: 'Remove openrouter' }));
    await user.click(
      within(await own.findByRole('group', { name: '1 model leaves the menus:' })).getByRole('button', {
        name: 'Remove openrouter',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('group', { name: 'openrouter' })).toBeNull());
    expect((await customModels()).some((m) => m.name === 'openrouter')).toBe(false);
  });

  test.each(['deselect', 'rename'])('Edit asks before models leave the menus: %s', async (action) => {
    const { user, page } = await openSettings('Models');
    await user.click(group('openrouter').getByRole('button', { name: 'Edit openrouter' }));
    const form = within(page.getByRole('form', { name: 'Edit openrouter' }));
    expect(form.getByText('1 chosen')).toBeTruthy();
    const before = await customModels();
    if (action === 'deselect') await user.click(form.getByRole('button', { name: 'None' }));
    else {
      await user.clear(form.getByRole('textbox', { name: 'Provider name' }));
      await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'renamed');
    }
    const save = vi.spyOn(api, 'updateWebSettings');
    const asks = async () => {
      await user.click(form.getByRole('button', { name: 'Save provider' }));
      return within(await form.findByRole('group', { name: new RegExp(`^${ID} leaves the menus\\.`) }));
    };
    await user.click((await asks()).getByRole('button', { name: /^Cancel/ }));
    expect(save).not.toHaveBeenCalled();
    expect(await customModels()).toEqual(before);
    expect(form.getByText(action === 'deselect' ? '0 chosen' : '1 chosen')).toBeTruthy();
    await user.click((await asks()).getByRole('button', { name: 'Save and remove the model' }));
    await waitFor(() => expect(page.queryByRole('form')).toBeNull());
    expect(save).toHaveBeenCalledTimes(1);
    expect((await customModels()).some((m) => m.name === 'openrouter')).toBe(false);
  });

  test('Enter the key opens its form for a key', async () => {
    const { user, page } = await openSettings('Models');
    expect(data.seed().settings.custom_models?.[0].key_present).toBe(false);
    await user.click(group('openrouter').getByRole('button', { name: 'Enter the key' }));
    const form = within(page.getByRole('form', { name: 'Edit openrouter' }));
    expect(checked(form.getByRole('radio', { name: 'API key' }))).toBe('true');
  });
});
