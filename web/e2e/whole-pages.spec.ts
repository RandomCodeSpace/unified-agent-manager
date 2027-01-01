// A page with files beside it opens whole, directly and behind a sign-in proxy with a SameSite=Lax cookie: in the card,
// in the panel, in a tab of its own, and from a link of the page to another one.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FrameLocator, Page } from '@playwright/test';
import { conversation, expect, startThread, test, threadState, type Project, closePanel, panelShows } from './harness';

/**
 * A sign-in proxy before `target`: a request without its cookie goes to a login page on another host, and is listed in
 * `lost`. The browser sends the cookie with the app's own requests and not with those of a sandboxed page.
 */
async function signInProxy(target: string) {
  const up = new URL(target);
  const proxy = { url: '', lost: [] as string[], signedIn: true, close: () => {} };
  const server = http.createServer((req, res) => {
    if (req.url === '/__login') {
      res.writeHead(302, { 'Set-Cookie': 'ProxyAuth=1; Path=/; HttpOnly; SameSite=Lax', Location: '/' });
      return res.end();
    }
    if (!proxy.signedIn || !/ProxyAuth=1/.test(req.headers.cookie ?? '')) {
      proxy.lost.push(`${req.headers['sec-fetch-dest']} ${(req.url ?? '').split('/').pop()}`);
      res.writeHead(302, { Location: 'https://login.example.invalid/' });
      return res.end();
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: up.host, connection: 'close' };
    if (headers.origin && headers.origin !== 'null') headers.origin = up.origin;
    const forward = http.request(
      { host: up.hostname, port: up.port, path: req.url, method: req.method, headers },
      (answer) => {
        const kept = { ...answer.headers };
        delete kept['transfer-encoding'];
        delete kept.connection;
        res.writeHead(answer.statusCode ?? 502, kept);
        res.flushHeaders();
        answer.pipe(res);
      },
    );
    forward.on('error', () => res.destroy());
    res.on('close', () => forward.destroy());
    req.pipe(forward);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  proxy.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  proxy.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return proxy;
}

/** A report of two pages with a style sheet that imports one, a font, pictures and scripts of each kind. */
function writeReport(workdir: string) {
  const site = path.join(workdir, 'report');
  fs.mkdirSync(path.join(site, 'css'), { recursive: true });
  const square = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
  const files = {
    'index.html': `<!doctype html><html><head><link rel="stylesheet" href="css/style.css">
      <script defer src="late.js" data-name="late"></script></head>
      <body style="background-image: url('back.svg')"><h1>Test times</h1><p id="note">Note</p>
      <img id="logo" src="logo.svg" alt="logo"><img id="set" srcset="logo.svg 1x" alt="set"><p id="out"></p>
      <script src="app.js" data-name="app" onload="mark('app loaded')"></script><script>mark('inline')</script>
      <p><a href="details.html?part=2#end">All packages</a> <a href="#note">Up</a> <a href="gone.html">Gone</a></p>
      </body></html>`,
    'details.html': `<!doctype html><link rel="stylesheet" href="css/style.css"><h1>All packages</h1><p id="out"></p>
      <script>document.getElementById('out').textContent = location.search + location.hash</script><a href="./">Report</a>`,
    'css/style.css': `@import "parts/note.css";
      @font-face { font-family: Page; src: url("../face.woff2") format("woff2") }
      h1 { color: rgb(200, 0, 0); font-family: Page } #out::after { content: "</style>" }`,
    'css/parts/note.css': '',
    'app.js': `window.mark = (what) => { document.getElementById('out').append(what + '; ') };
      mark(document.currentScript.dataset.name + ' ' + document.currentScript.src.split('/').pop() + ' </script><!-- <script>');`,
    'late.js': `mark(document.currentScript.dataset.name + ' ' + document.readyState);
      document.addEventListener('DOMContentLoaded', () => mark('ready'));
      document.fonts.load('16px Page').then((faces) => (document.body.dataset.faces = faces.length));`,
    'logo.svg': square,
    'back.svg': square,
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(site, name)), { recursive: true });
    fs.writeFileSync(path.join(site, name), text);
  }
  fs.writeFileSync(path.join(site, 'css/parts/note.css'), '#note { color: rgb(0, 0, 200) }\n');
  const fonts = path.join(import.meta.dirname, '../node_modules/@nodaic/ui/dist/fonts');
  fs.copyFileSync(path.join(fonts, 'figtree-latin-wght-normal.woff2'), path.join(site, 'face.woff2'));
}

async function expectWhole(view: FrameLocator | Page) {
  await expect(view.getByRole('heading', { name: 'Test times' })).toHaveCSS('color', 'rgb(200, 0, 0)');
  await expect(view.locator('#note')).toHaveCSS('color', 'rgb(0, 0, 200)');
  // Each script ran once, as itself, in the order and at the time the browser would run its file.
  await expect(view.locator('#out')).toHaveText(
    'app app.js </script><!-- <script>; app loaded; inline; late interactive; ready;',
  );
  await expect(view.locator('body')).toHaveAttribute('data-faces', '1');
  for (const id of ['#logo', '#set'])
    await expect.poll(() => view.locator(id).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(10);
  await expect(view.locator('body')).toHaveCSS('background-image', /^url\("data:image\/svg\+xml/);
}

async function expectDetails(view: FrameLocator | Page) {
  await expect(view.getByRole('heading', { name: 'All packages' })).toHaveCSS('color', 'rgb(200, 0, 0)');
  await expect(view.locator('#out')).toHaveText('?part=2#end');
}

/** Publishes the report in a new Thread and leaves the page on it. */
async function publishReport(page: Page, project: Project, model: import('./harness').Model) {
  model.toolRound(
    'publish the report',
    [{ id: 'call_whole', name: 'uam_publish', arguments: { path: 'report', title: 'Test times' } }],
    'The file is `report/index.html`.',
  );
  await startThread(page, project, 'publish the report');
  await expect(threadState(page, 'Finished')).toBeVisible();
}

for (const way of ['directly', 'behind a sign-in proxy'] as const)
  test(`a published page and an HTML file open whole ${way}`, async ({ page, project, model, workdir, uam }) => {
    writeReport(workdir);
    await publishReport(page, project, model);
    const proxy = way === 'directly' ? null : await signInProxy(uam.url);
    let view = page;
    if (proxy) {
      const context = await page.context().browser()!.newContext();
      await context.addCookies((await page.context().storageState()).cookies);
      view = await context.newPage();
      await view.goto(`${proxy.url}/__login`);
      await view.goto(`${proxy.url}/${new URL(page.url()).hash}`);
    }
    const conv = conversation(view);
    const card = conv.getByRole('region', { name: 'Published: Test times' });
    await card.scrollIntoViewIfNeeded();
    await expectWhole(card.locator('iframe').contentFrame());

    const openTab = async (panel: ReturnType<Page['getByRole']>) => {
      const opened = view.context().waitForEvent('page');
      // A published page has it in the line at its top, a file in its menu.
      const link = panel.getByRole('link', { name: 'Open in new tab' });
      if (await link.isVisible()) await link.click();
      else {
        await panel.getByRole('button', { name: 'File actions' }).click();
        await view.getByRole('menuitem', { name: 'Open in new tab' }).click();
      }
      return opened;
    };
    const readsOn = async (panel: ReturnType<Page['getByRole']>) => {
      const frame = panel.locator('iframe').contentFrame();
      await expectWhole(frame);
      // A link inside the page stays in it: the page is not loaded again.
      await frame.locator('#out').evaluate((el) => (el.dataset.kept = 'yes'));
      await frame.getByRole('link', { name: 'Up' }).click();
      await expect(frame.locator('#out')).toHaveAttribute('data-kept', 'yes');
      await frame.getByRole('link', { name: 'All packages' }).click();
      await expectDetails(frame);
      await frame.getByRole('link', { name: 'Report' }).click();
      await expectWhole(frame);
      const tab = await openTab(panel);
      await expectWhole(tab);
      await tab.getByRole('link', { name: 'All packages' }).click();
      await expectDetails(tab);
      await tab.close();
    };
    await card.getByRole('button', { name: 'Open Test times' }).click();
    await readsOn(panelShows(view, 'Files', 'Test times'));
    await closePanel(view);
    await conv.getByRole('link', { name: 'Open report/index.html' }).click();
    await readsOn(panelShows(view, 'Files', 'index.html'));

    if (proxy) {
      // The proxy turned no file of the page away: the page asks for none.
      expect(proxy.lost.filter((lost) => /^(style|script|image|font|iframe|document) /.test(lost))).toEqual([]);
      proxy.close();
      await view.context().close();
    }
  });

test('a page that does not load says so, and Try again loads it', async ({ page, project, model, workdir, uam }) => {
  writeReport(workdir);
  await publishReport(page, project, model);
  const proxy = await signInProxy(uam.url);
  const context = await page.context().browser()!.newContext();
  await context.addCookies((await page.context().storageState()).cookies);
  const view = await context.newPage();
  await view.goto(`${proxy.url}/__login`);
  await view.goto(`${proxy.url}/${new URL(page.url()).hash}`);
  await conversation(view).getByRole('button', { name: 'Open Test times' }).click();
  const panel = panelShows(view, 'Files', 'Test times');
  const frame = panel.locator('iframe').contentFrame();
  await expectWhole(frame);

  // A link to a page that is not there.
  await frame.getByRole('link', { name: 'Gone' }).click();
  await expect(panel.getByRole('alert')).toContainText('Could not load this page: This file is no longer available.');
  await expect(panel.locator('iframe')).toHaveCount(0);

  // The proxy's session ends: its login page is refused in a frame, and after a new sign-in the page is there.
  await panel.getByRole('button', { name: 'Page actions' }).click();
  await view.getByRole('menuitem', { name: 'Read again' }).click();
  await expectWhole(frame);
  proxy.signedIn = false;
  await frame.getByRole('link', { name: 'All packages' }).click();
  await expect(panel.getByRole('alert')).toContainText('Could not load this page: Could not reach the server');
  proxy.signedIn = true;
  await panel.getByRole('button', { name: 'Try again' }).click();
  await expectDetails(frame);
  proxy.close();
  await context.close();
});
