import { sealedSettings } from './state';
// Service settings: saved at once, still there after a reload, refused with the reason.
import fs from 'node:fs';
import path from 'node:path';
import { modelButton, permits, works, pickModel } from './composer-helpers';
import { switchTarget, conversation, expect, newThread, openHome, send, test, threadState } from './harness';
import { answers, closeSettings, keepSettings, openSettings, readSettings } from './settings-helpers';

test('Conversation, New threads, Background AI and Features settings are saved and still there after a reload', async ({
  page,
  uam,
}) => {
  const restore = await keepSettings(uam, [
    'send_default',
    'suggest_replies',
    'thread_messages',
    'compact_threshold',
    'utility_daily_limit',
  ]);
  try {
    const composer = page.getByRole('region', { name: 'Conversation' });
    const threshold = page.getByRole('combobox', { name: 'Compact the conversation when its context reaches' });
    const limit = page.getByRole('spinbutton', { name: 'Daily limit' });
    const messaging = page.getByRole('switch', { name: 'Thread messaging' });

    await openSettings(page, 'Conversation');
    await composer.getByRole('radio', { name: 'After this turn' }).click();
    await expect(composer.getByRole('radio', { name: 'After this turn' })).toBeChecked();
    await switchTarget(composer.getByRole('switch', { name: 'Suggest replies' })).click();
    await expect(composer.getByRole('switch', { name: 'Suggest replies' })).not.toBeChecked();
    await openSettings(page, 'Features');
    await expect(messaging).toBeChecked();
    await switchTarget(messaging).click();
    await expect(messaging).not.toBeChecked();

    await openSettings(page, 'New threads');
    await threshold.selectOption({ label: '60%' });
    await expect(threshold.locator('option:checked')).toHaveText('60%');

    await openSettings(page, 'Background AI');
    await limit.fill('50');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(/^\d+ of 50 calls today$/)).toBeVisible();

    await expect
      .poll(() => readSettings(uam))
      .toMatchObject({
        send_default: 'queue',
        suggest_replies: false,
        thread_messages: false,
        compact_threshold: 60,
        utility_daily_limit: 50,
      });

    await page.reload();
    await openSettings(page, 'Conversation');
    await expect(composer.getByRole('radio', { name: 'After this turn' })).toBeChecked();
    await expect(composer.getByRole('switch', { name: 'Suggest replies' })).not.toBeChecked();
    await openSettings(page, 'Features');
    await expect(messaging).not.toBeChecked();
    await openSettings(page, 'New threads');
    await expect(threshold.locator('option:checked')).toHaveText('60%');
    await openSettings(page, 'Background AI');
    await expect(limit).toHaveValue('50');

    // 80% is the default: choosing it again stores nothing.
    await openSettings(page, 'New threads');
    await threshold.selectOption({ label: '80% (default)' });
    await expect(threshold.locator('option:checked')).toHaveText('80% (default)');
    await expect.poll(async () => 'compact_threshold' in (await readSettings(uam))).toBe(false);
  } finally {
    await restore();
  }
});

test('New threads defaults (model and Yolo) are what the next new Thread starts with, after a reload', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await keepSettings(uam, ['task_defaults', 'custom_models']);
  try {
    const mock = (await readSettings(uam)).custom_models!.find((m) => m.model_id === 'mock-1')!;
    // A second model of the mock's provider; the saved key stays with the provider.
    await uam.api('PATCH', '/api/settings', {
      custom_models: [
        ...(await readSettings(uam)).custom_models!.map(({ key_present: _, ...m }) => m),
        { name: mock.name, display_name: 'Mock Two', base_url: mock.base_url, model_id: 'mock-2', api_key_env: '' },
      ],
    });
    model.on(
      { userMessage: 'run on the default model', model: 'mock-2' },
      { content: 'Reply from the default model.' },
    );

    await openSettings(page, 'New threads');
    const threads = page.getByRole('region', { name: 'New threads' });
    const modelField = threads.getByRole('combobox', { name: 'Model', exact: true });
    await modelField.selectOption({ label: 'Mock Two' });
    await expect(modelField.locator('option:checked')).toHaveText('Mock Two');
    await threads.getByRole('radiogroup', { name: 'Approval mode' }).getByRole('radio', { name: 'Allow all' }).click();
    await expect(threads.getByRole('radio', { name: 'Allow all' })).toBeChecked();
    await expect
      .poll(async () => (await readSettings(uam)).task_defaults)
      .toMatchObject({ provider: 'copilot', model: 'mock/mock-2', mode: 'yolo' });

    await page.reload();
    await openHome(page);
    await newThread(page, project);
    await expect(modelButton(page)).toHaveAccessibleName(works('Mock Two'));
    await expect(modelButton(page)).toHaveAccessibleName(permits('Allow all'));
    await send(page, 'run on the default model');
    await expect(conversation(page).getByText('Reply from the default model.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(model.served().map((s) => s.request.model)).toEqual(['mock-2']);
  } finally {
    await restore();
  }
});

// The pack runs signed out on the mock, so the gpt-6-luna reviewer is never
// offered and the reason says to sign in: an Assisted default opens a new
// Thread in Safe, never Allow all.
test('an Assisted New threads default opens a new Thread in Safe with the reason while the reviewer model is not offered', async ({
  page,
  uam,
  project,
}) => {
  const restore = await keepSettings(uam, ['task_defaults']);
  try {
    // Not offered while it cannot run.
    await openSettings(page, 'New threads');
    const threads = page.getByRole('region', { name: 'New threads' });
    const modes = threads.getByRole('radiogroup', { name: 'Approval mode' });
    await expect(modes.getByRole('radio', { name: 'Allow all' })).toBeEnabled();
    await expect(modes.getByRole('radio', { name: 'Assisted' })).toHaveCount(0);

    // A default saved while it could run stays, says why, and starts new Threads in Safe.
    const saved = (await readSettings(uam)).task_defaults;
    const defaults = saved?.provider
      ? saved
      : { provider: 'copilot', model: 'mock/mock-1', effort: '', context_size: 'default' };
    await uam.api('PATCH', '/api/settings', { task_defaults: { ...defaults, mode: 'assisted' } });
    await page.reload();
    await openSettings(page, 'New threads');
    await expect(modes.getByRole('radio', { name: 'Assisted' })).toBeChecked();
    await expect(
      threads.getByText(
        'Assisted is not available now (GitHub Copilot is signed out; sign in to use the gpt-6-luna reviewer model): new threads start in Safe until it is offered.',
      ),
    ).toBeVisible();

    await page.reload();
    await openHome(page);
    await newThread(page, project);
    await expect(modelButton(page)).toHaveAccessibleName(permits('Safe'));
    await expect(
      page.getByText(
        'Assisted is unavailable (GitHub Copilot is signed out; sign in to use the gpt-6-luna reviewer model), so this thread starts in Safe.',
      ),
    ).toBeVisible();
  } finally {
    await restore();
  }
});

test('a typed API key is never shown or returned again, is not stored in plain text, and an edit with the key left blank keeps it', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await keepSettings(uam, ['custom_models']);
  try {
    const name = `key${Math.random().toString(36).slice(2, 8)}`;
    const key = `typed-key-${Math.random().toString(36).slice(2, 10)}`;
    model.on({ userMessage: 'answer with the kept key', model: 'keyed-1' }, { content: 'Answered with the kept key.' });
    await openSettings(page, 'Models');
    const section = page.getByRole('region', { name: 'Models' });
    await section.getByRole('button', { name: 'Add provider' }).click();
    const added = section.getByRole('form', { name: 'Add a provider' });
    await added.getByRole('textbox', { name: 'Provider name' }).fill(name);
    await added.getByRole('textbox', { name: 'Base URL' }).fill(`${uam.mock.url}/v1`);
    await added.getByRole('textbox', { name: 'API key' }).fill(key);
    await added.getByRole('textbox', { name: 'An ID that the endpoint does not list' }).fill('keyed-1');
    await added.getByRole('button', { name: 'Add an ID' }).click();
    await added.getByRole('button', { name: 'Save provider' }).click();
    await expect(added).toBeHidden();
    const saved = section.getByRole('group', { name });
    await expect(saved.getByText(/, key saved$/)).toBeVisible();

    const entry = (await readSettings(uam)).custom_models!.find((m) => m.name === name)!;
    expect(entry).toMatchObject({ model_id: 'keyed-1', key_present: true });
    expect(entry).not.toHaveProperty('api_key');
    const config = path.join(uam.home, '..', 'config');
    expect(sealedSettings(config)).not.toContain(key);
    expect(fs.statSync(path.join(config, 'byom.key')).mode & 0o777).toBe(0o600);

    await section.getByRole('button', { name: `Edit ${name}` }).click();
    const edit = section.getByRole('form', { name: `Edit ${name}` });
    await expect(edit.getByRole('textbox', { name: 'API key' })).toHaveValue('');
    await expect(edit.getByText('Empty keeps the saved key.')).toBeVisible();
    await edit.getByRole('button', { name: 'Save provider' }).click();
    await expect(edit).toBeHidden();
    await expect(saved.getByText(/, key saved$/)).toBeVisible();

    await closeSettings(page);
    await newThread(page, project);
    await pickModel(page, 'keyed-1', name);
    await send(page, 'answer with the kept key');
    await expect(conversation(page).getByText('Answered with the kept key.')).toBeVisible();
    // aimock's journal redacts the Authorization header, so the key itself is not compared.
    expect(model.served().map((s) => s.request.model)).toEqual(['keyed-1']);
  } finally {
    await restore();
  }
});

test('Load models says why the endpoint failed, and a provider the service refuses is not saved', async ({
  page,
  uam,
}) => {
  const restore = await keepSettings(uam, ['custom_models']);
  try {
    await openSettings(page, 'Models');
    const section = page.getByRole('region', { name: 'Models' });
    await section.getByRole('button', { name: 'Add provider' }).click();
    const form = section.getByRole('form', { name: 'Add a provider' });
    await form.getByRole('textbox', { name: 'Provider name' }).fill('bad name');
    // aimock serves no models list under this path.
    await form.getByRole('textbox', { name: 'Base URL' }).fill(`${uam.mock.url}/missing`);
    await form.getByRole('textbox', { name: 'API key' }).fill('ui-key');
    await form.getByRole('button', { name: 'Load models' }).click();
    await expect(form.getByRole('alert')).toHaveText(/^Could not load the models: .*404/);
    await expect(form.getByRole('group', { name: 'Models to offer' })).toBeHidden();

    await form.getByRole('textbox', { name: 'An ID that the endpoint does not list' }).fill('typed-1');
    await form.getByRole('button', { name: 'Add an ID' }).click();
    await form.getByRole('button', { name: 'Save provider' }).click();
    await expect(answers(page).filter({ hasText: 'provider name must be' })).toContainText(
      "Not saved. provider name must be 1 to 64 letters, digits, '.', '_' or '-', starting with a letter or digit",
    );
    await expect(form).toBeVisible();
    expect((await readSettings(uam)).custom_models!.map((m) => m.name)).not.toContain('bad name');
    await page.reload();
    await openSettings(page, 'Models');
    await expect(section.getByRole('group', { name: 'mock' })).toBeVisible();
    await expect(section.getByRole('group', { name: 'bad name' })).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('a long list scrolls below the settings of its page, which stay in view; on a phone the page scrolls as one', async ({
  page,
  uam,
}) => {
  try {
    const output_styles = Array.from({ length: 18 }, (_, i) => ({ name: `Style ${i + 1}`, text: 'Be brief.' }));
    await uam.api('PATCH', '/api/settings', { output_styles });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openSettings(page, 'New threads');
    const area = page.getByRole('region', { name: 'New threads' });
    const setting = area.getByText('Approval mode');
    const last = area.getByRole('button', { name: 'Edit Style 18' });
    const top = async () => (await setting.boundingBox())!.y;
    await expect(last).not.toBeInViewport();
    const before = await top();
    // The model stands beside the approval mode, not below it.
    expect(Math.abs((await area.getByText('Model', { exact: true }).boundingBox())!.y - before)).toBeLessThan(6);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await top()).toBe(before);
    await expect(area.getByRole('button', { name: 'Add style' })).toBeInViewport({ ratio: 1 });

    await page.setViewportSize({ width: 390, height: 800 });
    await last.scrollIntoViewIfNeeded();
    await expect(setting).not.toBeInViewport();
  } finally {
    await uam.api('PATCH', '/api/settings', { output_styles: [] });
  }
});
