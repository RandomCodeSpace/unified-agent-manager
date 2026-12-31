// Back on a phone: it closes the top sheet first, and a sheet closed any other way leaves no press behind. Home, the
// list of threads, is a step of its own.
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  conversation,
  expect,
  newThread,
  openHome,
  send,
  startThread,
  test,
  threadState,
  rowName,
  freshTap,
  homeButton,
  openProjects,
  openSearch,
  threadList,
} from './harness';
import { modelButton, modelMenu } from './composer-helpers';
import { changeList, changeRow, startYoloThread } from './workspace-helpers';

test('on a phone Back goes from Home to the Thread before it, closes a sheet there first, and one closed otherwise costs no press', async ({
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

  // On a desktop the search is no step of the history, and Esc goes back to the Thread.
  const steps = () => desktop.evaluate(() => history.length);
  const before = await steps();
  await openSearch(desktop);
  expect(await steps()).toBe(before);
  await desktop.keyboard.press('Escape');
  await expect(conversation(desktop).getByText('Back beta reply.')).toBeVisible();
  expect(desktop.url()).toBe(beta);

  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const page = await context.newPage();
    await openHome(page);
    const list = threadList(page);
    const row = (name: string) => list.getByRole('button', { name: rowName({ title: name }) });
    const goHome = async () => {
      await freshTap();
      await homeButton(page).tap();
      await expect(list).toBeVisible();
      await onEntry(page, 0);
    };
    const reads = async (url: string, reply: string) => {
      await expect(page).toHaveURL(url);
      await expect(conversation(page).getByText(reply)).toBeVisible();
      await expect(list).toHaveCount(0);
      await onEntry(page, 0);
    };
    const onAlpha = () => reads(alpha, 'Back alpha reply.');
    const onBeta = () => reads(beta, 'Back beta reply.');

    // Home is a step between two Threads.
    await row('Back alpha').tap();
    await onAlpha();
    await goHome();
    await row('Back beta').tap();
    await onBeta();
    await page.goBack();
    await expect(list).toBeVisible();
    await page.goBack();
    await onAlpha();
    await page.goForward();
    await expect(list).toBeVisible();
    await page.goForward();
    await onBeta();

    // The menu of the projects is a sheet: Back closes it and stays on Home; the next one leaves Home.
    await goHome();
    const projects = await openProjects(page);
    await onEntry(page, 1);
    await page.goBack();
    await expect(projects).toBeHidden();
    await expect(list).toBeVisible();
    await page.goBack();
    await onBeta();

    // Closed by Esc or by a tap outside, it leaves nothing for Back to land on.
    for (const close of [() => page.keyboard.press('Escape'), () => page.touchscreen.tap(195, 20)]) {
      await goHome();
      await openProjects(page);
      await onEntry(page, 1);
      await close();
      await expect(projects).toBeHidden();
      await onEntry(page, 0);
      await page.goBack();
      await onBeta();
    }

    // A hit of the search opens its Thread, and one Back returns to the list.
    await goHome();
    await list.getByRole('searchbox', { name: 'Search threads' }).fill('Back alpha');
    await row('Back alpha').tap();
    await onAlpha();
    await page.goBack();
    await expect(list).toBeVisible();
    await page.goBack();
    await onBeta();

    // Another Thread's address while a sheet is open (a notification) shows it; one Back returns to Home.
    await goHome();
    await openProjects(page);
    await page.evaluate((hash) => (location.hash = hash), new URL(alpha).hash);
    await onAlpha();
    await page.goBack();
    await expect(list).toBeVisible();

    // A reload closes the sheet, and its entry goes too.
    await onEntry(page, 0);
    await freshTap();
    await openProjects(page);
    await page.reload();
    await expect(list).toBeVisible();
    await onEntry(page, 0);
    await page.goBack();
    await onBeta();
  } finally {
    await context.close();
  }
});

test('on a phone Back closes an open menu, and goes from a chosen file or a Settings page to its list, before it leaves the view', async ({
  browser,
  page: desktop,
  uam,
  project,
  model,
  workdir,
}) => {
  const write = (name: string) => ({
    id: `call_${name}`,
    name: 'create',
    arguments: { path: path.join(workdir, `${name}.txt`), file_text: `${name}\n` },
  });
  model.toolRound('write two files', [write('one'), write('two')], 'Both are written.');
  const thread = await startYoloThread(desktop, project, 'write two files');
  await expect(conversation(desktop).getByText('Both are written.')).toBeVisible();
  await expect(threadState(desktop, 'Finished')).toBeVisible();

  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const page = await context.newPage();
    await openHome(page);
    await page.evaluate((hash) => (location.hash = hash), new URL(thread).hash);
    await expect(conversation(page).getByText('Both are written.')).toBeVisible();
    const inThread = async () => {
      await expect(page).toHaveURL(thread);
      await onEntry(page, 0);
    };

    for (const [button, open] of [
      [modelButton(page), modelMenu(page)],
      [page.getByRole('button', { name: 'Thread actions' }), page.getByRole('menu')],
    ]) {
      await button.tap();
      await expect(open).toBeVisible();
      await onEntry(page, 1);
      await page.goBack();
      await expect(open).toBeHidden();
      await inThread();
    }

    // The panel is one step; its list of files is one more.
    const openList = async () => {
      await page.getByRole('button', { name: 'Thread actions' }).tap();
      await page.getByRole('menuitem', { name: /^Changes/ }).tap();
      await expect(sheet.getByRole('group', { name: 'one.txt', exact: true })).toBeVisible();
      await onEntry(page, 1);
    };
    const sheet = page.getByRole('dialog', { name: 'Changes' });
    await openList();
    await page.goBack();
    await expect(sheet).toBeHidden();
    await inThread();
    await openList();
    const list = await changeList(sheet);
    await onEntry(page, 2);
    await page.goBack();
    await expect(list).toBeHidden();
    await expect(sheet.getByRole('group', { name: 'one.txt', exact: true })).toBeVisible();
    await onEntry(page, 1);
    // A file that is chosen there leads to its lines, and leaves no step behind.
    await changeList(sheet);
    await changeRow(sheet, 'two.txt').tap();
    await expect(sheet.getByRole('group', { name: 'two.txt', exact: true })).toBeInViewport();
    await onEntry(page, 1);
    await page.goBack();
    await expect(sheet).toBeHidden();
    await inThread();

    await page.evaluate(() => (location.hash = '#settings'));
    const pages = page.getByRole('navigation', { name: 'Settings sections' });
    await pages.getByRole('button', { name: /^Conversation/ }).tap();
    await expect(page.getByRole('button', { name: 'All settings' })).toBeVisible();
    await onEntry(page, 1);
    await page.goBack();
    await expect(pages.getByRole('button', { name: /^Conversation/ })).toBeFocused();
    await expect(page).toHaveURL(/#settings$/);
    await onEntry(page, 0);
    await page.goBack();
    await inThread();
  } finally {
    await context.close();
  }
});

/** Waits until the page is on the history entry of its `sheets`th open sheet (0: the view's own). */
const onEntry = (page: Page, sheets: number) =>
  expect
    .poll(() => page.evaluate(() => (history.state as { ndPopups?: { depth: number } } | null)?.ndPopups?.depth ?? 0))
    .toBe(sheets);
