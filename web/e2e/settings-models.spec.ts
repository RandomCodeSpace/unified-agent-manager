// Settings → Models: which models the menus offer, token prices, and a refused save.
import { type Page } from '@playwright/test';
import { switchTarget, conversation, expect, newThread, openHome, send, test, threadState } from './harness';
import {
  addMockModels,
  keepSettings,
  openSettings,
  pickModel,
  quietBackground,
  readSettings,
  tag,
  withUsage,
} from './settings-helpers';

type Api = { api: (method: string, route: string, body?: unknown) => Promise<unknown> };
type Meta = { providers: { name: string; models: { id: string }[] }[] };

/** Shows every Copilot model again. */
const showAll = (uam: Api) => uam.api('PATCH', '/api/settings', { hidden_models: { copilot: [] } });
const hidden = async (uam: Api) =>
  ((await readSettings(uam)).hidden_models as Record<string, string[]> | undefined)?.copilot ?? [];
const settingsError = (page: Page) =>
  page
    .getByRole('dialog', { name: 'Settings', exact: true })
    .getByRole('alert')
    .filter({ hasText: 'Could not save the setting:' });

test('a save the service refuses puts the old value back and says why', async ({ page, uam }) => {
  try {
    // The service keeps one model visible: with every other one hidden, hiding the mock is refused.
    const others = ((await uam.api('GET', '/api/meta')) as Meta).providers
      .find((p) => p.name === 'copilot')!
      .models.map((m) => m.id)
      .filter((id) => id !== 'mock/mock-1');
    await uam.api('PATCH', '/api/settings', { hidden_models: { copilot: others } });

    await openSettings(page, 'Models');
    const show = page
      .getByRole('group', { name: 'mock models' })
      .getByRole('switch', { name: 'Show Mock', exact: true });
    await expect(show).toBeChecked();
    await switchTarget(show).click();
    await expect(settingsError(page)).toHaveText(
      'Could not save the setting: at least one GitHub Copilot model must stay visible',
    );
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
    const show = page.getByRole('group', { name: 'mock models' }).getByRole('switch', { name: `Show ${name}` });
    await expect(show).toBeChecked();
    await switchTarget(show).click();
    await expect(show).not.toBeChecked();
    await expect.poll(() => hidden(uam)).toEqual([`mock/${id}`]);
    await page.reload();
    await openSettings(page, 'Models');
    await expect(show).not.toBeChecked();
    // The defaults for new Threads no longer offer it either.
    await openSettings(page, 'New threads');
    await page
      .getByRole('region', { name: 'New threads' })
      .getByRole('combobox', { name: 'Model', exact: true })
      .click();
    await expect(page.getByRole('option', { name: 'Mock', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.goto(thread);
    await expect(page.getByRole('button', { name: `Model: ${name}` })).toBeVisible();
    // The model menu says why no row of it is checked.
    const notice = page.getByRole('menuitem', { name: /^You hid this model/ });
    await page.getByRole('button', { name: `Model: ${name}` }).click();
    await expect(notice).toBeVisible();
    await page.keyboard.press('Escape');
    await send(page, 'after it is hidden');
    await expect(conversation(page).getByText('Answered while hidden.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(model.served().map((s) => s.request.model)).toEqual([id, id]);

    await newThread(page, project);
    await page.getByRole('button', { name: /^Model:/ }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(notice).toHaveCount(0);
    await expect(
      page
        .getByRole('menu')
        .getByRole('menuitemradio')
        .filter({ has: page.getByText('Mock', { exact: true }) }),
    ).toBeVisible();
    await expect(page.getByRole('menu').getByRole('menuitemradio', { name })).toHaveCount(0);
    // The menu's last row counts the models Settings hides and opens Settings on Models.
    await page.getByRole('menu').getByRole('menuitem', { name: '1 hidden model · Manage' }).click();
    await expect(
      page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Models', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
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
    const show = page.getByRole('group', { name: 'mock models' }).getByRole('switch', { name: `Show ${name}` });
    await switchTarget(show).click();
    await expect.poll(() => hidden(uam)).toEqual([`mock/${id}`]);

    // The page shows a fallback for the hidden default, as before; Mode is the only change saved.
    await openSettings(page, 'New threads');
    await expect(pick.getByRole('option', { name, exact: true })).toHaveCount(0);
    await expect(pick.locator('option:checked')).not.toHaveText(name);
    await threads.getByRole('combobox', { name: 'Mode', exact: true }).selectOption({ label: 'Allow all' });
    await expect.poll(saved).toEqual({ ...defaults, mode: 'yolo' });
    expect(sent).toEqual([{ ...defaults, mode: 'yolo' }]);
  } finally {
    await showAll(uam);
    await restore();
  }
});

test('Token costs: an unpriced model says so and has no cost; saved input and output prices give its usage an estimated cost', async ({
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

    const usage = page.getByRole('dialog', { name: 'Usage' });
    // The model's line in the popover's All models view: its cost, tokens and cache hit in full.
    const costLine = async (cost: string) => {
      await page
        .getByRole('region', { name: 'Threads' })
        .getByRole('button', { name: /^Usage/ })
        .click();
      await usage
        .getByRole('radiogroup', { name: 'Usage view' })
        .getByRole('radio', { name: /^All models/ })
        .click();
      await expect(
        usage.getByRole('img', { name: `${name} token split: Input 1,234; Output 66; Cache 0` }),
      ).toBeVisible();
      await expect(usage.getByTitle(`Estimated cost ${cost} in USD · 1,300 tokens`, { exact: false })).toBeVisible();
      await usage.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(usage).toBeHidden();
    };
    await costLine('—');

    await openSettings(page, 'Models');
    const costs = page.getByRole('region', { name: 'Token costs' });
    const pick = async () => {
      await costs.getByRole('combobox', { name: 'Model' }).click();
      await page.getByRole('option', { name: `copilot · mock/${id}` }).click();
    };
    await pick();
    await expect(costs.getByText('Unpriced. Add input and output prices to estimate cost.')).toBeVisible();
    const save = costs.getByRole('button', { name: 'Save token prices' });
    await expect(save).toBeDisabled();
    await costs.getByRole('spinbutton', { name: 'Input' }).fill('1000');
    await expect(save).toBeDisabled();
    await costs.getByRole('spinbutton', { name: 'Output' }).fill('2000');
    await save.click();
    await expect
      .poll(
        async () =>
          ((await readSettings(uam)).token_prices as Record<string, Record<string, unknown>> | undefined)?.copilot?.[
            `mock/${id}`
          ],
      )
      .toEqual({ input: 1000, output: 2000 });
    // Priced now, it is listed with the other priced models.
    await costs.getByRole('checkbox', { name: 'Show all models' }).check();
    await pick();
    await expect(costs.getByText('Manual prices', { exact: true })).toBeVisible();
    await expect(costs.getByRole('spinbutton', { name: 'Input' })).toHaveValue('1000');
    await expect(costs.getByRole('spinbutton', { name: 'Output' })).toHaveValue('2000');

    // 1,234 input tokens at $1,000 and 66 output tokens at $2,000 per million.
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await costLine('$1.37');

    await openSettings(page, 'Models');
    await costs.getByRole('checkbox', { name: 'Show all models' }).check();
    await pick();
    await costs.getByRole('button', { name: 'Remove override' }).click();
    await expect
      .poll(
        async () =>
          ((await readSettings(uam)).token_prices as Record<string, Record<string, unknown>> | undefined)?.copilot?.[
            `mock/${id}`
          ],
      )
      .toBeUndefined();
    await pick();
    await expect(costs.getByText('Unpriced. Add input and output prices to estimate cost.')).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await costLine('—');
    expect(model.served()).toHaveLength(1);
  } finally {
    await uam.api('PATCH', '/api/settings', { token_prices: {} });
    await quiet();
    await restore();
  }
});
