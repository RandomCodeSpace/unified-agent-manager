// The file preview beside the conversation: a Markdown file rendered or as source, and reloading when the file changes.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from '@playwright/test';
import {
  conversation,
  expect,
  send,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  panel as panelOf,
  panelShows,
} from './harness';
import { threadId, yolo } from './transcript-helpers';

test('a Markdown preview renders and toggles to source, reloads in place when a tool edits the file, and Read again reads other changes', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const file = path.join(workdir, 'notes.md');
  model.toolRound(
    'write notes',
    [
      {
        id: 'call_md',
        name: 'create',
        arguments: {
          path: file,
          file_text:
            '# Notes title\n\n- first point\n- second point\n\n| Run | Time |\n|---|---|\n| A | 12 s |\n| B | 26 s |\n',
        },
      },
    ],
    'Wrote the notes.',
  );
  model.toolRound(
    'edit notes',
    [
      {
        id: 'call_edit',
        name: 'edit',
        arguments: { path: file, old_str: '- second point', new_str: '- edited point' },
      },
    ],
    'Edited the notes.',
  );
  await startThread(page, project, 'write notes');
  await yolo(page, uam.api);
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();

  // A file tool's row opens what it wrote.
  await toggleDetails(turnDetails(page));
  // The step's own actions come with the pointer over its line, or with the focus.
  const actions = conv.getByRole('button', { name: /^Actions for create / });
  await actions.locator('xpath=ancestor::li[1]').hover();
  await actions.click();
  await page.getByRole('menuitem', { name: 'Open notes.md' }).click();
  const preview = panelShows(page, 'Files', 'notes.md');
  await expect(preview.getByRole('heading', { level: 1, name: 'Notes title' })).toBeVisible();
  await expect(preview.getByRole('listitem')).toHaveText(['first point', 'second point']);
  await expect(preview).not.toContainText('# Notes title');
  // Its figures have bars to compare them, and it fits the panel.
  const table = preview.getByRole('table');
  for (const value of ['12 s', '26 s']) {
    const cell = table.getByRole('cell').filter({ hasText: value });
    await expect(cell).toHaveAttribute('data-nd-share');
  }
  expect(await table.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBe(0);

  const as = preview.getByRole('radiogroup', { name: 'Show the file as' });
  await expect(as.getByRole('radio', { name: 'Preview' })).toBeChecked();
  await as.getByRole('radio', { name: 'Source' }).click();
  await expect(as.getByRole('radio', { name: 'Source' })).toBeChecked();
  await expect(preview).toContainText('# Notes title');
  await expect(preview.getByRole('heading', { name: 'Notes title' })).toHaveCount(0);
  await as.getByRole('radio', { name: 'Preview' }).click();
  await expect(preview.getByRole('heading', { level: 1, name: 'Notes title' })).toBeVisible();

  // A tool in the Thread edits the open file: the preview shows the new text without a press.
  await send(page, 'edit notes');
  await expect(conv.getByText('Edited the notes.')).toBeVisible();
  expect(fs.readFileSync(file, 'utf8')).toContain('- edited point');
  await expect(preview.getByRole('listitem')).toHaveText(['first point', 'edited point']);

  // A change from outside the Thread shows after Read again.
  fs.writeFileSync(file, '# Notes title\n\n- changed outside\n');
  await expect(preview.getByRole('listitem')).toHaveText(['first point', 'edited point']);
  await preview.getByRole('button', { name: 'File actions' }).click();
  await page.getByRole('menuitem', { name: 'Read again' }).click();
  await expect(preview.getByRole('listitem')).toHaveText(['changed outside']);
});

test('a page built from several files runs in the preview, reloads when its style sheet changes, shows its source and a phone width, and its folder opens in a tab', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const site = path.join(workdir, 'site');
  fs.mkdirSync(site);
  model.toolRound(
    'build the site',
    [
      {
        id: 'call_html',
        name: 'create',
        arguments: {
          path: path.join(site, 'index.html'),
          file_text:
            '<!doctype html><link rel="stylesheet" href="style.css"><h1>Site title</h1><p id="out"></p><script src="app.js"></script>\n',
        },
      },
      {
        id: 'call_css',
        name: 'create',
        arguments: { path: path.join(site, 'style.css'), file_text: 'h1 { color: rgb(200, 0, 0) }\n' },
      },
      {
        id: 'call_js',
        name: 'create',
        arguments: {
          path: path.join(site, 'app.js'),
          file_text: "document.getElementById('out').textContent = 'ran by app.js';\n",
        },
      },
    ],
    'Built `site/index.html`.',
  );
  model.toolRound(
    'recolour the title',
    [
      {
        id: 'call_recolour',
        name: 'edit',
        arguments: { path: path.join(site, 'style.css'), old_str: 'rgb(200, 0, 0)', new_str: 'rgb(0, 0, 200)' },
      },
    ],
    'Recoloured the title.',
  );
  await startThread(page, project, 'build the site');
  await yolo(page, uam.api);
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();

  await conv.getByRole('link', { name: 'Open site/index.html' }).click();
  const preview = panelShows(page, 'Files', 'index.html');
  const frame = preview.locator('iframe').contentFrame();
  await expect(frame.getByText('ran by app.js')).toBeVisible();
  const colour = () => frame.getByRole('heading', { name: 'Site title' }).evaluate((el) => getComputedStyle(el).color);
  await expect.poll(colour).toBe('rgb(200, 0, 0)');

  // The agent edits only the style sheet: the page loads again with it.
  await send(page, 'recolour the title');
  await expect(conv.getByText('Recoloured the title.')).toBeVisible();
  await expect.poll(colour).toBe('rgb(0, 0, 200)');

  // Beside the conversation, wider than the work column whose place it takes.
  expect((await preview.boundingBox())!.width).toBeGreaterThan(400);
  await expect(conv.getByText('Recoloured the title.')).toBeInViewport();
  const framed = preview.locator('iframe');
  const width = async (part: Locator) => (await part.boundingBox())!.width;
  const fits = async () => expect(await width(framed)).toBeGreaterThan((await width(preview)) - 4);
  await fits();
  await preview.getByRole('button', { name: 'Full width' }).click();
  const choose = async (item: string) => {
    await preview.getByRole('button', { name: 'File actions' }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await choose('Show at the width of a phone');
  await expect.poll(() => width(framed)).toBe(390);
  await choose('Fit the panel');
  await expect.poll(() => width(framed)).toBeGreaterThan(800);
  await preview.getByRole('radio', { name: 'Source' }).click();
  await expect(preview).toContainText('<h1>Site title</h1>');
  await expect(preview.locator('iframe')).toHaveCount(0);

  // The folder, named without its slash, opens its index.html with the assets beside it.
  const tab = await page.context().newPage();
  await tab.goto(`${uam.url}/api/sessions/${threadId(page)}/files/view/site`);
  await expect(tab).toHaveURL(/\/files\/key\/[^/]+\/site\/$/);
  await expect(tab.getByText('ran by app.js')).toBeVisible();
  await tab.close();
});

test("a folder reference shows the folder in the tab Files; a file in it opens, ignored files and folders outside the Thread's folder do not", async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'src', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(workdir, '.gitignore'), '*.log\n');
  fs.writeFileSync(path.join(workdir, 'src', 'app.go'), 'package app\n');
  fs.writeFileSync(path.join(workdir, 'src', 'debug.log'), 'ignored\n');
  fs.writeFileSync(path.join(workdir, 'src', 'lib', 'util.go'), 'package lib\n');
  const outside = fs.mkdtempSync(path.join(path.dirname(workdir), 'outside-'));
  fs.symlinkSync(outside, path.join(workdir, 'linked'));
  model.reply('cite a folder', 'See `src/`, [the library](src/lib/), `linked/`, `/etc/` and [elsewhere](../outside/).');
  await startThread(page, project, 'cite a folder');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();

  const chip = conv.getByRole('button', { name: 'Open folder src', exact: true });
  await expect(chip).toHaveText('src/');
  await expect(conv.getByRole('button', { name: 'Open folder src/lib' })).toHaveText('the library');
  // A link out of the folder, a path through a link and a host folder stay text.
  for (const text of ['linked/', '/etc/']) await expect(conv.locator('code', { hasText: text })).toBeVisible();
  await expect(conv.getByText('elsewhere')).toBeVisible();
  await expect(conv.getByRole('button', { name: /^Open folder (linked|\/etc|\.\.)/ })).toHaveCount(0);
  await expect(conv.getByRole('link', { name: 'elsewhere' })).toHaveCount(0);

  await chip.click();
  const preview = panelOf(page, 'Files');
  const list = preview.getByRole('list', { name: 'Files in src' });
  await expect(list.getByRole('button')).toHaveText([/^lib\//, /^app\.go/]);
  await expect(list).not.toContainText('debug.log');
  await list.getByRole('button', { name: /^lib\// }).click();
  await expect(preview.getByRole('list', { name: 'Files in src/lib' })).toContainText('util.go');
  await page.getByRole('button', { name: 'Up to src' }).click();
  await preview
    .getByRole('list', { name: 'Files in src' })
    .getByRole('button', { name: /^app\.go/ })
    .click();
  await expect(panelShows(page, 'Files', 'app.go')).toContainText('package app');
  fs.rmSync(outside, { recursive: true, force: true });
});

test("a script and a style sheet of the Thread's folder work in their own page, and UAM's page cannot load them", async ({
  page,
  context,
  project,
  model,
  uam,
  workdir,
}) => {
  const site = path.join(workdir, 'site');
  fs.mkdirSync(site);
  fs.writeFileSync(
    path.join(site, 'index.html'),
    '<!doctype html><link rel="stylesheet" href="style.css"><h1>Site title</h1><p id="out"></p><script src="app.js"></script>\n',
  );
  fs.writeFileSync(path.join(site, 'style.css'), 'h1 { color: rgb(200, 0, 0) }\n');
  fs.writeFileSync(
    path.join(site, 'app.js'),
    "document.documentElement.dataset.ran = 'app.js';\ndocument.getElementById('out').textContent = 'ran by app.js';\n",
  );
  model.reply('look at the site', 'Looked.');
  await startThread(page, project, 'look at the site');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const folder = `/api/sessions/${threadId(page)}/files/view/site`;

  const own = await context.newPage();
  await own.goto(`${uam.url}${folder}/index.html`);
  await expect(own.getByText('ran by app.js')).toBeVisible();
  await expect(own.getByRole('heading', { name: 'Site title' })).toHaveCSS('color', 'rgb(200, 0, 0)');
  await own.close();

  const load = (tag: 'script' | 'link', url: string) =>
    page.evaluate(
      ([tag, url]) =>
        new Promise<string>((resolve) => {
          const el = document.createElement(tag);
          el.addEventListener('load', () => resolve('loaded'));
          el.addEventListener('error', () => resolve('refused'));
          if (el instanceof HTMLScriptElement) el.src = url;
          else {
            (el as HTMLLinkElement).rel = 'stylesheet';
            (el as HTMLLinkElement).href = url;
          }
          document.head.append(el);
        }),
      [tag, url] as const,
    );
  expect(await load('script', `${folder}/app.js`)).toBe('refused');
  expect(await load('link', `${folder}/style.css`)).toBe('refused');
  await expect(page.locator('html')).not.toHaveAttribute('data-ran');
  // Reading the file as data still works: it is no code then.
  expect(await page.evaluate((url) => fetch(url).then((r) => r.status), `${folder}/app.js`)).toBe(200);
});
