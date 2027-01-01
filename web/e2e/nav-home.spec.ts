import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  conversation,
  expect,
  filterProject,
  freshPointer,
  newThread,
  newThreadPage,
  openHome,
  openProjects,
  projectRow,
  send,
  tally,
  test,
  threadList,
  threadState,
  type Project,
  freshTap,
} from './harness';
import { ownService } from './shell-helpers';

/** The mock model as the Copilot provider lists it, for Threads made through the API. */
const MOCK_MODEL_ID = 'mock/mock-1';

// Its own service: the Needs you count and Home's lists cover every Thread of the service.
test('Home from the first start to two threads that need you: in the rows with their request, in the title, the count, the app badge and Alt+J / Alt+K', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model
    .title('needs you one', 'Waiting one')
    .toolRound(
      'needs you one',
      [{ id: 'call_one', name: 'create', arguments: { path: path.join(workdir, 'one.txt'), file_text: 'one\n' } }],
      'One written.',
    );
  model
    .title('needs you two', 'Waiting two')
    .toolRound(
      'needs you two',
      [{ id: 'call_two', name: 'bash', arguments: { command: 'echo two > two.txt', description: 'Write two' } }],
      'Two written.',
    );
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page, context } = own;
    const api = async (method: string, route: string, data?: unknown) => {
      const res = await context.request.fetch(route, { method, data });
      expect(res.ok(), `${method} ${route}: ${res.status()}`).toBe(true);
      return res.status() === 204 ? null : res.json();
    };
    await context.addInitScript(() => {
      const w = window as unknown as { badges: number[] };
      w.badges = [];
      Object.defineProperty(navigator, 'setAppBadge', {
        configurable: true,
        value: async (n: number) => {
          w.badges.push(n);
        },
      });
      Object.defineProperty(navigator, 'clearAppBadge', {
        configurable: true,
        value: async () => {
          w.badges.push(0);
        },
      });
    });
    const badge = () => page.evaluate(() => (window as unknown as { badges: number[] }).badges.at(-1) ?? 0);
    const home = threadList(page);
    const heading = (name: string | RegExp) => home.getByRole('heading', { level: 1, name });

    // With just the scratch project the launcher offers both paths.
    await api('DELETE', `/api/projects/${own.project.id}`);
    await page.goto('/');
    await expect(heading('Start your first thread')).toBeVisible();
    await expect(home.getByRole('button', { name: 'Open a project' })).toBeVisible();
    await expect(home.getByRole('listitem').filter({ hasText: 'Work without a project' })).toBeVisible();
    await expect(home.getByRole('button', { name: 'Start', exact: true })).toBeEnabled();
    await expect(tally(page, 'need you')).toHaveCount(0);

    // A Project with a budgeted Thread, and nothing that needs you.
    const project = (await api('POST', '/api/projects', { dir: workdir })) as Project;
    const budgeted = (await api('POST', '/api/sessions', {
      project_id: project.id,
      provider: 'copilot',
      model: MOCK_MODEL_ID,
      name: 'Budgeted idle',
    })) as { id: string };
    await api('PATCH', `/api/sessions/${budgeted.id}`, { budget: { credits: 50 } });
    await page.reload();
    await expect(heading('All threads 1')).toBeVisible();
    await home.getByRole('button', { name: 'New thread', exact: true }).last().click();
    // The page of a new thread has the projects. The row of No Project names no folder: where it keeps its folders is
    // UAM's own.
    const scratchRow = await projectRow(page, { name: 'No Project' });
    await expect(scratchRow).toBeVisible();
    await expect(scratchRow).not.toContainText('/');
    await (await projectRow(page, project)).click();
    await expect(newThreadPage(page, project)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    // The draft is in the URL like the other views: a reload keeps it, and Esc in its empty composer goes Home.
    await expect(page).toHaveURL(new RegExp(`#new=${project.id}$`));
    await page.reload();
    await expect(newThreadPage(page, project)).toBeVisible();
    await page.getByRole('textbox', { name: 'Message' }).press('Escape');
    await expect(heading('All threads 1')).toBeVisible();
    await expect(page).not.toHaveURL(/#new=/);
    await expect(page).toHaveTitle('UAM');

    // Two Threads that wait on a permission.
    for (const prompt of ['needs you one', 'needs you two']) {
      await newThread(page, project);
      await send(page, prompt);
      await expect(threadState(page, 'Needs permission')).toBeVisible();
    }
    // A press on the count shows only these Threads, here and on Home, whose door stands beside it.
    const inbox = tally(page, 'need you');
    await inbox.click();
    const waiting = page.getByRole('list', { name: 'Unsettled threads' }).getByRole('button', { name: /^Waiting / });
    const budget = page.getByRole('list', { name: 'Unsettled threads' }).getByRole('button', { name: /^Budgeted / });
    await expect(waiting).toHaveCount(2);
    await expect(budget).toHaveCount(0);
    await page.getByRole('group', { name: 'Show only' }).getByRole('button', { name: 'Home' }).click();
    await expect(page).toHaveTitle('(2) UAM');
    await expect(inbox).toHaveText('2 need you');
    await expect(heading('2 threads need you')).toBeVisible();
    await expect(waiting).toHaveCount(2);
    // Beside the list, the news say what each thread wants to do, and have the answers. A change of a file has to be
    // looked at first.
    await expect(waiting.first()).toHaveAccessibleName(/^Waiting two /);
    const needs = page.getByRole('region', { name: 'Needs you' }).getByRole('listitem');
    const asks = (name: string) => needs.filter({ has: page.getByRole('button', { name, exact: true }) });
    await expect(asks('Waiting two')).toContainText('two.txt');
    await expect(asks('Waiting two')).toContainText(project.name);
    await expect(asks('Waiting two').getByRole('button', { name: 'Allow once' })).toBeVisible();
    await expect(asks('Waiting one').getByRole('button', { name: 'Review' })).toBeVisible();
    // The count again: all threads.
    await inbox.click();
    await expect(heading('All threads 3')).toBeVisible();
    await expect(budget).toBeVisible();
    await expect.poll(badge).toBe(2);

    // A filtered list says what needs you in the projects that it leaves out; the count is of all of them.
    await filterProject(page, 'No Project');
    await expect(waiting).toHaveCount(0);
    await expect(inbox).toHaveText('2 need you');
    await home.getByRole('button', { name: '2 need you in other projects' }).click();
    await expect(heading('2 threads need you')).toBeVisible();
    await expect(waiting).toHaveCount(2);
    await expect(home.getByRole('button', { name: 'Projects: All projects' })).toBeVisible();
    await inbox.click();

    // Alt+J and Alt+K walk them in list order (latest activity first) and wrap.
    await page.keyboard.press('Alt+j');
    await expect(page).toHaveTitle('(2) UAM - Waiting two');
    await page.keyboard.press('Alt+j');
    await expect(page).toHaveTitle('(2) UAM - Waiting one');
    await page.keyboard.press('Alt+j');
    await expect(page).toHaveTitle('(2) UAM - Waiting two');
    await page.keyboard.press('Alt+k');
    await expect(page).toHaveTitle('(2) UAM - Waiting one');
    await expect(page.getByRole('heading', { level: 1, name: 'Waiting one' })).toBeVisible();

    await page.getByRole('button', { name: 'Allow once' }).click();
    await expect(conversation(page).getByText('One written.')).toBeVisible();
    await expect(page).toHaveTitle('(1) UAM - Waiting one');
    await expect(inbox).toHaveText('1 needs you');
    await expect.poll(badge).toBe(1);
    await openHome(page);
    await inbox.click();
    await expect(heading('1 thread needs you')).toBeVisible();
    await expect(waiting).toHaveCount(1);
    await expect(waiting).toHaveAccessibleName(/^Waiting two /);
    // Answered from its row: it says so and goes when the pointer leaves it.
    await asks('Waiting two').hover();
    // The other row went out of the list: what moved takes no press for a moment.
    await freshTap();
    await asks('Waiting two').getByRole('button', { name: 'Allow once' }).click();
    await expect(asks('Waiting two').getByText('Allowed once')).toBeVisible();
    await expect(inbox).toHaveCount(0);
    await expect.poll(badge).toBe(0);
    await expect(waiting).toHaveCount(1);
    await freshPointer(page);
    await expect(waiting).toHaveCount(2);
    await expect(heading(/^All threads/)).toBeVisible();
  } finally {
    await own.stop();
  }
});

/** Puts the page in the background, or back: Chromium keeps a headless page visible. */
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate(
    (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    visible ? 'visible' : 'hidden',
  );

// Its own service: Home's lists cover every Thread of the service.
test('a Thread that finished with no page on it is unread in the row on every device until a visible page shows it or it is marked as read, and Home has the next routines and what works', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const own = await ownService(browser, uam.mock.url, workdir);
  const { page: desktop, context } = own;
  const phone = await browser.newContext({
    baseURL: own.url,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    storageState: await context.storageState(),
  });
  try {
    const api = async (route: string, data: unknown) => {
      const res = await context.request.post(route, { data });
      expect(res.ok(), `POST ${route}: ${res.status()}`).toBe(true);
      return (await res.json()) as { id: string };
    };
    /** Runs one turn in a Thread no page has open, as a night's work does. */
    const run = async (name: string, prompt: string) => {
      const { id } = await api('/api/sessions', {
        project_id: own.project.id,
        provider: 'copilot',
        model: MOCK_MODEL_ID,
        mode: 'yolo',
        name,
      });
      await api(`/api/sessions/${id}/prompt`, { text: prompt, request_id: randomUUID(), mode: 'send' });
      return id;
    };
    const mobile = await phone.newPage();
    const row = (page: Page, name: string) => threadList(page).getByRole('button', { name: new RegExp(`^${name}`) });
    /** Each thread that ended unseen has the tone of its result, and a read one has none. */
    const unread = (page: Page, name: string) => expect(row(page, name)).toHaveAttribute('data-tone', 'success');
    const read = (page: Page, name: string) => expect(row(page, name)).not.toHaveAttribute('data-tone');
    await openHome(desktop);
    await openHome(mobile);

    model.toolRound(
      'write the night file',
      [
        {
          id: 'call_night',
          name: 'create',
          arguments: { path: path.join(workdir, 'night.txt'), file_text: 'one\ntwo\n' },
        },
      ],
      'Night file written.',
    );
    const first = await run('Night job', 'write the night file');
    for (const page of [desktop, mobile]) {
      await unread(page, 'Night job');
      await expect(row(page, 'Night job')).toContainText('Finished');
      await expect(row(page, 'Night job')).toContainText(/\+2.*1 file/);
    }
    // The news beside the list have it too.
    const news = desktop.getByRole('region', { name: 'Finished since you left' }).getByRole('listitem');
    await expect(news.getByRole('button', { name: 'Night job', exact: true })).toBeVisible();
    await expect(desktop.getByRole('button', { name: 'Mark 1 as read' })).toBeVisible();

    // Open in a background tab, it is still unread everywhere.
    await setVisible(desktop, false);
    await desktop.evaluate((id) => (window.location.hash = `#task=${id}`), first);
    await expect(conversation(desktop).getByText('Night file written.')).toBeVisible();
    model.reply('answer in the night', 'Answered in the night.');
    await run('Night answer', 'answer in the night');
    // The later end reached the phone, so the open above was told, too: both are unread, newest first.
    await unread(mobile, 'Night answer');
    await unread(mobile, 'Night job');
    expect((await row(mobile, 'Night answer').boundingBox())!.y).toBeLessThan(
      (await row(mobile, 'Night job').boundingBox())!.y,
    );

    // The tab comes to the front: read, on the phone too.
    await setVisible(desktop, true);
    await read(mobile, 'Night job');
    await unread(mobile, 'Night answer');

    await openHome(desktop);
    await expect(desktop.getByRole('button', { name: 'Mark 1 as read' })).toBeVisible();
    const menu = await openProjects(mobile);
    await menu.getByRole('button', { name: 'Mark 1 as read' }).click();
    await expect(menu).toBeHidden();
    for (const page of [mobile, desktop]) await read(page, 'Night answer');
    await expect(desktop.getByRole('button', { name: /^Mark \d+ as read$/ })).toHaveCount(0);
    // The service keeps it: a new page starts from the same state.
    await desktop.reload();
    await expect(desktop.getByRole('heading', { level: 1, name: 'All threads 2' })).toBeVisible();
    for (const name of ['Night answer', 'Night job']) await read(desktop, name);

    await expect(desktop.getByText('No routine has a next run.')).toBeVisible();
    await api(`/api/projects/${own.project.id}/routines`, {
      name: 'Morning report',
      prompt: 'never run',
      schedule: { kind: 'daily', time: new Date().getHours() === 9 ? '15:00' : '09:00' },
      enabled: true,
    });
    model.reply('work through the night', 'Worked through the night.', { latency: 20_000, chunkSize: 100_000 });
    const long = await run('Long job', 'work through the night');
    // The open page is told, without a reload.
    const routines = desktop.getByRole('region', { name: 'Next routines' }).getByRole('listitem');
    await expect(routines).toHaveText([/Morning report/]);
    for (const page of [desktop, mobile]) {
      await tally(page, 'working').click();
      await expect(row(page, 'Long job')).toBeVisible();
      await expect(row(page, 'Night job')).toHaveCount(0);
    }
    await expect(desktop.getByRole('heading', { level: 1, name: '1 thread works' })).toBeVisible();
    await row(desktop, 'Long job').click();
    await expect(desktop).toHaveURL(new RegExp(long));
    await desktop.getByRole('button', { name: 'Stop turn' }).click();
    await openHome(desktop);
    await expect(tally(desktop, 'working')).toHaveCount(0);
    await routines.getByRole('button', { name: /Morning report/ }).click();
    await expect(desktop.getByRole('region', { name: 'Morning report' })).toBeVisible();
  } finally {
    await phone.close();
    await own.stop();
  }
});

test("on Home the edge at the end of the list changes its width with the mouse, also beside a thread, and a row's tip opens", async ({
  page,
  uam,
  project,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await uam.api('POST', '/api/sessions', {
    project_id: project.id,
    provider: 'copilot',
    model: MOCK_MODEL_ID,
    name: 'Quiet row',
  });
  await openHome(page);
  const row = threadList(page).getByRole('button', { name: /^Quiet row/ });
  await row.hover();
  await expect(page.getByRole('tooltip')).toContainText('Quiet row');
  await page.mouse.move(700, 5);
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  const edge = page.getByRole('separator', { name: 'Threads' });
  const before = (await edge.boundingBox())!;
  const wide = (await row.boundingBox())!.width;
  await page.mouse.move(before.x + before.width / 2, 400);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 80, 400, { steps: 4 });
  await page.mouse.up();
  // The edge snaps to whole pixels of the list.
  const moved = async () => (await edge.boundingBox())!.x - before.x;
  await expect.poll(moved).toBeGreaterThan(76);
  expect(await moved()).toBeLessThan(84);
  expect(Math.abs((await row.boundingBox())!.width - wide - 80)).toBeLessThan(4);
  // A thread has its list at the same width.
  await row.click();
  await expect(conversation(page)).toBeVisible();
  await expect.poll(moved).toBeGreaterThan(76);
  expect(await moved()).toBeLessThan(84);
});
