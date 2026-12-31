// Published pages (uam_publish): the card, the page opened from its snapshot, a republish adding a version, and the published pages in the tab Files.
import fs from 'node:fs';
import path from 'node:path';
import {
  closePanel,
  conversation,
  expect,
  panel as panelOf,
  panelShows,
  send,
  startThread,
  test,
  threadState,
} from './harness';

test('a published site opens from its card, republishing adds a version, and the tab Files lists and deletes versions', async ({
  page,
  project,
  model,
  workdir,
  uam,
}) => {
  const site = path.join(workdir, 'site');
  fs.mkdirSync(site);
  // Another origin of this same service: reachable, so only the page's policy can stop it.
  const other = new URL(uam.url);
  other.hostname = other.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  fs.writeFileSync(
    path.join(site, 'index.html'),
    '<!doctype html><script>addEventListener("securitypolicyviolation", (e) => { document.getElementById("blocked").textContent += e.violatedDirective + " "; });</script>' +
      '<link rel="stylesheet" href="style.css"><h1>Demo title</h1><p id="out"></p><p id="blocked"></p><img id="own" src="logo.svg" alt="own">' +
      `<img alt="external" src="${other.origin}/favicon.svg"><script src="${other.origin}/sw.js"></script><script src="app.js"></script>\n`,
  );
  fs.writeFileSync(
    path.join(site, 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n',
  );
  fs.writeFileSync(path.join(site, 'style.css'), 'h1 { color: rgb(200, 0, 0) }\n');
  fs.writeFileSync(path.join(site, 'app.js'), "document.getElementById('out').textContent = 'first build';\n");
  model.toolRound(
    'publish the site',
    [{ id: 'call_pub1', name: 'uam_publish', arguments: { path: 'site', title: 'Demo site' } }],
    'Published the site.',
  );
  model.toolRound(
    'publish it again',
    [{ id: 'call_pub2', name: 'uam_publish', arguments: { path: 'site', title: 'Demo site' } }],
    'Published version 2 with build 129.',
  );
  await startThread(page, project, 'publish the site');
  const conv = conversation(page);
  const cards = conv.getByRole('region', { name: 'Published: Demo site' });
  await expect(cards).toHaveCount(1);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const receipt = conv.getByText('Published the site.');
  await expect(receipt).toHaveCount(0);
  const activity = conv.getByRole('button', { name: /this turn's details$/ });
  await expect(conv.locator('[data-uam-tool="uam_publish"]')).toHaveCount(0);
  await activity.click();
  await expect(receipt).toBeVisible();
  // The call is in Activity. Its published page stays in the conversation.
  const step = conv.locator('[data-uam-tool="uam_publish"]');
  await expect(step).toHaveCount(1);
  await expect(step.locator('svg [data-arrow]')).toHaveCount(1);
  await expect(step).toHaveText('UAM Publish');
  await expect(step).toHaveAttribute('title', 'uam_publish');
  await activity.click();
  await expect(cards.first().getByText('version 1', { exact: true })).toBeVisible();
  const inline = cards.first().locator('iframe');
  await cards.first().scrollIntoViewIfNeeded();
  await expect(inline.contentFrame().getByText('first build')).toBeVisible();
  await cards.first().getByRole('button', { name: 'Open' }).click();
  const preview = panelShows(page, 'Files', 'Demo site');
  const frame = preview.locator('iframe').contentFrame();
  await expect(frame.getByText('first build')).toBeVisible();
  await expect
    .poll(() => frame.getByRole('heading', { name: 'Demo title' }).evaluate((el) => getComputedStyle(el).color))
    .toBe('rgb(200, 0, 0)');
  // The page's own image loads; an image and a script from another origin are refused by its policy.
  await expect
    .poll(() => frame.locator('#own').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
    .toBe(10);
  await expect(frame.locator('#blocked')).toContainText('img-src');
  await expect(frame.locator('#blocked')).toContainText('script-src');

  // The snapshot keeps the first build; publishing again makes version 2.
  fs.writeFileSync(path.join(site, 'app.js'), "document.getElementById('out').textContent = 'second build';\n");
  await frame.locator('#out').evaluate((el) => (el.textContent = 'changed in the page'));
  await preview.getByRole('button', { name: 'Page actions' }).click();
  await page.getByRole('menuitem', { name: 'Read again' }).click();
  await expect(frame.getByText('first build')).toBeVisible();
  await closePanel(page);
  await send(page, 'publish it again');
  await expect(cards).toHaveCount(2);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText('Published version 2 with build 129.')).toHaveCount(0);
  await expect(cards.last().getByText('version 2', { exact: true })).toBeVisible();
  await page.reload();
  await expect(cards).toHaveCount(2);
  // The older version is one row; only the newest one draws its page.
  await expect(inline).toHaveCount(0);
  expect((await cards.first().boundingBox())!.height).toBeLessThan(50);
  await cards.last().scrollIntoViewIfNeeded();
  await expect(cards.last().locator('iframe').contentFrame().getByText('second build')).toBeVisible();
  await expect(conv.getByText('Published version 2 with build 129.')).toHaveCount(0);

  // The panel has the versions in its head.
  await cards.first().getByRole('button', { name: 'Open Demo site' }).click();
  await expect(frame.getByText('first build')).toBeVisible();
  await preview.getByRole('button', { name: 'Version 1, choose another' }).click();
  await page.getByRole('menuitemradio', { name: /^Version 2/ }).click();
  await expect(frame.getByText('second build')).toBeVisible();
  await expect(preview.getByRole('button', { name: 'Version 2, choose another' })).toBeVisible();
  await closePanel(page);
  // The focus goes back to what opened the panel, and not to the version that was chosen in it.
  await expect(cards.first().getByRole('button', { name: 'Open Demo site, version 1' })).toBeFocused();
  // On a phone as well, where the panel lies over the conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await cards.first().getByRole('button', { name: 'Open Demo site, version 1' }).click();
  const sheet = page.getByRole('dialog', { name: 'Files', exact: true });
  await sheet.getByRole('button', { name: 'Version 1, choose another' }).click();
  await page.getByRole('menuitemradio', { name: /^Version 2/ }).click();
  await expect(sheet.getByRole('button', { name: 'Version 2, choose another' })).toBeVisible();
  await closePanel(page);
  await expect(sheet).toHaveCount(0);
  await expect(cards.first().getByRole('button', { name: 'Open Demo site, version 1' })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  // The work column names the page with its newest version.
  await page
    .getByRole('complementary', { name: 'Work' })
    .getByRole('button', { name: /^Demo site v2 ?\. Open the page$/ })
    .click();
  await expect(frame.getByText('second build')).toBeVisible();
  await closePanel(page);
  // The list of the files has the published pages at its top, the older versions behind a button.
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: 'Files 1 page' }).click();
  const pages = panelOf(page, 'Files').getByRole('region', { name: 'Published pages' });
  await expect(pages.getByRole('listitem')).toHaveCount(1);
  await pages.getByRole('button', { name: 'Actions for Demo site' }).click();
  await expect(page.getByRole('menu')).toContainText(/^Version 2: 4 files/);
  await page.keyboard.press('Escape');
  await pages.getByRole('button', { name: '2 versions of Demo site' }).click();
  await expect(pages.getByRole('listitem')).toHaveCount(2);
  await expect(pages.getByRole('listitem').last()).toContainText('Version 1 of Demo site');
  await pages.getByRole('button', { name: 'Actions for version 1 of Demo site' }).click();
  await page.getByRole('menuitem', { name: 'Delete version 1…' }).click();
  // It asks at its place.
  await expect(pages.getByRole('listitem').last()).toContainText(
    'Delete version 1 of “Demo site”? The other versions stay.',
  );
  await pages.getByRole('button', { name: 'Delete version', exact: true }).click();
  await expect(pages.getByRole('listitem')).toHaveCount(1);
  await expect(pages.getByRole('button', { name: /versions of Demo site$/ })).toHaveCount(0);
  await pages.getByRole('button', { name: 'Demo site', exact: true }).click();
  await expect(preview.locator('iframe').contentFrame().getByText('second build')).toBeVisible();
});

test('a published module page runs in the preview: its imports, JSON and CSS are bundled and its font is inlined', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const site = path.join(workdir, 'modsite');
  fs.mkdirSync(path.join(site, 'lib'), { recursive: true });
  fs.writeFileSync(
    path.join(site, 'index.html'),
    '<!doctype html><link rel="stylesheet" href="fonts.css"><p id="out"></p><p id="font"></p>' +
      '<script type="module" src="main.js"></script><script type="module">import { greet } from "./lib/greet.js"; document.getElementById("out").dataset.inline = greet("inline");</script>\n',
  );
  fs.writeFileSync(
    path.join(site, 'main.js'),
    "import { greet } from './lib/greet.js';\nimport data from './data.json';\nimport './style.css';\n" +
      "document.getElementById('out').textContent = greet(data.name);\n" +
      "document.fonts.load('16px Published').then(() => { document.getElementById('font').textContent = document.fonts.check('16px Published') ? 'font loaded' : 'font missing'; });\n",
  );
  fs.writeFileSync(path.join(site, 'lib', 'greet.js'), 'export const greet = (name) => `module says ${name}`;\n');
  fs.writeFileSync(path.join(site, 'data.json'), '{ "name": "hello from JSON" }\n');
  fs.writeFileSync(path.join(site, 'style.css'), '#out { color: rgb(0, 120, 0) }\n');
  fs.writeFileSync(
    path.join(site, 'fonts.css'),
    '@font-face { font-family: Published; src: url(face.woff2) format("woff2") }\n',
  );
  fs.copyFileSync(
    path.join(import.meta.dirname, '..', 'node_modules', 'katex', 'dist', 'fonts', 'KaTeX_Main-Regular.woff2'),
    path.join(site, 'face.woff2'),
  );
  model.toolRound(
    'publish the module site',
    [{ id: 'call_mod1', name: 'uam_publish', arguments: { path: 'modsite', title: 'Module site' } }],
    'Published the module site. I could not check the fallback font.',
  );
  await startThread(page, project, 'publish the module site');
  const conv = conversation(page);
  await expect(conv.getByText('Published the module site. I could not check the fallback font.')).toBeVisible();
  await conv.getByRole('region', { name: 'Published: Module site' }).getByRole('button', { name: 'Open' }).click();
  const frame = panelShows(page, 'Files', 'Module site').locator('iframe').contentFrame();
  await expect(frame.locator('#out')).toHaveText('module says hello from JSON');
  await expect(frame.locator('#out')).toHaveAttribute('data-inline', 'module says inline');
  await expect.poll(() => frame.locator('#out').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(0, 120, 0)');
  await expect(frame.locator('#font')).toHaveText('font loaded');
});

/** A gate that a route waits at until the case opens it. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, passed };
}

test('the card has its height from the first draw, the wheel over the page scrolls the conversation, and Open works by mouse and keyboard', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const rows = Array.from({ length: 60 }, (_, i) => `<p>Row ${i + 1}</p>`).join('');
  fs.writeFileSync(path.join(workdir, 'long.html'), `<!doctype html><h1>Long page</h1><button>Press</button>${rows}`);
  fs.writeFileSync(path.join(workdir, 'short.html'), '<!doctype html><h1>Short page</h1>');
  fs.writeFileSync(path.join(workdir, 'notes.txt'), 'Plain notes\n');
  const publish = (name: string, title: string) => ({
    id: `call_${title.split(' ')[0].toLowerCase()}`,
    name: 'uam_publish',
    arguments: { path: name, title },
  });
  model.toolRound(
    'publish three files',
    [publish('notes.txt', 'Plain notes'), publish('short.html', 'Short page'), publish('long.html', 'Long page')],
    Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the reply.`).join('\n\n'),
  );
  // The list, then the page, arrive late: the card keeps the height that its place had from the start.
  let list = gate();
  const pages = gate();
  await page.route(/\/artifacts$/, async (route) => {
    await list.passed;
    await route.continue();
  });
  await page.route(/\/artifacts\/[^/]+\/v\/\d+\//, async (route) => {
    await pages.passed;
    await route.continue();
  });
  await startThread(page, project, 'publish three files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const card = (title: string) => conv.getByRole('region', { name: `Published: ${title}` });
  const height = async (title: string) => (await card(title).boundingBox())!.height;

  // The place of the card's code gives way to that of its list, so it is read again until it stands.
  // The card has a 44px header and a 1px edge at the top and bottom.
  const frame = 44 + 2;
  const reserved = frame + 350;
  // The card and its loading indicator are both busy. Measure the card.
  const waiting = conv.locator('[aria-busy="true"]').filter({
    has: page.locator('[aria-busy="true"]').filter({ hasText: 'Loading the page…' }),
  });
  await expect(waiting).toHaveCount(3);
  await expect.poll(async () => (await waiting.last().boundingBox())?.height).toBe(reserved);
  list.open();
  await card('Long page').scrollIntoViewIfNeeded();
  await expect(card('Long page').locator('iframe')).toBeAttached();
  expect(await height('Long page')).toBe(reserved);
  pages.open();
  const long = card('Long page').locator('iframe').contentFrame();
  await expect(long.getByRole('heading', { name: 'Long page' })).toBeVisible();
  const fade = (title: string) => card(title).locator('.bg-linear-to-t');
  await expect(fade('Long page')).toBeVisible();
  expect(await height('Long page')).toBe(reserved);
  // A file that is no page is one row.
  expect(await height('Plain notes')).toBeLessThan(50);
  await expect(card('Plain notes').locator('iframe')).toHaveCount(0);

  // The wheel over the page scrolls the conversation, not the page.
  const scroller = page.getByRole('region', { name: 'Conversation' });
  const place = () => scroller.evaluate((el) => el.scrollTop);
  const box = (await card('Long page').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = await place();
  await page.mouse.wheel(0, 120);
  await expect.poll(place).toBeGreaterThan(before + 60);
  expect(await long.locator('html').evaluate(() => scrollY)).toBe(0);

  // A press on the page opens it, also where the page has a button of its own.
  const preview = panelShows(page, 'Files', 'Long page');
  await card('Long page').scrollIntoViewIfNeeded();
  const button = (await long.getByRole('button', { name: 'Press' }).boundingBox())!;
  await page.mouse.click(button.x + 5, button.y + 5);
  await expect(preview.locator('iframe').contentFrame().getByRole('heading', { name: 'Long page' })).toBeVisible();
  await closePanel(page);
  await expect(preview).toHaveCount(0);
  const open = card('Long page').getByRole('button');
  await expect(open).toHaveCount(1);
  await open.focus();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(preview).toBeVisible();
  await closePanel(page);

  // A short page has no fade. Its card gets the page's height when it is drawn the next time, not while it is read.
  await card('Short page').scrollIntoViewIfNeeded();
  await expect(
    card('Short page').locator('iframe').contentFrame().getByRole('heading', { name: 'Short page' }),
  ).toBeVisible();
  await expect(fade('Short page')).toHaveCount(0);
  expect(await height('Short page')).toBe(reserved);
  list = gate();
  await page.reload();
  await expect(waiting).toHaveCount(3);
  const places = () => waiting.evaluateAll((all) => all.map((el) => el.parentElement!.getBoundingClientRect().height));
  await expect.poll(async () => (await places()).filter((_, i) => i !== 1)).toEqual([frame, reserved]);
  const short = (await places())[1];
  list.open();
  await expect(card('Short page')).toBeAttached();
  expect(await height('Short page')).toBe(short);
  await card('Short page').scrollIntoViewIfNeeded();
  await expect(
    card('Short page').locator('iframe').contentFrame().getByRole('heading', { name: 'Short page' }),
  ).toBeVisible();
  expect(await height('Short page')).toBeLessThan(200);
  await expect(fade('Short page')).toHaveCount(0);

  // On a phone the card is lower and as wide as the text.
  await page.setViewportSize({ width: 390, height: 844 });
  await card('Long page').scrollIntoViewIfNeeded();
  expect(await height('Long page')).toBe(frame + 280);
  expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  // In forced colours the card has an edge, and the fade does not hide text.
  await page.emulateMedia({ forcedColors: 'active' });
  const surface = card('Long page').locator(':scope > div');
  await expect(surface).toHaveCSS('border-bottom-style', 'solid');
  await expect(surface).toHaveCSS('border-bottom-width', '1px');
  await expect(fade('Long page')).toBeHidden();

  // A page that does not load has room for its message also where a page of one line was.
  await page.evaluate(() => {
    const heights = JSON.parse(localStorage.getItem('uam.pages')!) as Record<string, number>;
    localStorage.setItem('uam.pages', JSON.stringify(Object.fromEntries(Object.keys(heights).map((id) => [id, 20]))));
  });
  await page.route(/\/artifacts\/[^/]+\/v\/\d+\//, (route) => route.abort());
  await page.reload();
  await card('Short page').scrollIntoViewIfNeeded();
  await expect(card('Short page').getByRole('button', { name: 'Try again' })).toBeInViewport({ ratio: 1 });
});

test('a page without an end to its movement stands still in its card and runs in the panel', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(
    path.join(workdir, 'busy.html'),
    `<!doctype html><style>@keyframes turn { to { rotate: 360deg } } #wheel { width: 9px; height: 9px; animation: turn 1s linear infinite }</style>
     <h1>Busy page</h1><div id="wheel"></div><p id="frames">0</p><p id="ticks">0</p><script>
       const count = (id) => { const el = document.getElementById(id); el.textContent = Number(el.textContent) + 1; };
       const draw = () => { count('frames'); requestAnimationFrame(draw); };
       draw();
       setInterval(() => count('ticks'), 50);
     </script>`,
  );
  model.toolRound(
    'publish the busy page',
    [{ id: 'call_busy', name: 'uam_publish', arguments: { path: 'busy.html', title: 'Busy page' } }],
    'Published.',
  );
  await startThread(page, project, 'publish the busy page');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const card = conversation(page).getByRole('region', { name: 'Published: Busy page' });
  await card.scrollIntoViewIfNeeded();
  const still = card.locator('iframe').contentFrame();
  const now = async (view: typeof still) => [
    await view.locator('#frames').textContent(),
    await view.locator('#ticks').textContent(),
    await view.locator('#wheel').evaluate((el) => getComputedStyle(el).rotate),
  ];
  // It moves first, so that an entrance animation arrives.
  await expect.poll(async () => Number((await now(still))[0])).toBeGreaterThan(1);
  await expect
    .poll(() => still.locator('#wheel').evaluate((el) => getComputedStyle(el).animationPlayState))
    .toBe('paused');
  const stopped = await now(still);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
  expect(await now(still)).toEqual(stopped);

  await card.getByRole('button', { name: 'Open Busy page' }).click();
  const running = panelShows(page, 'Files', 'Busy page').locator('iframe').contentFrame();
  // It goes on for longer than a page in a card plays.
  const begun = Number((await now(running))[1]);
  await expect.poll(async () => Number((await now(running))[1]) - begun, { timeout: 30_000 }).toBeGreaterThan(80);
});

test('a page in its card rests before it is seen, plays when it is seen and at another width, and rests also when its load never ends', async ({
  page,
  project,
  model,
  workdir,
}) => {
  // The chart draws in its first frame, and again when it gets another width.
  fs.writeFileSync(
    path.join(workdir, 'chart.html'),
    `<!doctype html><style>@keyframes turn { to { rotate: 360deg } } #wheel { width: 9px; height: 9px; animation: turn 1s linear infinite }</style>
     <h1>Chart page</h1><div id="wheel"></div><p id="drawn">0</p><p id="ticks">0</p><img src="never.png" alt=""><script>
       const count = (id) => { const el = document.getElementById(id); el.textContent = Number(el.textContent) + 1; };
       requestAnimationFrame(() => count('drawn'));
       addEventListener('resize', () => requestAnimationFrame(() => count('drawn')));
       setInterval(() => count('ticks'), 50);
     </script>`,
  );
  model.toolRound(
    'publish the chart',
    [{ id: 'call_chart', name: 'uam_publish', arguments: { path: 'chart.html', title: 'Chart page' } }],
    Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the reply.`).join('\n\n'),
  );
  // Before any script of a frame, UAM's included: the intervals that the browser runs.
  await page.addInitScript(() => {
    const running = new Set<number>();
    const [start, end] = [window.setInterval, window.clearInterval];
    window.setInterval = ((...args: Parameters<typeof start>) => {
      const id = start.apply(window, args) as unknown as number;
      running.add(id);
      return id;
    }) as typeof start;
    window.clearInterval = (id) => {
      running.delete(Number(id));
      end.call(window, id);
    };
    Object.assign(window, { running });
  });
  let hold = false;
  await page.route('**/never.png', (route) => (hold ? undefined : route.abort()));
  await startThread(page, project, 'publish the chart');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const card = conversation(page).getByRole('region', { name: 'Published: Chart page' });
  const chart = card.locator('iframe').contentFrame();
  const read = async (id: string) => Number(await chart.locator(id).textContent());
  const state = () =>
    chart.locator('#wheel').evaluate((el) => {
      const { running } = window as unknown as { running: Set<number> };
      return `${running.size} running, ${getComputedStyle(el).animationPlayState}, ${el.getAnimations()[0].playState}`;
    });
  const RESTS = '0 running, paused, paused';
  const PLAYS = '1 running, running, running';

  // Its place comes near the reader and stays out of view: it comes to rest there.
  const scroller = page.getByRole('region', { name: 'Conversation' });
  await expect(async () => {
    const [top, box] = [(await scroller.boundingBox())!.y, (await card.boundingBox())!];
    await scroller.evaluate((el, by) => (el.scrollTop += by), box.y + box.height - top + 200);
    await expect(card.locator('iframe')).toBeAttached({ timeout: 500 });
  }).toPass();
  await expect(card.locator('iframe')).not.toBeInViewport();
  await expect.poll(state).toBe(RESTS);
  // When it is seen it plays for 3 s, with what it had no time to draw.
  const unseen = await read('#ticks');
  await card.scrollIntoViewIfNeeded();
  await expect.poll(state).toBe(PLAYS);
  await expect.poll(() => read('#drawn')).toBe(1);
  await expect.poll(state).toBe(RESTS);
  expect((await read('#ticks')) - unseen).toBeGreaterThan(20);
  // At another width it draws again, moves for as long, and rests.
  await page.setViewportSize({ width: 700, height: 900 });
  await card.scrollIntoViewIfNeeded();
  await expect.poll(state).toBe(PLAYS);
  await expect.poll(() => read('#drawn')).toBeGreaterThan(1);
  await expect.poll(state).toBe(RESTS);

  // A file that never comes keeps the load event back, and the page comes to rest without it.
  hold = true;
  await page.reload();
  await card.scrollIntoViewIfNeeded();
  await expect.poll(() => read('#drawn')).toBeGreaterThan(0);
  await expect.poll(state, { timeout: 30_000 }).toBe(RESTS);
  await expect(card.getByRole('alert')).toHaveCount(0);
});

test('in the dark theme a published page does not flash white, and one with light colours of its own stays readable', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(
    path.join(workdir, 'light.html'),
    `<!doctype html><style>body { background: #fff; color: #222 }</style><h1>Light page</h1><p><a href="#top">Link</a> <small>Small</small></p>
     <table><caption>Caption</caption><tr><th>Package</th></tr><tr><td>web</td></tr></table>`,
  );
  model.toolRound(
    'publish the light page',
    [{ id: 'call_light', name: 'uam_publish', arguments: { path: 'light.html', title: 'Light page' } }],
    'Published.',
  );
  await page.emulateMedia({ colorScheme: 'dark' });
  const pages = gate();
  await page.route(/\/artifacts\/[^/]+\/v\/\d+\//, async (route) => {
    if (route.request().isNavigationRequest()) await pages.passed;
    await route.continue();
  });
  await startThread(page, project, 'publish the light page');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const card = conversation(page).getByRole('region', { name: 'Published: Light page' });
  await card.getByRole('button', { name: 'Open Light page' }).click();
  const panel = panelShows(page, 'Files', 'Light page');
  // Before the page is there, its frame has the colour of the panel.
  await expect(panel.locator('iframe')).toHaveCSS('background-color', 'rgb(33, 31, 27)');
  pages.open();
  const view = panel.locator('iframe').contentFrame();
  await expect(view.getByRole('heading', { name: 'Light page' })).toBeVisible();
  for (const name of ['a', 'small', 'caption', 'th', 'td']) {
    const contrast = await view.locator(name).evaluate((el) => {
      const brush = document.createElement('canvas').getContext('2d')!;
      // The colours of the element on the white of the page, as the eye sees them.
      const light = (...colours: string[]) => {
        for (const colour of ['#fff', ...colours]) {
          brush.fillStyle = colour;
          brush.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...brush.getImageData(0, 0, 1, 1).data].map((part) =>
          part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4,
        );
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const { color, backgroundColor } = getComputedStyle(el);
      return (light(backgroundColor) + 0.05) / (light(backgroundColor, color) + 0.05);
    });
    expect(contrast, name).toBeGreaterThan(4.5);
  }
});

test('a published page has the theme and the look of UAM and not the theme of the computer, also when it changes', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(path.join(workdir, 'plain.html'), '<!doctype html><h1>Plain page</h1>');
  fs.writeFileSync(
    path.join(workdir, 'own.html'),
    '<!doctype html><style>:root { color-scheme: light } body { background: #ffe }</style><h1>Own page</h1>',
  );
  const publish = (name: string, title: string) => ({
    id: `call_${title.split(' ')[0].toLowerCase()}`,
    name: 'uam_publish',
    arguments: { path: name, title },
  });
  model.toolRound(
    'publish both pages',
    [publish('own.html', 'Own page'), publish('plain.html', 'Plain page')],
    'Published.',
  );
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    if (window === top && !localStorage.getItem('uam.theme')) localStorage.setItem('uam.theme', 'dark');
  });
  await startThread(page, project, 'publish both pages');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const card = (title: string) => conversation(page).getByRole('region', { name: `Published: ${title}` });
  await card('Plain page').getByRole('button', { name: 'Open Plain page' }).click();
  const panel = panelShows(page, 'Files', 'Plain page');
  const views = [card('Plain page'), panel].map((place) => place.locator('iframe').contentFrame());
  const own = card('Own page').locator('iframe').contentFrame();
  const DARK = ['rgb(28, 26, 23)', 'rgb(242, 238, 229)'];
  const LIGHT = ['rgb(243, 241, 236)', 'rgb(23, 33, 43)'];
  const show = async ([paper, ink]: string[]) => {
    for (const view of views) {
      await expect(view.locator('body')).toHaveCSS('background-color', paper);
      await expect(view.locator('h1')).toHaveCSS('color', ink);
    }
    // One with a scheme and colours of its own keeps them.
    await card('Own page').scrollIntoViewIfNeeded();
    await expect(own.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 238)');
    await expect(own.locator('h1')).toHaveCSS('color', LIGHT[1]);
    await card('Plain page').scrollIntoViewIfNeeded();
  };
  await show(DARK);
  // The setting becomes Light, and the computer dark, while the pages are open.
  await views[1].locator('h1').evaluate((el) => (el.dataset.kept = 'yes'));
  await page.evaluate(() => localStorage.setItem('uam.theme', 'light'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await show(LIGHT);
  await expect(views[1].locator('h1')).toHaveAttribute('data-kept', 'yes');
  // In the look Transit it has the colours of that look.
  await page.evaluate(() => localStorage.setItem('uam.look', 'transit'));
  await page.reload();
  await expect(views[0].locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(views[0].locator('h1')).toHaveCSS('color', 'rgb(21, 24, 26)');
});
