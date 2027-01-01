// What the page asks for before it shows, and a Thread opened before its code is there (web/packages/ui/src/App.tsx).
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import {
  conversation,
  expect,
  newThread,
  newThreadPage,
  openHome,
  send,
  startThread,
  test,
  threadList,
  threadState,
  type Model,
  type Project,
} from './harness';

/** The code of a Thread, open or new, and of the windows. Home and its search are there without it. */
const THREAD_CODE = /\/assets\/behindHome-[\w-]+\.js$/;

/** Holds that code back until `answer`; `asked` resolves when the page asks for it. */
async function hold(page: Page) {
  let ask = () => {};
  const asked = new Promise<void>((resolve) => (ask = resolve));
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(THREAD_CODE, async (route) => {
    ask();
    await answered;
    await route.continue();
  });
  return { asked, answer };
}

test('Home shows without the code of a Thread, which comes in once the page is idle', async ({ page }) => {
  const { asked, answer } = await hold(page);
  // Home is whole while the code is held back.
  await openHome(page);
  // Nobody opened a Thread: the page asked by itself.
  await asked;
  answer();
});

test('the page as it was built names all of its first load, under 270 KB of gzip and without the code of a Thread', async ({
  page,
}) => {
  const html = await (await page.request.get('/')).text();
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  expect(files.filter((file) => THREAD_CODE.test(file))).toEqual([]);
  let bytes = 0;
  for (const file of files) {
    const code = await (await page.request.get(file)).body();
    bytes += gzipSync(code).length;
    // What a file imports at once is named by the page too, so nothing of the first load is missing in the sum.
    for (const [, name] of file.endsWith('.js') ? code.toString().matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g) : [])
      expect(files).toContain(`/assets/${name}`);
  }
  expect(bytes).toBeGreaterThan(100_000);
  expect(bytes).toBeLessThan(270_000);
});

test('a Thread opened before its code is there shows a skeleton, then its reply with the composer focused', async ({
  page,
  project,
  model,
}) => {
  model.reply('say it', 'It is said.');
  const url = await startThread(page, project, 'say it');
  await expect(conversation(page).getByText('It is said.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const { answer } = await hold(page);
  await openHome(page);
  await page.locator(`button[data-key="${url.split('#task=')[1]}"]`).click();
  await expect(page.getByLabel('Loading conversation')).toBeVisible();
  await expect(conversation(page)).toHaveCount(0);
  answer();
  await expect(conversation(page).getByText('It is said.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
});

test("a new Thread's draft on a page without its code waits for it, then takes the focus", async ({
  page,
  project,
}) => {
  await openHome(page);
  await newThread(page, project);
  const { asked, answer } = await hold(page);
  await page.reload();
  await asked;
  await expect(page.getByLabel('Loading', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  answer();
  await expect(newThreadPage(page, project)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
});

const unloaded = (page: Page) => page.getByRole('heading', { name: 'The page could not load this thread.' });
const TRIED_AGAIN = 'It is tried again when the connection is back.';
/**
 * The same on a page that is connected, where the next try is a press's. Until then the page tries by itself as soon as
 * it connects. The word "Connected" does not tell: it is there while the first connection is made, too.
 */
const unloadedOnline = (page: Page) =>
  page
    .getByRole('main')
    .filter({ has: unloaded(page) })
    .filter({ hasNotText: TRIED_AGAIN });

/** Two finished Threads, the second on screen, on a page that then loses the way to a Thread's code. */
async function withoutCode(page: Page, project: Project, model: Model) {
  model.reply('say one', 'One is said.');
  model.reply('say two', 'Two is said.');
  await startThread(page, project, 'say one');
  await expect(conversation(page).getByText('One is said.')).toBeVisible();
  const one = page.url().split('#task=')[1];
  await newThread(page, project);
  await send(page, 'say two');
  await expect(conversation(page).getByText('Two is said.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await page.route(THREAD_CODE, (route) => route.abort());
  /** The same page from here on, until it is loaded anew. */
  const mark = () => page.evaluate(() => void ((window as unknown as { same: boolean }).same = true));
  const same = () => page.evaluate(() => !!(window as unknown as { same?: boolean }).same);
  return { one, mark, same };
}

test('Try again asks for the code of a Thread again, and loads the page anew only when that fails too', async ({
  page,
  project,
  model,
}) => {
  const { mark, same } = await withoutCode(page, project, model);
  await page.reload();
  await expect(unloadedOnline(page)).toBeVisible();
  await mark();
  // The service is there and still has no such file, as after an update: the page is loaded anew.
  await page.getByRole('button', { name: 'Try again' }).click();
  // Not a poll of same(): it fails when the load ends the page it asks.
  await page.waitForFunction(() => !(window as unknown as { same?: boolean }).same);
  await expect(unloadedOnline(page)).toBeVisible();
  await mark();
  await page.unroute(THREAD_CODE);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(conversation(page).getByText('Two is said.')).toBeVisible();
  expect(await same()).toBe(true);
});

test('another Thread is asked for by itself after one whose code did not load', async ({ page, project, model }) => {
  const { one, mark, same } = await withoutCode(page, project, model);
  await page.reload();
  await expect(unloaded(page)).toBeVisible();
  await mark();
  await page.unroute(THREAD_CODE);
  await page.locator(`button[data-key="${one}"]`).click();
  await expect(conversation(page).getByText('One is said.')).toBeVisible();
  expect(await same()).toBe(true);
});

test('with neither code nor detail a Thread says so, and opens by itself when the connection comes back', async ({
  page,
  project,
  model,
}) => {
  const { mark, same } = await withoutCode(page, project, model);
  // The page's event streams reach nobody until the case lets them.
  let up = false;
  const waiting: (() => void)[] = [];
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    const connect = () => void ws.connectToServer();
    if (up) connect();
    else waiting.push(connect);
  });
  await page.reload();
  await expect(unloaded(page)).toBeVisible();
  await expect(page.getByText(TRIED_AGAIN)).toBeVisible();
  await mark();
  await page.unroute(THREAD_CODE);
  up = true;
  for (const connect of waiting) connect();
  await expect(conversation(page).getByText('Two is said.')).toBeVisible();
  expect(await same()).toBe(true);
});

test('the projects whose code does not load load the page anew once, and open when their code is there', async ({
  page,
}) => {
  // How often the page on screen asked for the code.
  let asked = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest()) asked = 0;
    else if (THREAD_CODE.test(request.url())) asked++;
  });
  await page.route(THREAD_CODE, (route) => route.abort());
  await openHome(page);
  const connected = page.getByRole('status').filter({ hasText: /^Connected$/ });
  await expect(connected).toBeAttached();
  const mark = () => page.evaluate(() => void ((window as unknown as { same: boolean }).same = true));
  await mark();
  const button = threadList(page).getByRole('button', { name: /^Projects: / });
  await button.click();
  await page.waitForFunction(() => !(window as unknown as { same?: boolean }).same);
  // The new page asks for the code by itself, and again if the connection came after that. It gets none and stays:
  // only a press loads a page anew.
  await expect(connected).toBeAttached();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await mark();
  await page.unroute(THREAD_CODE);
  await button.click();
  await expect(page.getByRole('dialog', { name: 'Projects' })).toBeVisible();
  expect(await page.evaluate(() => !!(window as unknown as { same?: boolean }).same)).toBe(true);
});

test('Settings whose code did not come once opens at the next press', async ({ page }) => {
  // One press can ask for it two times: ahead, and again once its styles are there.
  let lost = true;
  await page.route(/\/assets\/Settings-[\w-]+\.js$/, (route) =>
    lost ? route.abort('connectionfailed') : route.continue(),
  );
  await openHome(page);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const failure = page.getByText('Settings cannot be drawn.');
  await settings.click();
  await expect(failure).toBeVisible();
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(failure).toHaveCount(0);
  lost = false;
  await settings.click();
  await expect(page.getByRole('searchbox', { name: 'Find a setting' })).toBeVisible();
});
