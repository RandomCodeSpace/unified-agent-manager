import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  askArgs,
  conversation,
  enterOnRequest,
  expect,
  filterProject,
  foundIn,
  homeButton,
  markedWords,
  newThread,
  openHome,
  openNewThread,
  openProjects,
  openRoutines,
  pickPlace,
  placeButton,
  projectRow,
  openSearch,
  pressMenuKey,
  send,
  startThread,
  test,
  threadState,
  toPhone,
  type Project,
  rowName,
  settleOf,
} from './harness';
import { modelButton, permits, pickMode } from './composer-helpers';
import { stopThreads } from './settings-helpers';

/** The mock model as the Copilot provider lists it, for Threads made through the API. */
const MOCK_MODEL_ID = 'mock/mock-1';

type Api = (method: string, route: string, body?: unknown) => Promise<unknown>;

/** Makes a Thread with no message yet (Idle) and returns its ID. */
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
const unsettled = (page: Page) => page.getByRole('list', { name: 'Unsettled threads' });
/** A sidebar row by its Thread's title. */
const rowOf = (page: Page, title: string) => unsettled(page).getByRole('button', { name: rowName({ title }) });

test('Threads across Projects share one list in latest activity order; the Project filter is kept; search finds names, titles, Projects, branches and archived Threads', async ({
  page,
  uam,
  project,
  model,
}) => {
  // A second Project on its own branch.
  const dir = path.join(uam.home, 'projects', `other-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'topic-kumquat-branch'], { cwd: dir });
  const other = (await uam.api('POST', '/api/projects', { dir })) as Project;

  model.reply('busy oldest prompt', 'Oldest reply.').title('busy oldest prompt', 'Lychee title oldest');
  await startThread(page, project, 'busy oldest prompt');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(rowOf(page, 'Lychee title oldest')).toBeVisible();
  const middle = await idleThread(uam.api, other, 'Middle idle row');
  const newest = await idleThread(uam.api, project, 'Newest idle row');
  // The middle Thread belongs to another Project. Arrow keys visit it between the other two.
  await rowOf(page, 'Newest idle row').focus();
  await page.keyboard.press('ArrowDown');
  await expect(rowOf(page, 'Middle idle row')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rowOf(page, 'Lychee title oldest')).toBeFocused();
  // The oldest Thread changes last and moves to the top, above the newer Idle ones.
  model.reply('oldest changes again', 'Oldest changed last.');
  await send(page, 'oldest changes again');
  await expect(conversation(page).getByText('Oldest changed last.')).toBeVisible();

  await expect(rowOf(page, 'Middle idle row')).toHaveAccessibleName(rowName({ project: other.name, state: 'Idle' }));
  await expect(rowOf(page, 'Lychee title oldest')).toHaveAccessibleName(
    rowName({ project: project.name, state: 'Finished' }),
  );
  const top = async (title: string) => (await rowOf(page, title).boundingBox())!.y;
  // The list was in use (the arrow keys): it keeps its order for 10 s after, then sorts once.
  await expect
    .poll(async () => (await top('Lychee title oldest')) < (await top('Newest idle row')), { timeout: 20_000 })
    .toBe(true);
  expect(await top('Newest idle row')).toBeLessThan(await top('Middle idle row'));
  // One flat list. A parent Thread of another case, in the same service, has a list of its children.
  for (const title of ['Lychee title oldest', 'Newest idle row', 'Middle idle row'])
    await expect(unsettled(page).getByRole('list').filter({ hasText: title })).toHaveCount(0);

  // The Project filter shows one Project's Threads and is kept per browser.
  await filterProject(page, other.name);
  await expect(rowOf(page, 'Middle idle row')).toBeVisible();
  await expect(rowOf(page, 'Newest idle row')).toHaveCount(0);
  await page.reload();
  await expect(threads(page).getByRole('button', { name: `Projects: ${other.name}` })).toBeVisible();
  await expect(rowOf(page, 'Middle idle row')).toBeVisible();
  await expect(rowOf(page, 'Lychee title oldest')).toHaveCount(0);
  // The list beside a thread has the same filter, and its search names it.
  await rowOf(page, 'Middle idle row').click();
  await expect(threads(page).getByRole('button', { name: `Search threads in ${other.name}` })).toHaveText(other.name);
  await expect(rowOf(page, 'Lychee title oldest')).toHaveCount(0);
  await filterProject(page, 'All projects');
  await expect(rowOf(page, 'Newest idle row')).toBeVisible();

  // Search: a name, a title, a Project name, a branch, and an archived Thread.
  const { list, search } = await openSearch(page);
  const found = (title: string) => list.getByRole('button', { name: rowName({ title }) });
  await search.fill('Newest idle');
  await expect(found('Newest idle row')).toBeVisible();
  await expect(found('Middle idle row')).toHaveCount(0);
  await search.fill('Lychee');
  await expect(found('Lychee title oldest')).toBeVisible();
  await expect(found('Newest idle row')).toHaveCount(0);
  await search.fill(other.name);
  await expect(found('Middle idle row')).toBeVisible();
  await expect(found('Newest idle row')).toHaveCount(0);
  await search.fill('kumquat-branch');
  await expect(found('Middle idle row')).toBeVisible();
  await expect(found('Lychee title oldest')).toHaveCount(0);
  await uam.api('POST', `/api/sessions/${newest}/archive`, {});
  await search.fill('Newest idle');
  await expect(found('Newest idle row')).toBeVisible();
  // Escape takes the words away, and the list shows no archived Thread.
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(rowOf(page, 'Middle idle row')).toBeVisible();
  await expect(rowOf(page, 'Newest idle row')).toHaveCount(0);
  await uam.api('POST', `/api/sessions/${middle}/archive`, {});
});

test('the list is one tab stop moved by arrows, End and Enter; a Thread renames from the row menu, F2, a double-click and the header menu, kept after a reload', async ({
  page,
  uam,
  project,
}) => {
  const alpha = await idleThread(uam.api, project, 'Kbd alpha');
  const beta = await idleThread(uam.api, project, 'Kbd beta');
  const settled = await idleThread(uam.api, project, 'Kbd settled');
  await uam.api('POST', `/api/sessions/${settled}/settle`, {});
  await openHome(page);
  await filterProject(page, project.name);
  // Beside the page of a new thread no row is the open one.
  await openNewThread(page);
  const a = rowOf(page, 'Kbd alpha');
  const b = rowOf(page, 'Kbd beta');
  const focusedRows = unsettled(page).locator(':focus');

  // Settings sits at the sidebar's foot, just after the list and its shelf.
  const gear = threads(page).getByRole('button', { name: 'Settings', exact: true });
  const shelf = threads(page).getByRole('button', { name: /^Settled/ });
  await gear.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(shelf).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(b).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(focusedRows).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(b).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(a).toBeFocused();
  // The stop follows focus: the list is left, over the small button of the row, and re-entered at the row last focused.
  await page.keyboard.press('Tab');
  await expect(a.locator('..').getByRole('button', { name: 'Settle', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(shelf).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(a).toBeFocused();
  await page.keyboard.press('Home');
  await expect(b).toBeFocused();
  await page.keyboard.press('End');
  await expect(a).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#task=${alpha}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Kbd alpha' })).toBeVisible();

  const nameBox = threads(page).getByRole('textbox', { name: 'Thread name' });
  // The row menu, from the keyboard.
  await a.focus();
  await pressMenuKey(page);
  await page.getByRole('menu').getByRole('menuitem', { name: 'Rename' }).click();
  await nameBox.fill('Kbd alpha menu');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Kbd alpha menu')).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Kbd alpha menu' })).toBeVisible();

  // F2 on a row that is not open.
  await b.focus();
  await page.keyboard.press('F2');
  await expect(nameBox).toBeFocused();
  await nameBox.fill('Kbd beta f2');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Kbd beta f2')).toBeFocused();

  // A double-click opens the Thread with its rename. The new name shows before its save is answered; until then the row
  // takes no other action, so it offers no Settle either.
  await expect(await settleOf(rowOf(page, 'Kbd beta f2'))).toBeVisible();
  await rowOf(page, 'Kbd beta f2').dblclick();
  await expect(page).toHaveURL(new RegExp(`#task=${beta}$`));
  await expect(nameBox).toBeFocused();
  await nameBox.fill('Kbd beta double');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Kbd beta double')).toBeFocused();

  // The header menu.
  await page.getByRole('main').getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Rename' }).click();
  const header = page.getByRole('main').getByRole('textbox', { name: 'Thread name' });
  await header.fill('Kbd beta header');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Kbd beta header' })).toBeVisible();

  await page.reload();
  await expect(rowOf(page, 'Kbd alpha menu')).toBeVisible();
  await expect(rowOf(page, 'Kbd beta header')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Kbd beta header' })).toBeVisible();
});

test('a Thread has two lines, 52px high, that no state, hover or long name moves: its title and time, then its Project and state; 8 fit at 1280x600', async ({
  page,
  uam,
  project,
  model,
}) => {
  const long = 'A title far too long for one line of the sidebar at any width it takes';
  model.toolRound(
    'ask me first',
    [{ id: 'call_ask', name: 'ask_user', arguments: askArgs('The server needs a port. Which one?', ['8080', '9090']) }],
    'Port taken.',
  );
  await page.setViewportSize({ width: 1280, height: 600 });
  await startThread(page, project, 'ask me first');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  const asking = unsettled(page).getByRole('button', {
    name: rowName({ project: project.name, state: 'Needs answer' }),
  });
  await idleThread(uam.api, project, long);
  for (let i = 0; i < 12; i++) await idleThread(uam.api, project, `Row ${i}`);
  await expect(rowOf(page, 'Row 11')).toBeVisible();

  // Every row has one height and the next starts where it ends.
  const boxes = await page.evaluate(() => {
    const list = document.querySelector('ul[aria-label="Unsettled threads"]')!;
    let part = list;
    while (!/auto|scroll/.test(getComputedStyle(part).overflowY)) part = part.parentElement!;
    const view = part.getBoundingClientRect();
    // The row's box: the button and, beside it, its small ones.
    const rows = [...list.querySelectorAll(':scope > li:not(:has(ul))')].map((r) => r.getBoundingClientRect());
    return {
      heights: [...new Set(rows.map((r) => r.height))],
      pitch: rows[1].top - rows[0].top,
      whole: rows.filter((r) => r.top >= view.top && r.bottom <= view.bottom + 0.5).length,
    };
  });
  expect(boxes).toMatchObject({ heights: [52], pitch: 52 });
  expect(boxes.whole).toBeGreaterThanOrEqual(8);

  // What it asks, or its project, is on the line under the title; the title gives way to the time.
  await expect(asking).toContainText('Which one?');
  const parts = (row: Locator) =>
    row.evaluate((el) => {
      const x = (s: string) => el.querySelector(s)!.getBoundingClientRect();
      const [title, line, time] = [x('.nd-items-name'), x('.nd-items-state, .nd-items-detail'), x('time')];
      return {
        title: { left: title.left, top: title.top, width: title.width },
        apart: title.right <= time.left,
        under: line.top >= title.bottom - 1,
        inside: line.right <= el.getBoundingClientRect().right,
      };
    });
  expect(await parts(asking)).toMatchObject({ apart: true, under: true, inside: true });
  const cut = rowOf(page, long);
  await cut.scrollIntoViewIfNeeded();
  const before = await parts(cut);
  expect(before).toMatchObject({ apart: true, under: true, inside: true });
  expect(before.title.width).toBeGreaterThanOrEqual(190);

  // Settle takes the time's place under the pointer: the text stays.
  await expect(await settleOf(cut)).toBeInViewport({ ratio: 1 });
  expect(await parts(cut)).toEqual(before);

  // A state that changes moves no row and no title.
  await asking.scrollIntoViewIfNeeded();
  const waiting = await parts(asking);
  const id = page.url().split('#task=')[1];
  await page.getByRole('radio', { name: '8080' }).click();
  await page.getByRole('textbox', { name: 'Your answer' }).focus();
  await enterOnRequest(page, (timeout) =>
    expect(page.getByRole('radio', { name: '8080' })).toHaveCount(0, { timeout }),
  );
  await expect(threadState(page, 'Finished')).toBeVisible();
  // By its ID: a Thread of another case can have the same title.
  const done = await parts(page.locator(`button[data-key="${id}"]`));
  expect(done.title.left).toBe(waiting.title.left);
  expect(done.title.top).toBe(waiting.title.top);
  expect(await tipOf(page, 'Row 11')).toContain(project.name);
});

test('pinned threads lie in a tray of their own, over the others, and each says its Project', async ({
  page,
  uam,
  project,
}) => {
  const badge = (id: string, icon = '🪐') =>
    uam.api('PATCH', `/api/projects/${id}`, { badge: { icon, color: 'lime' } });
  // A badge that no other Project has: the ones that UAM gives have a hundred looks, so they come again.
  await badge(project.id);
  const kept = await idleThread(uam.api, project, 'Kept on top');
  await uam.api('POST', `/api/sessions/${kept}/pin`);
  await idleThread(uam.api, project, 'Below the tray');
  await page.goto('/');
  const pinned = page.getByRole('list', { name: 'Pinned', exact: true });
  const row = pinned.getByRole('button', { name: rowName({ title: 'Kept on top', project: project.name }) });
  await expect(row).toBeVisible();
  await expect(row).toContainText(project.name);
  // The tray has its own tone, on Home behind the names alone, and the other Threads start under it.
  const tone = () => pinned.evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
  await expect.poll(tone).not.toBe('rgba(0, 0, 0, 0)');
  const [box, below] = [(await pinned.boundingBox())!, (await rowOf(page, 'Below the tray').boundingBox())!];
  expect(below.y).toBeGreaterThanOrEqual(box.y + box.height);
  // Nothing stays pinned for the next case.
  await uam.api('POST', `/api/sessions/${kept}/unpin`);
  await expect(row).toHaveCount(0);
});

/** The row's tip, which spells out its status ("Finished, unread"). */
async function tipOf(page: Page, title: string) {
  await rowOf(page, title).hover();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText(title);
  const text = (await tip.textContent()) ?? '';
  await page.mouse.move(0, 0);
  await expect(tip).toBeHidden();
  return text;
}

test('opened at its bare address, as the installed app opens it, UAM comes back to the thread this browser showed last', async ({
  page,
  project,
  model,
}) => {
  model.reply('come back to me', 'Still here.');
  model.reply('a second thread', 'The other one.');
  await startThread(page, project, 'come back to me');
  await expect(conversation(page).getByText('Still here.')).toBeVisible();
  const first = page.url();
  expect(first).toMatch(/#task=/);
  await page.goto('/');
  await expect(page).toHaveURL(first);
  await expect(conversation(page).getByText('Still here.')).toBeVisible();
  // A link that names a view opens that view, and is then the one remembered.
  await startThread(page, project, 'a second thread');
  await expect(conversation(page).getByText('The other one.')).toBeVisible();
  const second = page.url();
  await page.goto(first);
  await expect(conversation(page).getByText('Still here.')).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(first);
  expect(second).not.toBe(first);
});

test('a Thread that finishes while another is open is unread until opened, in every browser alike', async ({
  browser,
  page,
  uam,
  project,
  model,
}) => {
  const other = await idleThread(uam.api, project, 'Quiet bystander');
  model.reply('slow late prompt', Array.from({ length: 8 }, (_, i) => `late line ${i + 1}`).join('\n\n'), {
    latency: 100,
    chunkSize: 4,
  });
  model.title('slow late prompt', 'Late worker');
  // A second browser that visited before the turn.
  const second = await browser.newContext({ baseURL: uam.url, viewport: { width: 1280, height: 900 } });
  try {
    expect((await second.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const elsewhere = await second.newPage();
    await openHome(elsewhere);
    await filterProject(elsewhere, project.name);

    await openHome(page);
    await filterProject(page, project.name);
    const url = await startThread(page, project, 'slow late prompt');
    await rowOf(page, 'Quiet bystander').click();
    await expect(page).toHaveURL(new RegExp(`#task=${other}$`));
    await expect(rowOf(page, 'Late worker')).toHaveAccessibleName(rowName({ state: 'Finished' }));
    expect(await tipOf(page, 'Late worker')).toContain('Finished, unread');
    await expect(rowOf(elsewhere, 'Late worker')).toHaveAccessibleName(rowName({ state: 'Finished' }));
    expect(await tipOf(elsewhere, 'Late worker')).toContain('Finished, unread');

    await rowOf(page, 'Late worker').click();
    await expect(page).toHaveURL(url);
    await expect(conversation(page).getByText('late line 8', { exact: true })).toBeVisible();
    await rowOf(page, 'Quiet bystander').click();
    expect(await tipOf(page, 'Late worker')).not.toContain('unread');
    await page.reload();
    expect(await tipOf(page, 'Late worker')).not.toContain('unread');
    // Opened in one browser, it is read in the other.
    expect(await tipOf(elsewhere, 'Late worker')).not.toContain('unread');
  } finally {
    await second.close();
  }
});

test('a row counts only the files its own Thread changed, at page load and when a turn ends', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.title('make the counted file', 'Counted thread');
  model.toolRound(
    'make the counted file',
    [
      {
        id: 'call_counted',
        name: 'create',
        arguments: { path: path.join(workdir, 'counted.txt'), file_text: 'counted\n' },
      },
    ],
    'Counted file made.',
  );
  model.reply('nothing more to change', 'Nothing changed.');
  await startThread(page, project, 'make the counted file');
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Counted file made.')).toBeVisible();
  const row = rowOf(page, 'Counted thread');
  await expect(row).not.toContainText('changed');
  expect(await tipOf(page, 'Counted thread')).toContain('1 file changed');

  // Work in the folder that is not the Thread's never counts, also after a reload.
  fs.writeFileSync(path.join(workdir, 'README.md'), '# Changed by hand\n');
  fs.writeFileSync(path.join(workdir, 'by-hand.txt'), 'by hand\n');
  await page.reload();
  expect(await tipOf(page, 'Counted thread')).toContain('1 file changed');
  await send(page, 'nothing more to change');
  await expect(conversation(page).getByText('Nothing changed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(await tipOf(page, 'Counted thread')).toContain('1 file changed');
  await expect(threads(page)).not.toContainText(/not committed|not pushed/);
});

test('Settled: settling while it is closed flashes its header; open, it lists all of them, the newest first, scrolling within a quarter of the height', async ({
  page,
  uam,
  project,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  // The shelf flash belongs to full motion. Minimal only animates live progress.
  await page.addInitScript(() => localStorage.setItem('uam.motion', 'on'));
  const names = Array.from({ length: 11 }, (_, i) => `Shelf ${String(i + 1).padStart(2, '0')}`);
  for (const name of names.slice(0, 10)) {
    const id = await idleThread(uam.api, project, name);
    await uam.api('POST', `/api/sessions/${id}/settle`, {});
  }
  await idleThread(uam.api, project, names[10]);
  await openHome(page);
  await filterProject(page, project.name);
  await openNewThread(page);
  const header = threads(page).getByRole('button', { name: /^Settled \d+/ });
  const shelfRow = (name: string) =>
    page
      .getByRole('list', { name: 'Settled threads', exact: true })
      .getByRole('button', { name: `${name} ${project.name}`, exact: true });
  await expect(header).toHaveAccessibleName('Settled 10');
  const [label, count, arrow] = await header.evaluate((el) => {
    // The word as it is drawn: the box of the title takes all the room that is left.
    const word = document.createRange();
    word.selectNodeContents(el.querySelector('.nd-row-title')!);
    return [word, el.querySelector('.nd-row-end')!, el.querySelector('.nd-row-fold')!].map((part) =>
      part.getBoundingClientRect().toJSON(),
    );
  });
  expect(count.left - label.right).toBeGreaterThan(arrow.left - count.right);
  expect(arrow.left - count.right).toBeLessThan(16);
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(shelfRow(names[9])).toBeHidden();

  // A row settled while the shelf is closed: its header flashes where it went.
  await (await settleOf(rowOf(page, names[10]))).click();
  await expect(header).toHaveAccessibleName('Settled 11');
  await expect(
    threads(page)
      .locator('[data-nd-flash]')
      .filter({ has: page.getByRole('button', { name: /^Settled \d+/ }) }),
  ).toHaveCount(1);

  await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
  for (const name of names) await expect(shelfRow(name)).toHaveCount(1);
  // Newest settled first; settled rows stay readable, quiet by colour and not by opacity.
  expect((await shelfRow(names[10]).boundingBox())!.y).toBeLessThan((await shelfRow(names[1]).boundingBox())!.y);
  expect(await shelfRow(names[5]).evaluate((el) => getComputedStyle(el).opacity)).toBe('1');

  // The open rows scroll on their own within a quarter of the window, at most 15rem (240px); the page itself does not scroll.
  const scroller = await shelfRow(names[0]).evaluate((el) => {
    let box = el.parentElement;
    while (box && getComputedStyle(box).overflowY !== 'auto') box = box.parentElement;
    return box ? { client: box.clientHeight, scroll: box.scrollHeight, window: window.innerHeight } : null;
  });
  expect(scroller).not.toBeNull();
  expect(scroller!.client).toBeLessThanOrEqual(Math.min(scroller!.window * 0.25, 240) + 1);
  expect(scroller!.scroll).toBeGreaterThan(scroller!.client);
  await shelfRow(names[10]).scrollIntoViewIfNeeded();
  await expect(shelfRow(names[0])).not.toBeInViewport();
  await shelfRow(names[0]).scrollIntoViewIfNeeded();
  await expect(shelfRow(names[0])).toBeInViewport();
  await expect(shelfRow(names[10])).not.toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(threads(page).getByRole('button', { name: /^Search threads/ })).toBeInViewport();

  await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(shelfRow(names[5])).toBeHidden();
});

test('from 3 characters search also lists the Threads whose conversation holds every word, from the CLI index', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('name a rare fruit', 'The answer is the quuxberry from the hills.');
  const url = await startThread(page, project, 'name a rare fruit');
  await expect(conversation(page).getByText('The answer is the quuxberry from the hills.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // Named by hand, so no name or title holds the words.
  await uam.api('PATCH', `/api/sessions/${url.split('#task=')[1]}`, { name: 'Fruit chat' });
  await openHome(page);

  const { list, search } = await openSearch(page);
  const found = foundIn(page, 'In conversations');
  await search.fill('Fr');
  await expect(list.getByRole('button', { name: rowName({ title: 'Fruit chat' }) })).toBeVisible();
  await expect(found).toHaveCount(0);
  await search.fill('quuxberry hills');
  // No name matches: the conversation is the one result.
  await expect(list.getByRole('heading', { level: 1, name: '1 result for “quuxberry hills”' })).toBeVisible();
  const hit = found.getByRole('button', { name: /^Fruit chat/ });
  await expect(hit).toBeVisible();
  await expect.poll(() => markedWords(page)).toContain('quuxberry');
  // Every word must be there.
  await search.fill('quuxberry valleys');
  await expect(list.getByRole('heading', { level: 1, name: 'Nothing found for “quuxberry valleys”' })).toBeVisible();
  await expect(found).toHaveCount(0);
  await search.fill('quuxberry hil');
  await hit.click();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('heading', { level: 1, name: 'Fruit chat' })).toBeVisible();
  await expect(list).toHaveCount(0);
});

test("changing a Thread's mode, effort or model leaves its time and its place in the list; a new title moves it", async ({
  page,
  uam,
  project,
}) => {
  await idleThread(uam.api, project, 'Settings row older');
  await idleThread(uam.api, project, 'Settings row newer');
  await openHome(page);
  await filterProject(page, project.name);
  const rows = threads(page).locator('[data-key]').filter({ hasText: 'Settings row' });
  const older = rows.filter({ hasText: 'Settings row older' });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Settings row newer');
  const time = older.locator('time');
  const before = await time.getAttribute('datetime');

  await rowOf(page, 'Settings row older').click();
  await pickMode(page, 'Allow all');
  await expect(modelButton(page)).toHaveAccessibleName(permits('Allow all'));
  await expect(time).toHaveAttribute('datetime', before!);
  await expect(rows.first()).toContainText('Settings row newer');

  const id = page.url().split('#task=')[1];
  await uam.api('PATCH', `/api/sessions/${id}`, { name: 'Settings row older, renamed' });
  await expect(rows.first()).toContainText('Settings row older, renamed');
  await expect(rows.first().locator('time')).not.toHaveAttribute('datetime', before!);
});

test('search names a Thread once, and its passages read as text without Markdown marks', async ({
  page,
  uam,
  project,
  model,
}) => {
  const start = async (prompt: string, reply: string, name: string) => {
    model.reply(prompt, reply);
    const url = await startThread(page, project, prompt);
    await expect(threadState(page, 'Finished')).toBeVisible();
    await uam.api('PATCH', `/api/sessions/${url.split('#task=')[1]}`, { name });
  };
  await start('name the pie', 'It is a plumquat pie.', 'Plumquat pie');
  await start('list the jams', '## Jams\n\n- **Plumquat** jam with `sugar`\n- Rose jam', 'Jam list');
  await openHome(page);
  const { list, search } = await openSearch(page);
  await search.fill('plumquat');
  const found = foundIn(page, 'In conversations');
  const hit = found.getByRole('button', { name: /^Jam list/ });
  await expect(hit).toContainText('Jams Plumquat jam with sugar Rose jam');
  await expect.poll(() => markedWords(page)).toEqual(['Plumquat', 'Plumquat']);
  // Its name is in the list above already.
  await expect(list.getByRole('button', { name: rowName({ title: 'Plumquat pie' }) })).toHaveCount(1);
  await expect(found).toHaveCount(1);
  // When every hit is above, there is no second list.
  await search.fill('plumquat pie');
  await expect(list.getByRole('button', { name: rowName({ title: 'Plumquat pie' }) })).toBeVisible();
  await expect(found).toHaveCount(0);
});

test("the draft picks where the Thread runs; a row's tip names the worktree's branch for a thread in its own worktree and the folder's for one in the folder", async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  model.title('run me in a worktree', 'Worktree row thread').reply('run me in a worktree', 'Running in the worktree.');
  // Made first, so it stays under the worktree's row: later activity there cannot move a row from under the pointer.
  await idleThread(uam.api, project, 'Folder row thread');
  await openHome(page);
  await filterProject(page, project.name);
  await newThread(page, project);
  await expect(placeButton(page)).toHaveAccessibleName('Place: Project folder on main');
  await pickPlace(page, /^New worktree with a new branch, from main /);
  await expect(placeButton(page)).toHaveAccessibleName('Place: New worktree from main');
  await send(page, 'run me in a worktree');
  await expect(conversation(page).getByText('Running in the worktree.')).toBeVisible();
  const trees = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: workdir })
    .toString()
    .split('\n\n')
    .slice(1)
    .filter(Boolean);
  expect(trees).toHaveLength(1);
  const branch = /^branch refs\/heads\/(.*)$/m.exec(trees[0])![1];
  expect(branch).toMatch(/^uam\//);
  // The row's name is the title, the Project, the state and the time; the branch is in its tip.
  await expect(rowOf(page, 'Worktree row thread')).toHaveAccessibleName(
    rowName({ title: 'Worktree row thread', project: project.name }),
  );
  expect(await tipOf(page, 'Worktree row thread')).toContain(branch);
  expect(execFileSync('git', ['branch', '--show-current'], { cwd: workdir }).toString().trim()).toBe('main');
  // A Thread in the folder is on the folder's branch (main, which has no origin to call it the default): only its tip names it.
  await expect(rowOf(page, 'Folder row thread')).toHaveAccessibleName(
    rowName({ title: 'Folder row thread', project: project.name, state: 'Idle' }),
  );
  await rowOf(page, 'Folder row thread').hover();
  await expect(page.getByRole('tooltip')).toContainText('main');
});

test('the search and New thread share one header row beside a thread, on Home and on a phone', async ({
  page,
  uam,
  project,
}) => {
  await idleThread(uam.api, project, 'Header thread');
  await openHome(page);
  const create = threads(page).getByRole('button', { name: 'New thread', exact: true }).first();
  const button = threads(page).getByRole('button', { name: /^Search threads/ });
  const field = threads(page).getByRole('searchbox', { name: 'Search threads' });
  const check = async (search: Locator) => {
    await expect(create).toHaveText('');
    const left = (await search.boundingBox())!;
    const right = (await create.boundingBox())!;
    const side = (await threads(page).boundingBox())!;
    expect(Math.abs(left.y + left.height / 2 - (right.y + right.height / 2))).toBeLessThanOrEqual(1);
    expect(left.x).toBeGreaterThanOrEqual(side.x);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(side.x + side.width);
    return [left.x, right.x];
  };
  const onHome = await check(field);
  // With a project chosen, its name follows.
  await filterProject(page, project.name);
  await rowOf(page, 'Header thread').click();
  await expect(button).toHaveText(project.name);
  await button.hover();
  await expect(page.getByRole('tooltip')).toContainText(project.name);
  await filterProject(page, 'All projects');
  await rowOf(page, 'Header thread').click();
  await expect(button).toHaveText('Search');
  // As a thread opens, New thread does not move.
  expect((await check(button))[1]).toBe(onHome[1]);
  await button.hover();
  await expect(page.getByRole('tooltip')).toContainText('Search');
  await create.hover();
  await expect(page.getByRole('tooltip')).toContainText('New thread');
  // A project's row has the name over its folder.
  const projects = await openProjects(page);
  await expect(projects.getByRole('button', { name: new RegExp(`^${project.name} `) })).toContainText(project.dir);
  await page.keyboard.press('Escape');
  await expect(projects).toBeHidden();
  // The search names its keys.
  await field.fill('Header');
  await expect(threads(page).getByText('Enter opens the marked one, ↑ and ↓ choose, Esc goes back')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('');
  // The page of a new Thread has the Projects below its field, each on one line with its folder.
  await openNewThread(page);
  const row = await projectRow(page, project);
  await expect(row).toContainText(project.dir);
  await expect(page.getByRole('button', { name: /^Add a project/ })).toBeVisible();
  await page.getByRole('button', { name: 'Start: now', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /^On a schedule: new routine/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await openRoutines(page);
  await expect(page).toHaveURL(/#routines$/);
  await toPhone(page);
  await homeButton(page).click();
  await check(field);
});

test('below 960px the rail stays beside a thread: from 760px the sidebar opens into a column, below that over the content', async ({
  page,
  uam,
  project,
}) => {
  // While a Thread works, the toggle opens a list of those that do, and Esc closes that first.
  await stopThreads(uam);
  await idleThread(uam.api, project, 'Band thread');
  await idleThread(uam.api, project, 'Band other');
  const saved = () => page.evaluate(() => localStorage.getItem('uam.sidebar'));
  const width = async () => (await page.getByRole('main').boundingBox())!.width;
  const show = page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: /^Show sidebar/ });

  // 945px: the sidebar starts collapsed to the 48px rail and opens into a column, as on desktop.
  await page.setViewportSize({ width: 945, height: 1040 });
  await openHome(page);
  await rowOf(page, 'Band other').click();
  await expect(show).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Threads' })).toHaveCount(0);
  await expect.poll(width).toBe(945 - 48);
  await show.click();
  await expect.poll(width).toBe(945 - 320);
  await expect(page.getByRole('separator', { name: 'Threads' })).toBeVisible();
  await page.getByRole('main').click({ position: { x: 300, y: 400 } });
  await expect.poll(width).toBe(945 - 320);
  await threads(page)
    .getByRole('button', { name: /^Hide sidebar/ })
    .click();
  await expect.poll(width).toBe(945 - 48);
  // The band's start-collapsed default and its toggles leave the saved desktop state alone.
  expect(await saved()).toBeNull();

  // 700px: the sidebar lays over the rail and the content, which keeps its width.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect.poll(width).toBe(700 - 48);
  await show.click();
  await expect(threads(page)).toBeInViewport();
  const panel = (await threads(page).boundingBox())!;
  expect(panel.x).toBe(0);
  expect(panel.width).toBeGreaterThanOrEqual(319);
  await expect.poll(width).toBe(700 - 48);
  await expect(page.getByRole('separator', { name: 'Threads' })).toHaveCount(0);
  // Esc, a press outside and picking a Thread each close it.
  await page.keyboard.press('Escape');
  await expect(show).toBeVisible();
  await show.click();
  await expect(show).toBeHidden();
  await page.mouse.click(600, 400);
  await expect(show).toBeVisible();
  // With a tip open inside it, one Esc still closes it.
  await show.click();
  await threads(page)
    .getByRole('button', { name: /^New thread/ })
    .hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(show).toBeVisible();
  await show.click();
  await rowOf(page, 'Band thread').click();
  await expect(show).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Band thread' })).toBeVisible();
  expect(await saved()).toBeNull();

  // Back at 960px the desktop default (open) returns.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(width).toBe(1280 - 320);
});

test('opening and closing the sidebar over the content shows no tip on the toggle focus moves to; Tab still does', async ({
  page,
  uam,
  project,
}) => {
  // While a Thread works, the toggle opens a list of those that do in place of its tip.
  await stopThreads(uam);
  const tip = page.getByRole('tooltip');
  // Waits past the 400 ms hover delay for a tip that must not show.
  const noTip = async () =>
    expect(
      await tip.waitFor({ state: 'visible', timeout: 700 }).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  await page.setViewportSize({ width: 700, height: 900 });
  await openHome(page);
  await newThread(page, project);
  const show = page.getByRole('button', { name: /^Show sidebar/ }).first();
  await show.click();
  await expect(threads(page)).toBeInViewport();
  await noTip();
  await page.keyboard.press('Escape');
  await expect(show).toBeVisible();
  await noTip();
  // Focus is back on the toggle: moving off it and back with the keyboard shows its tip.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(tip).toContainText('Show sidebar');
});

test('a long Settled shelf lists every row, the oldest reachable at its end', async ({ page, uam, project }) => {
  const names = Array.from({ length: 55 }, (_, i) => `Bulk ${String(i + 1).padStart(2, '0')}`);
  for (const name of names) {
    const id = await idleThread(uam.api, project, name);
    await uam.api('POST', `/api/sessions/${id}/settle`, {});
  }
  // Without an active thread, Home has the settled ones in the list itself.
  await idleThread(uam.api, project, 'Active beside');
  await openHome(page);
  await filterProject(page, project.name);
  await rowOf(page, 'Active beside').click();
  const header = threads(page).getByRole('button', { name: 'Settled 55' });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  const shelfRow = (name: string) =>
    page
      .getByRole('list', { name: 'Settled threads', exact: true })
      .getByRole('button', { name: `${name} ${project.name}`, exact: true });
  // The list draws more rows as you come near its end: the End key, or scrolling, brings the last one.
  await shelfRow(names[54]).focus();
  await page.keyboard.press('End');
  await expect(shelfRow(names[0])).toBeFocused();
  await expect(shelfRow(names[0])).toBeInViewport();
  // Only the rows near the view are in the page: the keys go through every one of them.
  for (const name of names.slice(1)) {
    await page.keyboard.press('ArrowUp');
    await expect(shelfRow(name)).toBeFocused();
  }
});

test('a wheel scroll over the list closes the open row tip, and the rows it brings under the pointer open none', async ({
  page,
  uam,
  project,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const names = Array.from({ length: 24 }, (_, i) => `Wheel ${String(i + 1).padStart(2, '0')}`);
  for (const name of names) await idleThread(uam.api, project, name);
  await openHome(page);
  await filterProject(page, project.name);
  const tip = page.getByRole('tooltip');
  await rowOf(page, names[23]).hover();
  await expect(tip).toContainText(names[23]);
  await page.mouse.wheel(0, 300);
  await expect(tip).toBeHidden();
  // The pointer now rests on another row; a still pointer over moved rows opens no tip in a hover delay and more.
  const opened = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const shown = () => !!document.querySelector('[role="tooltip"]');
        const watch = new MutationObserver(() => {
          if (!shown()) return;
          watch.disconnect();
          resolve(true);
        });
        watch.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => {
          watch.disconnect();
          resolve(shown());
        }, 600);
      }),
  );
  expect(opened).toBe(false);
  // A pointer that moves onto a row gets its tip as before.
  await page.mouse.move(0, 0);
  await rowOf(page, names[20]).hover();
  await expect(tip).toContainText(names[20]);
});

test('typing right after choosing another Thread never lands in the one being left', async ({ page, uam, project }) => {
  const left = await idleThread(uam.api, project, 'Switch from');
  await idleThread(uam.api, project, 'Switch to');
  await page.goto(`/#task=${left}`);
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toBeEnabled();
  await rowOf(page, 'Switch to').click();
  await page.keyboard.type('typed after the switch');
  await expect(page.getByRole('heading', { level: 1, name: 'Switch to' })).toBeVisible();
  await rowOf(page, 'Switch from').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Switch from' })).toBeVisible();
  await expect(message).toHaveValue('');
});
