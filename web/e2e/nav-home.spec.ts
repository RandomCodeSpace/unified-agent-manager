import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  conversation,
  expect,
  newThread,
  openHome,
  openSearch,
  send,
  tally,
  test,
  threadState,
  type Project,
} from './harness';
import { ownService } from './shell-helpers';

/** The mock model as the Copilot provider lists it, for Threads made through the API. */
const MOCK_MODEL_ID = 'mock/mock-1';

// Its own service: the Needs you count and Home's lists cover every Thread of the service.
test('Home and the Needs you count: only No Project, nothing needs you with New thread in the header, Budgets, then two Threads that need you grouped under Permissions, in the title, the inbox, the app badge and Alt+J / Alt+K', async ({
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
      [{ id: 'call_two', name: 'create', arguments: { path: path.join(workdir, 'two.txt'), file_text: 'two\n' } }],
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
    const home = page.getByRole('region', { name: 'Home' });
    const heading = (name: string) => home.getByRole('heading', { level: 1, name });

    // With just the scratch project the launcher offers both paths.
    await api('DELETE', `/api/projects/${own.project.id}`);
    await page.goto('/');
    await expect(heading('Start your first thread')).toBeVisible();
    await expect(home.getByRole('button', { name: 'Open a project' })).toBeVisible();
    await expect(home.getByRole('button', { name: 'Start without a project' })).toBeVisible();
    await expect(home.getByRole('region', { name: 'Needs you' })).toHaveCount(0);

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
    // No hero: the page opens on Needs you, and New thread is its header button.
    await expect(heading('Nothing needs you')).toBeVisible();
    await expect(home.getByText('What are you working on?')).toHaveCount(0);
    await expect(home.getByText('Threads that ask you something or finish come here.')).toBeVisible();
    await home.getByRole('button', { name: 'New thread' }).click();
    // With No Project there are two Projects, so New thread asks which one.
    const palette = page.getByRole('dialog', { name: 'New thread' });
    // No Project's row names no folder: where it keeps its folders is UAM's own.
    const scratchRow = palette.getByRole('option', { name: /^No Project/ });
    await expect(scratchRow).toBeVisible();
    await expect(scratchRow).not.toContainText('/');
    await palette.getByRole('combobox', { name: 'Search projects' }).fill(project.name);
    await palette.getByRole('option', { name: new RegExp(`^${project.name} `) }).click();
    await expect(page.getByText(`New thread in ${project.name}`, { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    // The draft is in the URL like the other views: a reload keeps it, and Esc in its empty composer goes Home.
    await expect(page).toHaveURL(new RegExp(`#new=${project.id}$`));
    await page.reload();
    await expect(page.getByText(`New thread in ${project.name}`, { exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Message' }).press('Escape');
    await expect(heading('Needs you')).toBeVisible();
    await expect(page).not.toHaveURL(/#new=/);
    await page.goto('/');
    await expect(
      home.getByRole('region', { name: 'Budgets' }).getByRole('button', { name: /Budgeted idle/ }),
    ).toContainText('of 50 AI credits');
    await expect(page).toHaveTitle('UAM');

    // Two Threads that wait on a permission.
    for (const prompt of ['needs you one', 'needs you two']) {
      await newThread(page, project);
      await send(page, prompt);
      await expect(threadState(page, 'Needs permission')).toBeVisible();
    }
    // A press on the count shows only these Threads in the list, with the way to Home beside it.
    const inbox = tally(page, 'need you');
    await inbox.click();
    await expect(
      page.getByRole('list', { name: 'Unsettled threads' }).getByRole('button', { name: /^Waiting / }),
    ).toHaveCount(2);
    await expect(
      page.getByRole('list', { name: 'Unsettled threads' }).getByRole('button', { name: /^Budgeted / }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Overview' }).click();
    await expect(page).toHaveTitle('(2) UAM');
    await expect(inbox).toHaveText('2 need you');
    const needs = home.getByRole('region', { name: 'Needs you' });
    await expect(heading('Needs you 2')).toBeVisible();
    await expect(needs.getByRole('button')).toHaveCount(2);
    // Grouped by what you owe: both wait on a permission, so Answers is not shown; the row says only the request.
    await expect(needs.getByRole('heading', { level: 2, name: 'Permissions 2' })).toBeVisible();
    await expect(needs.getByText('Allow or deny one action')).toBeVisible();
    await expect(needs.getByRole('region', { name: 'Answers' })).toHaveCount(0);
    await expect(
      needs.getByRole('region', { name: 'Permissions' }).getByRole('button', { name: /Waiting two/ }),
    ).toContainText('Write a file');
    await expect(needs.getByText(/Needs permission/)).toHaveCount(0);
    // Every Permissions row would show the same glyph, so the rows lead with their Project; the filter alone says All projects.
    await expect(needs.getByRole('region', { name: 'Permissions' }).locator('svg.text-attention')).toHaveCount(0);
    await expect(home.getByText('Across all projects')).toHaveCount(0);
    await expect(heading('Nothing needs you')).toHaveCount(0);
    await expect.poll(badge).toBe(2);

    // Home follows the sidebar's Project scope and says what needs you in the Projects it hides; the count stays global.
    const { dialog } = await openSearch(page);
    await dialog.getByRole('button', { name: 'No Project', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(home.getByRole('combobox', { name: 'Filter by project' })).toHaveCount(0);
    await expect(heading('Nothing needs you')).toBeVisible();
    await expect(home.getByText('No Project', { exact: true })).toBeVisible();
    const elsewhere = home.getByRole('region', { name: 'Needs you in other projects' });
    await expect(elsewhere).toContainText(`2 need you in other projects · ${project.name} 2`);
    await expect(inbox).toHaveText('2 need you');
    await elsewhere.getByRole('button', { name: 'Show all projects' }).click();
    await expect(heading('Needs you 2')).toBeVisible();
    await expect(elsewhere).toHaveCount(0);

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

    await conversation(page).getByRole('button', { name: 'Allow once' }).click();
    await expect(conversation(page).getByText('One written.')).toBeVisible();
    await expect(page).toHaveTitle('(1) UAM - Waiting one');
    await expect(inbox).toHaveText('1 needs you');
    await expect.poll(badge).toBe(1);
    await openHome(page);
    await expect(needs.getByRole('button')).toHaveCount(1);
    await expect(needs.getByRole('button', { name: /Waiting two/ })).toBeVisible();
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
test('Ready for you: a Thread that finished with no page on it is listed on every device until a visible page shows it, and Mark all as read empties the list everywhere', async ({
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
    const ready = (page: Page) => page.getByRole('region', { name: 'Ready for you' });
    const row = (page: Page, name: string) => ready(page).getByRole('button', { name: new RegExp(name) });
    await openHome(desktop);
    await openHome(mobile);
    await expect(ready(desktop)).toHaveCount(0);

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
      await expect(ready(page).getByRole('heading', { level: 2, name: 'Ready for you 1' })).toBeVisible();
      await expect(row(page, 'Night job')).toContainText(own.project.name);
      // A screen reader hears "1 file 2 added"; the screen shows "1 file +2".
      await expect(row(page, 'Night job')).toContainText(/1 file 2 added\+2/);
    }

    // Open in a background tab, it is still unread everywhere.
    await setVisible(desktop, false);
    await desktop.evaluate((id) => (window.location.hash = `#task=${id}`), first);
    await expect(conversation(desktop).getByText('Night file written.')).toBeVisible();
    model.reply('answer in the night', 'Answered in the night.');
    await run('Night answer', 'answer in the night');
    // The later end reached the phone, so the open above was told, too: both are listed, newest first.
    await expect(ready(mobile).getByRole('listitem')).toHaveCount(2);
    await expect(ready(mobile).getByRole('listitem').first()).toContainText('Night answer');
    await expect(row(mobile, 'Night job')).toBeVisible();

    // The tab comes to the front: read, on the phone too.
    await setVisible(desktop, true);
    await expect(row(mobile, 'Night job')).toHaveCount(0);
    await expect(row(mobile, 'Night answer')).toBeVisible();

    await openHome(desktop);
    await expect(ready(desktop).getByRole('listitem')).toHaveCount(1);
    await ready(mobile).getByRole('button', { name: 'Mark all as read' }).click();
    await expect(ready(mobile)).toHaveCount(0);
    await expect(ready(desktop)).toHaveCount(0);
    // The service keeps it: a new page starts from the same state.
    await desktop.reload();
    await expect(desktop.getByRole('heading', { level: 1, name: 'Nothing needs you' })).toBeVisible();
    await expect(ready(desktop)).toHaveCount(0);

    // With nothing to answer, Home says what ended last, what comes and what goes on, each on one row.
    const part = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
    await expect(part(desktop, 'Last finished').getByRole('listitem')).toHaveText([/^Night answer/, /^Night job/]);
    await expect(part(desktop, 'Next routines')).toHaveCount(0);
    await expect(part(desktop, 'In progress')).toHaveCount(0);
    await api(`/api/projects/${own.project.id}/routines`, {
      name: 'Morning report',
      prompt: 'never run',
      schedule: { kind: 'daily', time: new Date().getHours() === 9 ? '15:00' : '09:00' },
      enabled: true,
    });
    model.reply('work through the night', 'Worked through the night.', { latency: 20_000, chunkSize: 100_000 });
    const long = await run('Long job', 'work through the night');
    for (const page of [desktop, mobile]) {
      // The open page is told, without a reload.
      await expect(part(page, 'Next routines').getByRole('listitem')).toHaveText([/Morning report/]);
      await expect(part(page, 'In progress').getByRole('listitem')).toHaveText([/Long job/]);
      await expect(part(page, 'Last finished').getByRole('listitem')).toHaveCount(2);
    }
    await part(desktop, 'In progress')
      .getByRole('button', { name: /Long job/ })
      .click();
    await expect(desktop).toHaveURL(new RegExp(long));
    await desktop.getByRole('button', { name: 'Stop turn' }).click();
    await openHome(desktop);
    await expect(part(desktop, 'In progress')).toHaveCount(0);
    await part(desktop, 'Next routines')
      .getByRole('button', { name: /Morning report/ })
      .click();
    await expect(desktop.getByRole('region', { name: 'Morning report' })).toBeVisible();
  } finally {
    await phone.close();
    await own.stop();
  }
});
