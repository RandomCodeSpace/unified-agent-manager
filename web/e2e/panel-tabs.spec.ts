import { openOutput } from './activity-helpers';
// The four tabs at the right of the conversation (docs/guide/conversation.md, "Side panels").
import path from 'node:path';
import type { Locator } from '@playwright/test';
import {
  closePanel,
  conversation,
  expect,
  newThread,
  panel,
  panelShows,
  panelTab,
  send,
  test,
  threadState,
  toPhone,
} from './harness';
import {
  changeList,
  changeRow,
  changedFile,
  changedLines,
  changesPanel,
  fileAction,
  openChanges,
  startYoloThread,
} from './workspace-helpers';

const lines = (word: string) => Array.from({ length: 200 }, (_, i) => `${word} ${i + 1}\n`).join('');

/** How far the text of a panel, in its one box that scrolls, is down. */
const place = (part: Locator) =>
  part.evaluate((el) => Math.max(...[el, ...el.querySelectorAll('*')].map((e) => Math.round(e.scrollTop))));

/** The panel has these beside the conversation, whatever is open. */
const TABS = [/^Work/, /^Changes/, 'Files', /^Terminal/];

/** Turns the wheel over it, and returns where that brought it. */
async function scroll(part: Locator) {
  const before = await place(part);
  await part.hover();
  await part.page().mouse.wheel(0, 600);
  await expect.poll(() => place(part)).toBeGreaterThan(before + 400);
  return place(part);
}

test('Changes and Files are two of the four tabs: each comes back where it was left, and the conversation does not move', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  model.toolRound(
    'write two long files',
    [
      { id: 'call_first', name: 'create', arguments: { path: path.join(workdir, 'a.txt'), file_text: 'short\n' } },
      {
        id: 'call_long',
        name: 'create',
        arguments: { path: path.join(workdir, 'long.txt'), file_text: lines('line') },
      },
      {
        id: 'call_notes',
        name: 'create',
        arguments: { path: path.join(workdir, 'notes.txt'), file_text: lines('note') },
      },
    ],
    'Wrote `long.txt` and `notes.txt`.',
  );
  await startYoloThread(page, project, 'write two long files');
  const conv = conversation(page);
  await expect(conv.getByText(/^Wrote/)).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await openChanges(page);
  const changes = await changesPanel(page);
  const long = await changedFile(changes, 'long.txt');
  await expect(long).toContainText('line 2');
  // The four tabs are there, also those with nothing open.
  await expect(page.getByRole('tab')).toHaveText(TABS);
  const inChanges = await scroll(changedLines(changes));
  const link = conv.getByRole('link', { name: 'Open notes.txt', exact: true });
  const beside = await link.boundingBox();

  await link.click();
  const file = panelShows(page, 'Files', 'notes.txt');
  await expect(file).toContainText('note 2');
  await expect(changes).toBeHidden();
  await expect(page.getByRole('tab')).toHaveText(['Work', /^Changes\s*(?:401 added\s*)?\+401$/, 'Files', 'Terminal']);
  // The edge follows the pointer, and a double click puts it back.
  const width = async () => (await file.boundingBox())!.width;
  const edge = file.getByRole('separator', { name: 'Files' });
  const [wide, grip] = [await width(), (await edge.boundingBox())!];
  await page.mouse.move(grip.x + grip.width / 2, 400);
  await page.mouse.down();
  await page.mouse.move(grip.x - 100, 400, { steps: 5 });
  await expect.poll(width).toBeGreaterThan(wide + 80);
  await page.mouse.up();
  await edge.dblclick();
  await expect.poll(width).toBe(wide);
  const inFile = await scroll(file);

  await panelTab(page, 'Changes').click();
  await expect(long).toBeVisible();
  await expect(file).toBeHidden();
  expect(await place(changedLines(changes))).toBe(inChanges);
  await page.keyboard.press('ArrowRight');
  await expect(file).toBeVisible();
  await expect(panelTab(page, 'Files')).toBeFocused();
  expect(await place(file)).toBe(inFile);
  expect(await link.boundingBox()).toEqual(beside);

  // Work is as wide as the file, and the conversation stays where it is.
  const work = panel(page, 'Work');
  await page.keyboard.press('Home');
  await expect(work).toBeVisible();
  await expect(panelTab(page, 'Work')).toBeFocused();
  expect((await work.boundingBox())!.width).toBe(wide);
  expect(await link.boundingBox()).toEqual(beside);
  await page.keyboard.press('End');
  await expect(panel(page, 'Terminal')).toBeVisible();
  await expect(panelTab(page, 'Terminal')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(file).toBeVisible();
  expect(await place(file)).toBe(inFile);

  // No key takes a tab away; Esc closes the panel, and the file is there again with its tab.
  await page.keyboard.press('Delete');
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(file).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(file).toHaveCount(0);
  await expect(work).toBeVisible();
  await expect.poll(async () => (await work.boundingBox())!.width).toBe(312);
  await openChanges(page);
  await panelTab(page, 'Files').click();
  await expect(file).toContainText('note 2');
  await expect.poll(() => place(file)).toBe(inFile);
});

test("what the work column opens comes in its own tab, and the column's button goes between Work and the tab before it", async ({
  page,
  project,
  model,
  workdir,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  model.toolRound(
    'write and count',
    [
      { id: 'call_file', name: 'create', arguments: { path: path.join(workdir, 'a.txt'), file_text: 'a\n' } },
      {
        id: 'call_bg',
        name: 'bash',
        arguments: { command: 'seq 1 400; sleep 60', description: 'Count to 400', mode: 'async', detach: true },
      },
    ],
    'Wrote and started.',
  );
  await startYoloThread(page, project, 'write and count');
  await expect(conversation(page).getByText('Wrote and started.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const column = panel(page, 'Work');
  const button = page.getByRole('button', { name: 'Work column' });
  const tab = page.getByRole('tab');
  const openIn = (name: RegExp) => column.getByRole('button', { name }).click();

  await openIn(/^Changes .*Show them$/);
  await expect(panel(page, 'Changes')).toBeVisible();
  await expect(column).toBeHidden();
  await button.click();
  await expect(column).toBeVisible();
  await expect(panelTab(page, 'Work')).toHaveAttribute('aria-selected', 'true');
  await openOutput(page, 'Count to 400');
  const output = panelShows(page, 'Terminal', /Count to 400/).getByRole('group', {
    name: 'Output of seq 1 400; sleep 60',
  });
  await expect(output).toContainText('400');
  await expect(tab).toHaveText(TABS);
  await expect(panelTab(page, 'Terminal')).toHaveAttribute('aria-selected', 'true');
  // Not with the wheel: for a moment after it no tip opens.
  const left = await output.evaluate((el) => {
    el.scrollTop = 600;
    return el.scrollTop;
  });
  expect(left).toBeGreaterThan(400);

  // Work and back: the output is at the place where it was left.
  await button.click();
  await expect(column).toBeVisible();
  await expect(page.getByRole('tab', { selected: true })).toHaveText('Work');
  await page.mouse.move(700, 500);
  await button.hover();
  await expect(page.getByText('Back to Terminal')).toBeVisible();
  await button.click();
  await expect(column).toBeHidden();
  await expect(output).toBeVisible();
  await expect.poll(() => output.evaluate((el) => el.scrollTop)).toBe(left);

  // Esc in the message box is not for the panels.
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.press('Escape');
  await expect(output).toBeVisible();

  // Closing the panel gives the column back.
  await button.click();
  await openIn(/^Changes .*Show them$/);
  await expect(page.getByRole('tab', { selected: true })).toHaveText(/^Changes/);
  await closePanel(page);
  await expect(tab).toHaveCount(0);
  await expect(column).toBeVisible();
});

test('a page behind another tab rests, and comes back as the reader left it', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const busy = `<!doctype html><input aria-label="Name"><p id="ticks">0</p><script>
    const ticks = document.getElementById('ticks');
    setInterval(() => (ticks.textContent = Number(ticks.textContent) + 1), 50);
  </script>`;
  model.toolRound(
    'write a page',
    [{ id: 'call_page', name: 'create', arguments: { path: path.join(workdir, 'busy.html'), file_text: busy } }],
    'Wrote `busy.html`.',
  );
  await startYoloThread(page, project, 'write a page');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openChanges(page);
  const changes = await changesPanel(page);
  await conversation(page).getByRole('link', { name: 'Open busy.html', exact: true }).click();
  // Found also while its tab is behind the other one.
  const frame = page.getByTitle('Preview busy.html');
  const view = frame.contentFrame();
  const ticks = async () => Number(await view.locator('#ticks').textContent());
  await view.getByRole('textbox', { name: 'Name' }).fill('half a form');
  await expect.poll(ticks).toBeGreaterThan(2);

  await panelTab(page, 'Changes').click();
  await expect(changes).toBeVisible();
  await expect(frame).toBeHidden();
  /** How often it ticks in the time of ten ticks. */
  const pace = async () => {
    const before = await ticks();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    return (await ticks()) - before;
  };
  await expect.poll(pace).toBe(0);
  const rested = await ticks();

  await panelTab(page, 'Files').click();
  await expect(view.getByRole('textbox', { name: 'Name' })).toHaveValue('half a form');
  expect(await ticks()).toBeGreaterThanOrEqual(rested);
  await expect.poll(pace).toBeGreaterThan(2);
});

test('a comment that is not written to its end outlives six open files, another thread and a narrow window; the sixth file replaces the one not looked at for the longest', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const names = ['one.txt', 'two.txt', 'three.txt', 'four.txt', 'five.txt', 'six.txt'];
  model.toolRound(
    'write seven files',
    ['long.txt', ...names].map((name, i) => ({
      id: `call_${i}`,
      name: 'create',
      arguments: { path: path.join(workdir, name), file_text: lines(name) },
    })),
    `Wrote ${names.map((name) => `\`${name}\``).join(', ')}.`,
  );
  model.reply('say hello', 'Hello.');
  const first = await startYoloThread(page, project, 'write seven files');
  const conv = conversation(page);
  await expect(conv.getByText(/^Wrote/)).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await openChanges(page);
  const changes = await changesPanel(page);
  const long = await changedFile(changes, 'long.txt');
  await expect(long).toContainText('long.txt 2');
  await scroll(changedLines(changes));
  const box = long.getByRole('textbox', { name: 'Comment on line 60' });
  await long.getByRole('button', { name: 'Comment on line 60', exact: true }).click();
  await expect(box).toBeFocused();
  await box.fill('Say why it is so long');
  const there = async () => {
    await expect(box).toHaveValue('Say why it is so long');
    await expect(box).toBeInViewport();
    await expect(box).not.toBeFocused();
  };

  const open = async (name: string) => {
    await conv.getByRole('link', { name: `Open ${name}`, exact: true }).click();
    await expect(panelShows(page, 'Files', name)).toContainText(`${name} 2`);
  };
  /** The files that the menu of the name at the top offers, of which `shown` is marked. */
  const offers = async (shown: string, all: string[]) => {
    await panelShows(page, 'Files', shown)
      .getByRole('button', { name: /, choose another file$/ })
      .click();
    const files = page.getByRole('menu').getByRole('group', { name: 'Open files' }).getByRole('menuitemradio');
    await expect(files).toHaveCount(all.length);
    for (const [i, name] of all.entries()) await expect(files.nth(i)).toHaveAccessibleName(new RegExp(`^${name}`));
    await expect(files.and(page.getByRole('menuitemradio', { checked: true }))).toHaveText(new RegExp(`^${shown}`));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  for (const name of names.slice(0, 5)) await open(name);
  await offers('five.txt', names.slice(0, 5));
  // Looked at again, the first file stays, and the sixth takes the place of the second.
  await open('one.txt');
  await open('six.txt');
  const kept = ['one.txt', 'six.txt', 'three.txt', 'four.txt', 'five.txt'];
  await offers('six.txt', kept);
  await panelTab(page, 'Changes').click();
  await there();

  await newThread(page, project);
  await send(page, 'say hello');
  await expect(conv.getByText('Hello.')).toBeVisible();
  const go = (url: string) => page.evaluate((hash) => (location.hash = hash), new URL(url).hash);
  const width = (px: number) => page.setViewportSize({ width: px, height: 800 });
  const second = page.url();
  await go(first);
  await expect(panelTab(page, 'Changes')).toHaveAttribute('aria-selected', 'true');
  await there();

  // Narrow, the file in front lies over the page, and Changes behind it is gone from the page.
  await panelTab(page, 'Files').click();
  await offers('six.txt', kept);
  await width(900);
  await expect(page.getByRole('dialog', { name: 'Files', exact: true })).toContainText('six.txt 2');
  await expect(page.getByRole('tab')).toHaveCount(0);
  await width(1440);
  await expect(page.getByRole('tab')).toHaveText(TABS);
  await panelTab(page, 'Changes').click();
  await there();

  // A visit in a narrow window shows no panel, and forgets nothing that is open in it.
  await go(second);
  await expect(conv.getByText('Hello.')).toBeVisible();
  await width(900);
  await go(first);
  await expect(conv.getByText(/^Wrote/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await width(1440);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await openChanges(page);
  await there();
  await panelTab(page, 'Files').click();
  await offers('six.txt', kept);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test('the tabs have room for a finger, and a phone shows one thing at a time, no wider than the page', async ({
    page,
    project,
    model,
    workdir,
  }) => {
    await page.setViewportSize({ width: 1440, height: 800 });
    const names = ['notes.txt', 'a-file-with-a-long-name-that-no-narrow-tab-holds.txt'];
    model.toolRound(
      'write two files',
      names.map((name, i) => ({
        id: `call_${i}`,
        name: 'create',
        arguments: { path: path.join(workdir, name), file_text: lines(name) },
      })),
      `Wrote \`${names[0]}\` and \`${names[1]}\`; see \`${names[0]}:150\`.`,
    );
    await startYoloThread(page, project, 'write two files');
    const conv = conversation(page);
    await expect(conv.getByText(/^Wrote/)).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const link = (name: string) => conv.getByRole('link', { name: `Open ${name}`, exact: true });
    /** How much wider than the window the page is. */
    const over = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

    await link(names[0]).tap();
    await expect(panelShows(page, 'Files', names[0])).toContainText(`${names[0]} 2`);
    await link(names[1]).tap();
    const tab = page.getByRole('tab');
    await expect(tab).toHaveText(TABS);
    const buttons = ['Full width', 'Close the panel', 'All files', 'File actions'].map((name) =>
      page.getByRole('button', { name, exact: true }),
    );
    for (const part of [...(await tab.all()), ...buttons]) {
      const box = (await part.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    // A link to a line of the file that is open behind this one shows it again, at that line.
    await link(`${names[0]} at line 150`).tap();
    await expect(panelShows(page, 'Files', names[0])).toBeVisible();
    const cited = page.locator('[role="listitem"][aria-current="location"]').filter({ visible: true });
    await expect(cited).toHaveText(`${names[0]} 150`);
    await expect(cited).toHaveAttribute('data-nd-kind', 'added');
    await expect(cited).toBeInViewport();
    expect(await over()).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Close the panel' }).tap();
    await expect(tab).toHaveCount(0);

    await toPhone(page);
    for (const name of [names[1], `${names[0]} at line 150`]) {
      await link(name).tap();
      const sheet = page
        .getByRole('dialog', { name: 'Files', exact: true })
        .filter({ has: page.getByRole('heading', { level: 2, name: name.split(' ')[0] }) });
      await expect(sheet).toContainText(`${name.split(' ')[0]} 1`);
      await expect(tab).toHaveCount(0);
      // It slides in.
      await expect.poll(async () => (await sheet.boundingBox())!.x).toBe(0);
      expect(Math.round((await sheet.boundingBox())!.width)).toBe(390);
      expect(await over()).toBeLessThanOrEqual(0);
      if (name.includes('line')) await expect(cited).toBeInViewport();
      // Back closes it first.
      await page.goBack();
      await expect(sheet).toHaveCount(0);
      await expect(conv.getByText(/^Wrote/)).toBeVisible();
    }
    // Changes with its list open (two entries in the history) gives way to a file whole: one Back closes it, no other
    // panel comes in its place, and no entry is left.
    const entries = () =>
      page.evaluate(() => (history.state as { ndPopups?: { depth: number } } | null)?.ndPopups?.depth ?? 0);
    const thread = page.url();
    await openChanges(page);
    const changes = page.getByRole('dialog', { name: 'Changes' });
    await changeList(changes);
    await expect.poll(entries).toBe(2);
    await changeRow(changes, names[0]).tap();
    await expect.poll(entries).toBe(1);
    await fileAction(page, changes.getByRole('group', { name: names[0], exact: true }), names[0], 'Open file');
    await expect(page.getByRole('dialog', { name: 'Files', exact: true })).toContainText(`${names[0]} 2`);
    await expect(changes).toHaveCount(0);
    await expect.poll(entries).toBe(1);
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(entries).toBe(0);
    expect(page.url()).toBe(thread);
  });
});
