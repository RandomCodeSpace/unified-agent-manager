import path from 'node:path';
import type { Page } from '@playwright/test';
import { closePage, openDetails, showTab } from './composer-helpers';
import {
  conversation,
  expect,
  type Project,
  send,
  sidebar,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  rowName,
  newThreadPage,
} from './harness';
import { closeSettings, settingsPages, stopThreads } from './settings-helpers';

/** The mock model as the Copilot provider lists it, for Threads made through the API. */
const MOCK_MODEL_ID = 'mock/mock-1';

type Api = (method: string, route: string, body?: unknown) => Promise<unknown>;

const idleThread = async (api: Api, project: Project, name: string) =>
  (
    (await api('POST', '/api/sessions', {
      project_id: project.id,
      provider: 'copilot',
      model: MOCK_MODEL_ID,
      name,
    })) as { id: string }
  ).id;

const threads = (page: Page) => page.getByRole('navigation', { name: 'Threads' });
/** Closes the open Thread's conversation from its page, and confirms. */
const closeConversation = async (page: Page) => {
  await (await openDetails(page, 'Agent')).getByRole('button', { name: 'Close conversation…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Close this conversation?' });
  await confirm.getByRole('button', { name: 'Close conversation' }).click();
  await expect(confirm).toBeHidden();
  // On a phone the page covers the thread.
  await closePage(page);
  await expect(threadState(page, 'Idle')).toBeVisible();
};

test('Settings opens over the Thread; Esc and × bring it back with its scroll position, open rows and Changes panel, and focus on the gear', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const long = Array.from({ length: 120 }, (_, i) => `scroll line ${i + 1}`).join('\n\n');
  model.toolRound(
    'write and talk long',
    [{ id: 'call_long', name: 'create', arguments: { path: path.join(workdir, 'long.txt'), file_text: 'long\n' } }],
    long,
  );
  await startThread(page, project, 'write and talk long');
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('scroll line 120', { exact: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const fold = turnDetails(page);
  await toggleDetails(fold);
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Changes .*Show them$/ })
    .click();
  const changes = page.getByRole('complementary', { name: 'Changes' });
  await expect(changes).toBeVisible();
  const scroller = conversation(page);
  await scroller.evaluate((el) => {
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
  });
  const at = await scroller.evaluate((el) => el.scrollTop);
  expect(at).toBeGreaterThan(200);

  // Beside an open panel a window of this width has the sidebar as its rail.
  const gear = sidebar(page).getByRole('button', { name: 'Settings', exact: true }).filter({ visible: true });
  const sections = settingsPages(page);
  for (const close of ['Escape', 'button']) {
    await gear.click();
    await expect(sections).toBeVisible();
    await expect(page).toHaveURL(/#settings/);
    // The Thread stays mounted under Settings, out of reach.
    await expect(conversation(page)).toBeHidden();
    if (close === 'Escape') await page.keyboard.press('Escape');
    else await closeSettings(page);
    await expect(sections).toBeHidden();
    await expect(page).toHaveURL(/#task=/);
    await expect(gear).toBeFocused();
    await expect(changes).toBeVisible();
    expect(Math.abs((await scroller.evaluate((el) => el.scrollTop)) - at)).toBeLessThanOrEqual(2);
    // The line of the turn is below the long reply: only what is near the view is drawn.
    await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await scroller.evaluate((el, top) => (el.scrollTop = top), at);
  }
});

test('Ctrl+B folds the sidebar to the rail, kept per browser, with the same Thread and URL; the rail opens the same things', async ({
  page,
  uam,
  project,
}) => {
  // The rail counts the threads at work in the whole service, and has a button for them only then.
  await stopThreads(uam);
  const id = await idleThread(uam.api, project, 'Rail kept thread');
  await page.goto(`/#task=${id}`);
  const title = page.getByRole('heading', { level: 1, name: 'Rail kept thread' });
  await expect(title).toBeVisible();
  const rail = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(threads(page).getByRole('button', { name: 'Search threads' })).toBeVisible();

  await page.keyboard.press('ControlOrMeta+b');
  await expect(rail).toBeVisible();
  await expect(threads(page).getByRole('button', { name: 'Search threads' })).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`#task=${id}$`));
  await expect(title).toBeVisible();
  await page.reload();
  await expect(title).toBeVisible();
  await expect(rail).toBeVisible();
  await expect(threads(page).getByRole('button', { name: 'Search threads' })).toBeHidden();

  await expect(rail.getByRole('button')).toHaveCount(7);
  await expect(rail.getByRole('button', { name: 'All threads', exact: true })).toHaveText('');
  await rail.getByRole('button', { name: 'Search threads', exact: true }).click();
  // The list comes in the full width beside the rail, and Esc goes back to the button.
  await expect(threads(page).getByRole('searchbox', { name: 'Search threads' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(threads(page).getByRole('searchbox', { name: 'Search threads' })).toHaveCount(0);
  await expect(rail.getByRole('button', { name: 'Search threads', exact: true })).toBeFocused();
  // The search stays ready over the thread, and takes none of its presses.
  await title.click({ trial: true });
  await rail.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(settingsPages(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(title).toBeVisible();
  await rail.getByRole('button', { name: 'New thread', exact: true }).click();
  await expect(newThreadPage(page, project)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#task=${id}$`));
  await expect(title).toBeVisible();

  await rail.getByRole('button', { name: /^Show sidebar/ }).click();
  await expect(rail).toBeHidden();
  await expect(threads(page).getByRole('button', { name: rowName({ title: 'Rail kept thread' }) })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await page.reload();
  await expect(threads(page).getByRole('button', { name: 'Search threads' })).toBeVisible();
  await expect(rail).toHaveCount(0);
});

test('Close conversation asks first, closes the CLI session, and the next message reopens it with the same history', async ({
  page,
  project,
  model,
}) => {
  model.title('remember the colour teal', 'Teal thread').reply('remember the colour teal', 'Teal noted.');
  model.reply('which colour was it', 'It was teal.');
  await startThread(page, project, 'remember the colour teal');
  await expect(threadState(page, 'Finished')).toBeVisible();

  await closeConversation(page);
  // A closed one has nothing to close; its MCP servers stay.
  const setup = await openDetails(page, 'MCP servers');
  await expect(setup.getByRole('region', { name: 'MCP servers' })).toBeVisible();
  await showTab(page, 'Agent');
  await expect(setup.getByRole('button', { name: 'Close conversation…' })).toHaveCount(0);
  await closePage(page);

  await send(page, 'which colour was it');
  await expect(conversation(page).getByText('It was teal.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const next = model.served().find((s) => s.fixture === 'reply which colour was it')!.request;
  expect(
    next.messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes('remember the colour teal')),
  ).toBe(true);

  // On a phone the panel is a sheet, and closes it too.
  await page.setViewportSize({ width: 390, height: 844 });
  await closeConversation(page);
});

test('Close keeps the conversation closed while a slash draft waits; typing in the composer loads the commands again', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('leave a slash draft', 'Draft ahead.');
  const id = (await startThread(page, project, 'leave a slash draft')).split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('/yolo show');
  await expect(page.getByRole('button', { name: 'Run /allow-all', exact: true })).toBeVisible();
  const listed: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'GET' && new URL(r.url()).pathname === `/api/sessions/${id}/commands`) listed.push(r.url());
  });
  const open = async () => ((await uam.api('GET', `/api/sessions/${id}`)) as { open: boolean }).open;

  await closeConversation(page);
  // One frame after the closed state shows: the list would have been asked for by now.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
  expect(listed).toEqual([]);
  expect(await open()).toBe(false);
  await expect(box).toHaveValue('/yolo show');
  await expect(
    page.getByRole('button', { name: 'Send. Wait for the command list to load', exact: true }),
  ).toBeVisible();

  // Typing in the composer asks for the list, which opens the conversation again; the list is read once more for the
  // open conversation.
  await box.press('End');
  await expect.poll(() => listed.length).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Run /allow-all', exact: true })).toBeVisible();
  await expect.poll(open).toBe(true);
});
