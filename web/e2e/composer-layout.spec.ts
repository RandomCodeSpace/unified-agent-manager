// The composer's control row at narrowing widths (Composer.tsx, composer/ComposerToolbar.tsx).
import { conversation, expect, startThread, test, threadState } from './harness';

test('the row keeps its controls in their places as the window narrows, never overflows, and shortens the settings chip on a phone', async ({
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
  const modelButton = form.getByRole('button', { name: 'Model: Mock' });
  const settings = form.getByRole('button', { name: /^Settings:/ });
  const sendButton = form.getByRole('button', { name: 'Send', exact: true });
  const fits = async () => {
    await expect.poll(() => form.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const b of [attach, modelButton, settings, sendButton]) await expect(b).toBeInViewport({ ratio: 1 });
  };
  const mid = async (l: typeof attach) => {
    const b = (await l.boundingBox())!;
    return b.y + b.height / 2;
  };

  // The time split lives in Tools > Usage, and the background shells and the More menu are gone from the row.
  await expect(form.getByRole('button', { name: /^Time in this Thread/ })).toHaveCount(0);
  await expect(form.getByRole('button', { name: /^Background tasks/ })).toHaveCount(0);
  await expect(form.getByRole('button', { name: /^More settings/ })).toHaveCount(0);
  await expect(modelButton).toHaveText('Mock', { useInnerText: true });
  await expect(settings).toHaveText(/Safe/, { useInnerText: true });
  await fits();

  for (const width of [1400, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(settings).toHaveText(/Safe/, { useInnerText: true });
    await fits();
    expect(Math.abs((await mid(sendButton)) - (await mid(attach)))).toBeLessThan(4);
  }

  // A phone keeps the chip, shortened: with nothing risky to say it reads "…", and its menu holds the settings.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(settings).not.toHaveText(/Safe/, { useInnerText: true });
  await fits();
  for (const b of [attach, modelButton, settings, sendButton])
    expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(28);
  await settings.click();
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

  // A narrower phone still fits, Send on the same row as Attach.
  await page.setViewportSize({ width: 340, height: 844 });
  await fits();
  expect(Math.abs((await mid(sendButton)) - (await mid(attach)))).toBeLessThan(4);
});
