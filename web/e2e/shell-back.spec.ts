// Back on a phone: it closes the top sheet or drawer first, and a sheet closed any other way leaves no press behind.
import type { Page } from '@playwright/test';
import { conversation, expect, newThread, openHome, send, startThread, test, rowName } from './harness';

test('on a phone Back closes the top sheet before it leaves the Thread, and one closed otherwise costs no press', async ({
  browser,
  page: desktop,
  uam,
  project,
  model,
}) => {
  model.reply('back alpha prompt', 'Back alpha reply.').title('back alpha prompt', 'Back alpha');
  model.reply('back beta prompt', 'Back beta reply.').title('back beta prompt', 'Back beta');
  const alpha = await startThread(desktop, project, 'back alpha prompt');
  await expect(conversation(desktop).getByText('Back alpha reply.')).toBeVisible();
  await newThread(desktop, project);
  await send(desktop, 'back beta prompt');
  await expect(conversation(desktop).getByText('Back beta reply.')).toBeVisible();
  const beta = desktop.url();

  // On a desktop a dialog is no step of the history.
  const steps = () => desktop.evaluate(() => history.length);
  const before = await steps();
  await desktop.getByRole('button', { name: 'Search threads', exact: true }).click();
  await expect(desktop.getByRole('dialog', { name: 'Search threads' })).toBeVisible();
  expect(await steps()).toBe(before);

  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const page = await context.newPage();
    await openHome(page);
    const drawer = page.getByRole('dialog', { name: 'Threads' });
    const row = (name: string) =>
      drawer.getByRole('list', { name: 'Unsettled threads' }).getByRole('button', { name: rowName({ title: name }) });
    const openDrawer = async () => {
      await page.getByRole('button', { name: /^Show sidebar/ }).tap();
      await expect(drawer).toBeVisible();
      await onEntry(page, 1);
    };
    const reads = async (url: string, reply: string) => {
      await expect(page).toHaveURL(url);
      await expect(conversation(page).getByText(reply)).toBeVisible();
      await expect(drawer).toBeHidden();
      await onEntry(page, 0);
    };
    const onAlpha = () => reads(alpha, 'Back alpha reply.');
    const onBeta = () => reads(beta, 'Back beta reply.');

    // A choice in the drawer: Back returns to the Thread before it.
    await openDrawer();
    await row('Back alpha').tap();
    await onAlpha();
    await openDrawer();
    await row('Back beta').tap();
    await onBeta();
    await page.goBack();
    await onAlpha();
    await page.goForward();
    await onBeta();

    // Back closes the drawer and stays; the next one leaves the Thread.
    await openDrawer();
    await page.goBack();
    await onBeta();
    await page.goBack();
    await onAlpha();
    await page.goForward();
    await onBeta();

    // Closed by Esc, by a tap outside or by its button, the drawer leaves nothing for Back to land on.
    const closings = [
      () => page.keyboard.press('Escape'),
      () => page.touchscreen.tap(380, 420),
      () => drawer.getByRole('button', { name: /^Hide sidebar/ }).tap(),
    ];
    for (const close of closings) {
      await openDrawer();
      await close();
      await onBeta();
      await page.goBack();
      await onAlpha();
      await page.goForward();
      await onBeta();
    }

    // Two sheets, one over the other: each Back closes one.
    await openDrawer();
    await drawer.getByRole('button', { name: 'Search threads' }).tap();
    const search = page.getByRole('dialog', { name: 'Search threads' });
    await expect(search).toBeVisible();
    await onEntry(page, 2);
    await page.goBack();
    await expect(search).toBeHidden();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await onBeta();

    // A choice in the upper one closes both.
    await openDrawer();
    await drawer.getByRole('button', { name: 'Search threads' }).tap();
    await search.getByRole('searchbox', { name: 'Search threads' }).fill('Back alpha');
    await search.getByRole('button', { name: rowName({ title: 'Back alpha' }) }).tap();
    await expect(search).toBeHidden();
    await onAlpha();
    await page.goBack();
    await onBeta();

    // Another Thread's address while the drawer is open (a notification) shows it; one Back returns.
    await openDrawer();
    await page.evaluate((hash) => (location.hash = hash), new URL(alpha).hash);
    await onAlpha();
    await page.goBack();
    await onBeta();

    // A reload closes the drawer, and its entry goes too.
    await openDrawer();
    await page.reload();
    await onBeta();
    await page.goBack();
    await onAlpha();
  } finally {
    await context.close();
  }
});

/** Waits until the page is on the history entry of its `sheets`th open sheet (0: the view's own). */
const onEntry = (page: Page, sheets: number) =>
  expect.poll(() => page.evaluate(() => (history.state as { sheets?: number } | null)?.sheets ?? 0)).toBe(sheets);
