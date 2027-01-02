// The thread's menu (docs/guide/threads.md): few rows, in one order in every state, with two submenus; and what left it,
// each in its own place. The state in the header is in shell-settle-suggestion.spec.ts, Suggest a title in the header in
// first-thread.spec.ts, the MCP servers in settings-mcp.spec.ts and Close conversation in nav-shell.spec.ts.
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  openHome,
  rowName,
  startThread,
  test,
  threadState,
  type Project,
  homeButton,
  threadList,
} from './harness';
import { git } from './workspace-helpers';

const actions = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Thread actions' });
/** The menu, and the submenu once one is open. */
const menus = (page: Page) => page.getByRole('menu');
/** Each row in words, with what stands muted at its end after a bar. */
const rows = (menu: Locator) =>
  menu.getByRole('menuitem').evaluateAll((all) =>
    all.map((row) => {
      // Read each piece of text once, even when the label has a wrapper for its icon.
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const words: string[] = [];
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent?.trim();
        if (text) words.push(text);
      }
      // A thread on its own says what the entry does; one in a group, or beside groups, names the submenu.
      return words.join(' | ').replace('Put in a new group…', 'Group');
    }),
  );

/** A Project whose origin is a web host: its Threads have pages on the web. */
async function linkedProject(uam: { api: (m: string, r: string, b?: unknown) => Promise<unknown> }, dir: string) {
  git(dir, 'remote', 'add', 'origin', 'git@github.com:example/site.git');
  return (await uam.api('POST', '/api/projects', { dir })) as Project;
}

test('the menu has the same rows in the same order in every state, and its submenus open with the mouse and the arrow keys', async ({
  page,
  uam,
  workdir,
  model,
}) => {
  const project = await linkedProject(uam, workdir);
  model.title('make the menu file', 'Menu thread');
  model.toolRound(
    'make the menu file',
    [{ id: 'call_menu', name: 'create', arguments: { path: path.join(workdir, 'menu.txt'), file_text: 'x\n' } }],
    'Menu file made.',
  );
  await startThread(page, project, 'make the menu file');
  await expect(page.getByRole('heading', { level: 1, name: 'Menu thread' })).toBeVisible();
  const menu = menus(page).first();
  const middle = ['Run again', 'Open on the web', 'Export as Markdown', 'Project settings…'];
  const expectRows = async (want: string[]) => {
    await actions(page).click();
    await expect.poll(() => rows(menu)).toEqual(want);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  };

  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await expectRows(['Pin', 'Rename', 'Group', 'Changes', 'Files', ...middle, 'Settle | answer first', 'Archive']);
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const finished = [
    'Pin',
    'Rename',
    'Group',
    'Changes | 1 file',
    'Files',
    ...middle,
    'Settle',
    'Check for settling',
    'Archive',
  ];
  await expectRows(finished);

  // The mouse: on a row its submenu opens, the pointer goes into it, and a press runs the entry.
  await actions(page).click();
  await menu.getByRole('menuitem', { name: 'Run again' }).hover();
  await expect(menus(page)).toHaveCount(2);
  expect(await rows(menus(page).last())).toEqual(['With the same model', 'With another model…']);
  await menus(page).last().getByRole('menuitem', { name: 'With another model…' }).click();
  await expect(menus(page)).toHaveCount(0);
  // The dialog has the focus, and gives it back to the menu's button.
  const again = page.getByRole('dialog');
  await expect(again).toBeVisible();
  await expect.poll(() => again.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(again).toBeHidden();
  await expect(actions(page)).toBeFocused();

  // The arrow keys: right opens it on its first entry, left goes back to its row. Esc closes one menu at a time.
  await actions(page).focus();
  await page.keyboard.press('Enter');
  const web = menu.getByRole('menuitem', { name: 'Open on the web' });
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  for (let i = 0; i < finished.indexOf('Open on the web'); i++) await page.keyboard.press('ArrowDown');
  await expect(web).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(menus(page)).toHaveCount(2);
  await expect(menus(page).last().getByRole('menuitem').first()).toBeFocused();
  expect(await rows(menus(page).last())).toEqual([expect.stringMatching(/^Branch /), 'Project']);
  await page.keyboard.press('ArrowLeft');
  await expect(menus(page)).toHaveCount(1);
  await expect(web).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menus(page)).toHaveCount(0);
  await expect(actions(page)).toBeFocused();

  // The row in the sidebar has the same, without what only the open Thread knows.
  const row = page.getByRole('list', { name: 'Unsettled threads' }).getByRole('button', {
    name: rowName({ title: 'Menu thread', project: project.name }),
  });
  await row.click({ button: 'right' });
  await expect
    .poll(() => rows(menu))
    .toEqual(['Pin', 'Rename', 'Group', 'Run again', 'Export as Markdown', 'Settle', 'Archive']);
  await menu.getByRole('menuitem', { name: 'Run again' }).hover();
  await expect(menus(page)).toHaveCount(2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menus(page)).toHaveCount(0);

  const id = page.url().split('#task=')[1];
  await uam.api('POST', `/api/sessions/${id}/settle`, { force: true });
  await expect(page.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible();
  await expectRows(['Rename', 'Changes | 1 file', 'Files', ...middle, 'Reopen', 'Archive']);
  await uam.api('POST', `/api/sessions/${id}/archive`, { force: true });
  await expect(page.getByRole('button', { name: 'Unarchive', exact: true })).toBeVisible();
  await expectRows(['Rename', 'Changes | 1 file', 'Files', ...middle, 'Unarchive', 'Delete']);
});

test("Suggest a title in the sidebar's name field ends the edit and leaves out what is half typed", async ({
  page,
  project,
  model,
}) => {
  // The second request carries the reply, so its script goes first.
  model
    .title('The kettle is on.', 'Kettle on the stove')
    .reply('put the kettle on', 'The kettle is on.')
    .title('put the kettle on', 'Kettle');
  await startThread(page, project, 'put the kettle on');
  await expect(page.getByRole('heading', { level: 1, name: 'Kettle', exact: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const list = page.getByRole('navigation', { name: 'Threads' });
  await list
    .getByRole('button', { name: rowName({ title: 'Kettle', project: project.name }) })
    .click({ button: 'right' });
  await menus(page).getByRole('menuitem', { name: 'Rename' }).click();
  const field = list.getByRole('textbox', { name: 'Thread name' });
  await field.fill('Half ty');
  await list.getByRole('button', { name: 'Suggest a title' }).click();
  await expect(field).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Kettle on the stove' })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });

  test('the first long press on a row, made before the code of its menu is here, opens the menu, and its lift is no press', async ({
    page,
    project,
    model,
  }) => {
    model.reply('press me long', 'Pressed.').title('press me long', 'First press');
    await startThread(page, project, 'press me long');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(/\/assets\/(?:menu|behindHome)-[\w-]+\.js$/, async (route) => {
      await answered;
      await route.continue();
    });
    await openHome(page);
    const row = threadList(page).getByRole('button', {
      name: rowName({ title: 'First press', project: project.name }),
    });
    // Measured once it can take a press.
    await row.tap({ trial: true });
    const box = (await row.boundingBox())!;
    const finger = { x: Math.round(box.x + 60), y: Math.round(box.y + box.height / 2) };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
    answer();
    const menu = menus(page).first();
    await menu.getByRole('menuitem').first().tap({ trial: true });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // It still stands there, and nothing under the finger was pressed.
    await expect(menu.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menus(page)).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect(page).not.toHaveURL(/#task=/);
  });

  test('each row of the menu and of its submenus is inside the window; the project settings are in the menu', async ({
    page,
    uam,
    workdir,
    model,
  }) => {
    const project = await linkedProject(uam, workdir);
    model.reply('a phone menu', 'Phone reply.');
    await startThread(page, project, 'a phone menu');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(homeButton(page)).toBeVisible();

    const inside = async (menu: Locator) => {
      // It grows in: measured once it stands still.
      await menu.getByRole('menuitem').first().tap({ trial: true });
      const boxes = await menu.getByRole('menuitem').evaluateAll((all) =>
        all.map((row) => {
          const r = row.getBoundingClientRect();
          return {
            row: row.textContent,
            in: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          };
        }),
      );
      expect(boxes.filter((b) => !b.in)).toEqual([]);
    };
    const menu = menus(page).first();
    for (const [name, want] of [
      ['Run again', ['With the same model', 'With another model…']],
      ['Open on the web', [expect.stringMatching(/^Branch /), 'Project']],
    ] as const) {
      await actions(page).tap();
      await expect
        .poll(() => rows(menu))
        .toEqual([
          'Pin',
          'Rename',
          'Group',
          'Changes',
          'Files',
          'Run again',
          'Open on the web',
          'Export as Markdown',
          'Open terminal',
          'Agent and MCP servers',
          'Project settings…',
          'Settle',
          'Check for settling',
          'Archive',
        ]);
      await inside(menu);
      await menu.getByRole('menuitem', { name }).tap();
      await expect(menus(page)).toHaveCount(2);
      expect(await rows(menus(page).last())).toEqual(want);
      await inside(menus(page).last());
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(menus(page)).toHaveCount(0);
    }

    await actions(page).tap();
    await menu.getByRole('menuitem', { name: 'Project settings…' }).tap();
    await expect(page.getByRole('region', { name: 'Edit project', exact: true })).toBeVisible();
  });
});
