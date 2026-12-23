// What the page asks for before it shows, and a Thread opened before its code is there (web/packages/ui/src/App.tsx).
import { conversation, expect, newThread, openHome, startThread, test, threadState } from './harness';

/** The code of a Thread, open or new: Home shows none of it. */
const THREAD_CODE = /\/assets\/Task-[\w-]+\.js$/;

test('Home shows without the code of a Thread, which comes in once the page is idle', async ({ page }) => {
  let ask = () => {};
  const asked = new Promise<void>((resolve) => (ask = resolve));
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(THREAD_CODE, async (route) => {
    ask();
    await answered;
    await route.continue();
  });
  // Home is whole while the code is held back, and the page itself names none of it.
  await openHome(page);
  expect(await (await page.request.get('/')).text()).not.toMatch(/\/assets\/(?:Task|Composer|Interactions|SpecRow)-/);
  // Nobody opened a Thread: the page asked by itself.
  await asked;
  answer();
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
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(THREAD_CODE, async (route) => {
    await answered;
    await route.continue();
  });
  await openHome(page);
  await page.locator(`button[data-nav="${url.split('#task=')[1]}"]`).click();
  await expect(page.getByLabel('Loading conversation')).toBeVisible();
  await expect(conversation(page)).toHaveCount(0);
  answer();
  await expect(conversation(page).getByText('It is said.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();

  // A new Thread's draft waits in the same way.
  await openHome(page);
  await newThread(page, project);
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
});

test('a Thread whose code does not load says so, and Reload opens it', async ({ page, project, model }) => {
  model.reply('say it', 'It is said.');
  await startThread(page, project, 'say it');
  await expect(conversation(page).getByText('It is said.')).toBeVisible();
  await page.route(THREAD_CODE, (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'The page could not load this thread.' })).toBeVisible();
  await page.unroute(THREAD_CODE);
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(conversation(page).getByText('It is said.')).toBeVisible();
});
