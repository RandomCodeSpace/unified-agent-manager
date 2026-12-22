// The composer's toolbar at narrowing widths (lib/toolbarFold, Composer.tsx).
import { conversation, expect, startThread, test, threadState } from './harness';

test('the toolbar folds its labels as the window narrows, never overflows, and moves pickers into More on a phone', async ({
  page,
  project,
  model,
}) => {
  model.reply('fold check', 'Folding reply.');
  await page.setViewportSize({ width: 1920, height: 900 });
  await startThread(page, project, 'fold check');
  await expect(conversation(page).getByText('Folding reply.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Message' }) });
  const attach = form.getByRole('button', { name: /^Attach files/ });
  const modelButton = form.getByRole('button', { name: 'Model: Mock' });
  const run = form.getByRole('button', { name: /^Permissions and execution:/ });
  const more = form.getByRole('button', { name: 'More settings: effort, context, permissions and execution' });
  const sendButton = form.getByRole('button', { name: 'Send', exact: true });
  // Polled: the toolbar refolds after a resize, so a single read can land before it settles.
  const fits = async () => {
    await expect.poll(() => form.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const b of [attach, modelButton, sendButton]) await expect(b).toBeInViewport({ ratio: 1 });
  };

  // The time split lives in Tools > Usage, not on the row.
  await expect(form.getByRole('button', { name: /^Time in this Thread/ })).toHaveCount(0);
  await expect(run).toHaveText('Safe · Interactive', { useInnerText: true });
  await expect(modelButton).toHaveText('Mock', { useInnerText: true });
  await expect(more).toBeHidden();
  await fits();

  // The execution word goes first, both beside reserved details and in a narrow window.
  for (const width of [1400, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(run).toHaveText('Safe', { useInnerText: true });
    await expect(modelButton).toHaveText('Mock', { useInnerText: true });
    await expect(more).toBeHidden();
    await fits();
  }

  // A phone puts the pickers in More and the model in a bottom sheet.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(run).toBeHidden();
  await expect(more).toBeVisible();
  await fits();
  await more.click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('Safe');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await modelButton.click();
  const sheet = page.getByRole('dialog', { name: 'Model' });
  await expect(sheet.getByRole('radio', { name: 'Mock' })).toBeChecked();
  const box = await sheet.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(844 - 1);
  expect(box!.width).toBeGreaterThanOrEqual(390 - 16);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();

  // A narrower phone still fits, Send on the pickers' row (owner, 2026-11-18).
  await page.setViewportSize({ width: 340, height: 844 });
  await fits();
  const mid = async (l: typeof attach) => {
    const b = (await l.boundingBox())!;
    return b.y + b.height / 2;
  };
  expect(Math.abs((await mid(sendButton)) - (await mid(attach)))).toBeLessThan(4);
});
