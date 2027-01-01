// The composer's control row at narrowing widths (Composer.tsx, composer/ComposerToolbar.tsx).
import { closeModels, modelButton, modelMenu, openModels, permits } from './composer-helpers';
import { conversation, expect, startThread, test, threadState, toPhone } from './harness';

test('the row keeps its controls in their places as the window narrows, and never overflows', async ({
  page,
  project,
  model,
}) => {
  model.reply('row check', 'Row reply.');
  await page.setViewportSize({ width: 1920, height: 900 });
  await startThread(page, project, 'row check');
  await expect(conversation(page).getByText('Row reply.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Message' }) });
  const attach = form.getByRole('button', { name: /^Attach files/ });
  const button = modelButton(form);
  const sendButton = form.getByRole('button', { name: 'Send', exact: true });
  const fits = async () => {
    await expect.poll(() => form.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const b of [attach, button, sendButton]) await expect(b).toBeInViewport({ ratio: 1 });
  };
  const mid = async (l: typeof attach) => {
    const b = (await l.boundingBox())!;
    return b.y + b.height / 2;
  };

  // The time split lives in Tools > Usage, and the background shells and the More menu are gone from the row.
  await expect(form.getByRole('button', { name: /^Time in this thread/ })).toHaveCount(0);
  await expect(form.getByRole('button', { name: /^Background tasks/ })).toHaveCount(0);
  await expect(form.getByRole('button', { name: /^More settings/ })).toHaveCount(0);
  // Its name in words, and the permission as a mark on the logo.
  await expect(button.locator('.nd-choice-button-words')).toHaveText('Mock');
  await expect(button.locator('.nd-marked-mark')).toHaveCount(1);
  await expect(button).toHaveAccessibleName(permits('Safe'));
  await fits();

  for (const width of [1400, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await fits();
    expect(Math.abs((await mid(sendButton)) - (await mid(attach)))).toBeLessThan(4);
  }

  // A phone keeps the button.
  await toPhone(page);
  await fits();
  for (const b of [attach, button, sendButton]) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(28);
  await openModels(page);
  // In the sheet of a phone a model is a button, with its efforts below it.
  await expect(modelMenu(page).getByRole('button', { name: 'Mock', pressed: true })).toBeVisible();
  await expect(modelMenu(page).getByRole('radio', { name: 'Safe' })).toBeChecked();
  await expect(modelMenu(page)).toBeInViewport({ ratio: 1 });
  await closeModels(page);

  // A narrower phone still fits, Send on the same row as Attach.
  await page.setViewportSize({ width: 340, height: 844 });
  await fits();
  expect(Math.abs((await mid(sendButton)) - (await mid(attach)))).toBeLessThan(4);
});

test('the permissions, each with its shield, and Autopilot share the last line of the model menu', async ({
  page,
  project,
  model,
  uam,
}) => {
  await uam.api('PATCH', '/api/settings', { autopilot: true });
  model.reply('menu line', 'Menu reply.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await startThread(page, project, 'menu line');
  await expect(conversation(page).getByText('Menu reply.')).toBeVisible();
  await openModels(page);
  const menu = modelMenu(page);
  const permissions = menu.getByRole('radiogroup', { name: 'Permissions' });
  const autopilot = menu.getByRole('switch', { name: 'Autopilot' });
  await expect(autopilot).toBeEnabled();
  const mid = async (part: typeof permissions) => {
    const box = (await part.boundingBox())!;
    return box.y + box.height / 2;
  };
  expect(Math.abs((await mid(permissions)) - (await mid(autopilot)))).toBeLessThan(4);
  // Their name is only for a screen reader.
  expect((await menu.getByText('Permissions', { exact: true }).boundingBox())!.width).toBeLessThanOrEqual(1);
  await expect(menu.getByRole('button', { name: 'About Permissions' })).toBeVisible();
  for (const mode of await permissions.locator('label').all()) await expect(mode.locator('svg')).toBeVisible();
});
