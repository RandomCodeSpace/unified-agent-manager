// Settings → Models: which models the menus offer, token prices, and a refused save.
import { type Page } from '@playwright/test';
import { closeModels, modelButton, modelMenu, modelOption, openModels, pickModel, works } from './composer-helpers';
import { switchTarget, conversation, expect, explained, newThread, openHome, send, test, threadState } from './harness';
import {
  addMockModels,
  closeSettings,
  keepSettings,
  openSettings,
  quietBackground,
  readSettings,
  settingsPage,
  tag,
  usageWindow,
  withUsage,
} from './settings-helpers';

type Api = { api: (method: string, route: string, body?: unknown) => Promise<unknown> };
type Meta = { providers: { name: string; models: { id: string }[] }[] };

/** Shows every Copilot model again. */
const showAll = (uam: Api) => uam.api('PATCH', '/api/settings', { hidden_models: { copilot: [] } });
const hidden = async (uam: Api) =>
  ((await readSettings(uam)).hidden_models as Record<string, string[]> | undefined)?.copilot ?? [];
const settingsError = (page: Page) => page.getByText('Not saved. at least one GitHub Copilot model must stay visible');
/** The switch in Models that offers a model of the mock's provider in the menus. */
const showSwitch = (page: Page, name: string) =>
  page.getByRole('list', { name: /^mock models/ }).getByRole('switch', { name: `Show ${name}`, exact: true });

test('a save the service refuses puts the old value back and says why', async ({ page, uam }) => {
  try {
    // The service keeps one model visible: with every other one hidden, hiding the mock is refused.
    const others = ((await uam.api('GET', '/api/meta')) as Meta).providers
      .find((p) => p.name === 'copilot')!
      .models.map((m) => m.id)
      .filter((id) => id !== 'mock/mock-1');
    await uam.api('PATCH', '/api/settings', { hidden_models: { copilot: others } });

    await openSettings(page, 'Models');
    const show = showSwitch(page, 'Mock');
    await expect(show).toBeChecked();
    await switchTarget(show).click();
    await expect(settingsError(page)).toBeVisible();
    await expect(show).toBeChecked();
    await expect(show).toBeEnabled();
    expect(await hidden(uam)).toEqual(others);
    await page.reload();
    await openSettings(page, 'Models');
    await expect(show).toBeChecked();
    await expect(settingsError(page)).toHaveCount(0);
  } finally {
    await showAll(uam);
  }
});

test('a model hidden in Settings leaves the model menu; a Thread already on it keeps it, says "You hid this model" and still runs on it', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await keepSettings(uam, ['custom_models']);
  try {
    const id = `hide-${tag()}`;
    const name = `Hide ${id}`;
    await addMockModels(uam, [{ model_id: id, display_name: name }]);
    model.on({ userMessage: 'before it is hidden', model: id }, { content: 'Answered before hiding.' });
    model.on({ userMessage: 'after it is hidden', model: id }, { content: 'Answered while hidden.' });

    await openHome(page);
    await newThread(page, project);
    await pickModel(page, name);
    await send(page, 'before it is hidden');
    await expect(conversation(page).getByText('Answered before hiding.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const thread = page.url();

    await openSettings(page, 'Models');
    const show = showSwitch(page, name);
    await expect(show).toBeChecked();
    await switchTarget(show).click();
    await expect(show).not.toBeChecked();
    await expect.poll(() => hidden(uam)).toEqual([`mock/${id}`]);
    await page.reload();
    await openSettings(page, 'Models');
    // It is in the line that is closed each time that the page opens.
    await expect(show).toBeHidden();
    await page.getByRole('group', { name: 'mock', exact: true }).getByText('Not in the menus').click();
    await expect(show).not.toBeChecked();
    // The defaults for new Threads no longer offer it either.
    await openSettings(page, 'New threads');
    const offered = page.getByRole('combobox', { name: 'Model', exact: true });
    await expect(offered.getByRole('option', { name: 'Mock', exact: true })).toHaveCount(1);
    await expect(offered.getByRole('option', { name })).toHaveCount(0);

    await page.goto(thread);
    await expect(modelButton(page)).toHaveAccessibleName(works(name));
    // The menu of this thread keeps it, and says that it is hidden.
    await openModels(page);
    await expect(modelOption(page, name)).toHaveAttribute('aria-selected', 'true');
    await expect(modelOption(page, name)).toContainText('Hidden');
    await closeModels(page);
    await send(page, 'after it is hidden');
    await expect(conversation(page).getByText('Answered while hidden.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(model.served().map((s) => s.request.model)).toEqual([id, id]);

    await newThread(page, project);
    await openModels(page);
    await expect(modelOption(page, 'Mock')).toBeVisible();
    await expect(modelOption(page, name)).toHaveCount(0);
    // The foot of the list counts the models Settings hides, and Manage opens Settings on Models.
    await expect(modelMenu(page).getByText(/^1 hidden model/)).toBeVisible();
    await modelMenu(page).getByRole('button', { name: 'Manage' }).click();
    await expect(settingsPage(page, 'Models')).toHaveAttribute('aria-current', 'page');
  } finally {
    await showAll(uam);
    await restore();
  }
});

test('hiding the New threads default model keeps it saved, and a change to another field there keeps it too', async ({
  page,
  uam,
}) => {
  const restore = await keepSettings(uam, ['task_defaults', 'custom_models']);
  try {
    const id = `default-${tag()}`;
    const name = `Default ${id}`;
    await addMockModels(uam, [{ model_id: id, display_name: name }]);
    const defaults = { provider: 'copilot', model: `mock/${id}`, effort: '', context_size: 'default', mode: 'safe' };
    await uam.api('PATCH', '/api/settings', { task_defaults: defaults });
    const saved = async () => (await readSettings(uam)).task_defaults;
    const sent: unknown[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().endsWith('/api/settings') && r.postDataJSON()?.task_defaults)
        sent.push(r.postDataJSON().task_defaults);
    });

    await openSettings(page, 'New threads');
    const threads = page.getByRole('region', { name: 'New threads' });
    const pick = threads.getByRole('combobox', { name: 'Model', exact: true });
    await expect(pick.locator('option:checked')).toHaveText(name);
    await expect(pick.getByRole('option', { name, exact: true })).toBeEnabled();

    await openSettings(page, 'Models');
    const show = showSwitch(page, name);
    await switchTarget(show).click();
    await expect.poll(() => hidden(uam)).toEqual([`mock/${id}`]);

    // The page shows a fallback for the hidden default and says so; the approval mode is the only change saved.
    await openSettings(page, 'New threads');
    await expect(pick.getByRole('option', { name, exact: true })).toHaveCount(0);
    await expect(pick.locator('option:checked')).not.toHaveText(name);
    await expect(threads.getByText(`You hid your default model, ${name}`)).toBeVisible();
    await threads.getByRole('radio', { name: 'Allow all' }).click();
    await expect.poll(saved).toEqual({ ...defaults, mode: 'yolo' });
    expect(sent).toEqual([{ ...defaults, mode: 'yolo' }]);
  } finally {
    await showAll(uam);
    await restore();
  }
});

test('Prices: a model without a price has no cost in Usage, and Models says that it has none; saved input and output prices give its usage an estimated cost', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await keepSettings(uam, ['custom_models']);
  const quiet = await quietBackground(uam);
  try {
    const id = `price-${tag()}`;
    const name = `Price ${id}`;
    await addMockModels(uam, [{ model_id: id, display_name: name }]);
    model.on({ userMessage: 'spend some tokens', model: id }, withUsage('Tokens spent.', 1234, 66));

    await openHome(page);
    await newThread(page, project);
    await pickModel(page, name);
    await send(page, 'spend some tokens');
    await expect(conversation(page).getByText('Tokens spent.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();

    const usage = usageWindow(page);
    // The model's row: its cost, its tokens and their split in full.
    const costLine = async (cost: string | null) => {
      await page
        .getByRole('region', { name: 'Threads' })
        .getByRole('button', { name: /^Usage/ })
        .click();
      const row = usage.getByRole('list', { name: 'Model usage' }).getByRole('listitem').filter({ hasText: name });
      await expect(
        row.getByRole('img', { name: `${name} token split: Input 1,234, Output 66, Cache 0` }),
      ).toBeVisible();
      await expect(row.getByTitle('1,300 tokens')).toBeVisible();
      if (cost) await expect(row).toContainText(`${cost} · `);
      else await expect(row).not.toContainText(/\$|No price/);
      await usage.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(usage).toBeHidden();
    };
    await costLine(null);

    await openSettings(page, 'Models');
    const price = (words: string) => page.getByRole('button', { name: `Price of ${name}: ${words}`, exact: true });
    const form = page.getByRole('form', { name: `Prices of ${name}` });
    const input = form.getByRole('spinbutton', { name: 'Input', exact: true });
    const output = form.getByRole('spinbutton', { name: 'Output', exact: true });
    const saved = async () =>
      ((await readSettings(uam)).token_prices as Record<string, Record<string, unknown>> | undefined)?.copilot?.[
        `mock/${id}`
      ];
    await price('No price').click();
    await expect(form.getByText('No price yet.')).toBeVisible();
    expect(await explained(page, 'these prices', form)).toBe(
      'For the estimates in Usage only. Input and output are necessary for an estimate.',
    );
    const save = form.getByRole('button', { name: 'Save prices' });
    await expect(save).toBeDisabled();
    await input.fill('1000');
    await expect(save).toBeDisabled();
    await output.fill('2000');
    await save.click();
    await expect.poll(saved).toEqual({ input: 1000, output: 2000 });
    // The row has the price now, and its form reads it back.
    await price('1,000.00 in, 2,000.00 out').click();
    await expect(form.getByText('These prices are yours.')).toBeVisible();
    await expect(input).toHaveValue('1000');
    await expect(output).toHaveValue('2000');

    // 1,234 input tokens at $1,000 and 66 output tokens at $2,000 per million.
    await closeSettings(page);
    await costLine('$1.37');

    // The form is open as it was.
    await openSettings(page, 'Models');
    await form.getByRole('button', { name: 'Remove my prices' }).click();
    await expect.poll(saved).toBeUndefined();
    await expect(price('No price')).toBeVisible();
    await closeSettings(page);
    await costLine(null);
    expect(model.served()).toHaveLength(1);
  } finally {
    await uam.api('PATCH', '/api/settings', { token_prices: {} });
    await quiet();
    await restore();
  }
});
