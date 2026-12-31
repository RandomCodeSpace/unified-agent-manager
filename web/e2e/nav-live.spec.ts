import { refuseThreadWrites, savedThreads } from './state';
import path from 'node:path';
import type { BrowserContext, Page, WebSocketRoute } from '@playwright/test';
import {
  switchTarget,
  conversation,
  expect,
  openHome,
  send,
  startThread,
  test,
  threadState,
  type Project,
  rowName,
} from './harness';
import { ownService } from './shell-helpers';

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
const LOST = 'Connection lost, reconnecting. Work continues on the server.';

test('four tabs on plain HTTP each take live updates over one WebSocket, with no EventSource', async ({
  context,
  page,
  project,
  model,
}) => {
  model
    .title('four tabs prompt', 'Four tabs thread')
    .reply('four tabs prompt', 'one two three', { latency: 200, chunkSize: 4 });
  const url = await startThread(page, project, 'four tabs prompt');
  await expect(threadState(page, 'Finished')).toBeVisible();
  model.reply('second for all tabs', 'Every tab sees this.', { latency: 100, chunkSize: 4 });

  const tabs: Page[] = [];
  const sockets: string[][] = [];
  const sources: string[] = [];
  for (let i = 0; i < 4; i++) {
    const tab = await context.newPage();
    const own: string[] = [];
    sockets.push(own);
    tab.on('websocket', (ws) => own.push(new URL(ws.url()).pathname));
    tab.on('request', (r) => {
      if (r.resourceType() === 'eventsource') sources.push(r.url());
    });
    await tab.goto(url);
    await expect(conversation(tab).getByText('one two three')).toBeVisible();
    tabs.push(tab);
  }
  await send(tabs[0], 'second for all tabs');
  for (const tab of tabs) await expect(conversation(tab).getByText('Every tab sees this.')).toBeVisible();
  // One socket per stream the tab follows, and no other kind.
  for (const own of sockets) expect([...new Set(own)]).toEqual(['/api/events/socket']);
  expect(sources).toEqual([]);
  // The last tab still answers ordinary requests at once: no connection pool is exhausted.
  await threads(tabs[3]).getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(tabs[3].getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
  for (const tab of tabs) await tab.close();
});

test('while the first stream opens, also after a failed try, the page loads and says nothing of a lost connection', async ({
  page,
  uam,
  project,
}) => {
  const id = await idleThread(uam.api, project, 'Slow first stream');
  // The first try is refused at once, and the next one waits, as behind a proxy that is slow to reach the service.
  let tries = 0;
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    tries++;
    void ws.close();
  });
  await page.route(/\/api\/events\?/, async (route) => {
    tries++;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.continue();
  });
  await page.addInitScript((lost) => {
    new MutationObserver(() => {
      if (document.body?.innerText.includes(lost)) (window as unknown as { saidLost: boolean }).saidLost = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, LOST);
  await page.goto(`/#task=${id}`);
  await expect(page.getByText('Loading the conversation…')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Slow first stream' })).toBeVisible();
  expect(tries).toBeGreaterThan(1);
  expect(await page.evaluate(() => (window as unknown as { saidLost?: boolean }).saidLost ?? false)).toBe(false);
});

test('a stream that goes silent without closing is shown as lost and reopened, and live updates resume', async ({
  page,
  uam,
  project,
  model,
}) => {
  const id = await idleThread(uam.api, project, 'Silent stream thread');
  model.reply('after the silence', 'Live again after the silence.');
  // The sockets open when `silent` is set stop passing the service's frames on; a socket opened later is left alone.
  let silent = false;
  let openedBefore = Infinity;
  let heartbeats = 0;
  const opened: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    const index = opened.push(ws) - 1;
    const server = ws.connectToServer();
    server.onMessage((m) => {
      if (String(m).includes('keep-alive')) heartbeats++;
      if (!silent || index >= openedBefore) ws.send(m);
    });
    ws.onMessage((m) => server.send(m));
  });
  await page.clock.install();
  await page.goto(`/#task=${id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Silent stream thread' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeAttached();
  // The silence counts from a heartbeat: the service writes one every 15 s.
  await expect.poll(() => heartbeats, { timeout: 30_000 }).toBeGreaterThan(0);
  openedBefore = opened.length;
  silent = true;

  await page.clock.fastForward('00:40');
  await expect(page.getByRole('status').filter({ hasText: LOST })).toBeAttached();
  await page.clock.fastForward('00:10');
  await expect.poll(() => opened.length).toBeGreaterThan(openedBefore);
  await expect(page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeAttached();
  await send(page, 'after the silence');
  await expect(conversation(page).getByText('Live again after the silence.')).toBeVisible();
});

test('switching Threads keeps the one event stream open: the service moves it, and the new Thread stays live', async ({
  page,
  uam,
  project,
  model,
}) => {
  const first = await idleThread(uam.api, project, 'Stream first thread');
  const second = await idleThread(uam.api, project, 'Stream second thread');
  model.reply('after the switch', 'Live on the second Thread.');
  const sockets: string[] = [];
  const watches: string[] = [];
  page.on('websocket', (ws) => sockets.push(new URL(ws.url()).searchParams.get('path') ?? ''));
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/events/watch') watches.push(r.method());
  });
  const connected = page.getByRole('status').filter({ hasText: /^Connected$/ });
  await page.goto(`/#task=${first}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Stream first thread' })).toBeVisible();
  await expect(connected).toBeAttached();
  expect(sockets).toHaveLength(1);
  expect(sockets[0]).toContain(`session=${first}`);

  for (const [id, name] of [
    [second, 'Stream second thread'],
    [first, 'Stream first thread'],
    [second, 'Stream second thread'],
  ]) {
    await page.evaluate((hash) => (location.hash = hash), `#task=${id}`);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(connected).toBeAttached();
  }
  // No stream reopened, so no snapshot of the whole workspace: one watch per switch on the stream already open.
  expect(sockets).toHaveLength(1);
  expect(watches).toEqual(['POST', 'POST', 'POST']);
  await send(page, 'after the switch');
  await expect(conversation(page).getByText('Live on the second Thread.')).toBeVisible();
});

/** A browser with page notifications and no service worker; every notification shown and permission request is recorded. */
async function notifyingContext(context: BrowserContext) {
  await context.addInitScript(() => {
    const w = window as unknown as { shown: { title: string; note: unknown }[]; asked: number };
    w.shown = [];
    w.asked = 0;
    Object.defineProperty(Navigator.prototype, 'serviceWorker', { configurable: true, get: () => undefined });
    // The browser's own prompt (the context grants it). Headless Chromium reports `permission` as denied even then,
    // so the answer is kept here, for every tab of the context, as the browser would keep it.
    const Real = window.Notification;
    class Recorded {
      static get permission(): NotificationPermission {
        return localStorage.getItem('e2e.notify-permission') === 'granted' ? 'granted' : 'default';
      }
      static async requestPermission() {
        w.asked++;
        const answer = await Real.requestPermission();
        localStorage.setItem('e2e.notify-permission', answer);
        return answer;
      }
      onclick: (() => void) | null = null;
      constructor(public title: string) {
        w.shown.push({ title, note: this });
      }
      close() {}
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: Recorded });
  });
}
/** The titles of the notices for this case's threads: one that an earlier case left can finish now, too. */
const shown = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { shown: { title: string }[] }).shown
      .map((n) => n.title)
      .filter((title) => title.startsWith('Notify ')),
  );
const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: number }).asked);

test('notifications: permission is asked only when turned on; a Thread finishing off screen is announced once across tabs, never while on screen; clicking opens it', async ({
  browser,
  uam,
  project,
  model,
}) => {
  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 1280, height: 900 } });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    await context.grantPermissions(['notifications']);
    await notifyingContext(context);
    const bystander = await idleThread(uam.api, project, 'Notify bystander');
    // Named by hand: the notice carries the name the Thread has when its turn ends, and a background title may land later.
    const target = await idleThread(uam.api, project, 'Notify target');
    const url = `${uam.url}/#task=${target}`;
    model.reply('notify me later', Array.from({ length: 6 }, (_, i) => `notify line ${i + 1}`).join('\n\n'), {
      latency: 100,
      chunkSize: 4,
    });
    model.reply('again while watching', 'Watched reply.');
    model.reply('third off screen', Array.from({ length: 6 }, (_, i) => `third line ${i + 1}`).join('\n\n'), {
      latency: 100,
      chunkSize: 4,
    });
    const a = await context.newPage();
    const b = await context.newPage();
    await a.goto('/#settings');
    await a
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Appearance & notifications', exact: true })
      .click();
    const toggle = a.getByRole('switch', { name: 'Notify me when a thread needs me or finishes' });
    await expect(toggle).not.toBeChecked();
    expect(await asked(a)).toBe(0);
    await switchTarget(toggle).click();
    await expect(toggle).toBeChecked();
    expect(await asked(a)).toBe(1);
    await expect(a.getByText(/only while UAM is open in a tab/)).toBeVisible();
    await openHome(b);

    await a.goto(url);
    await send(a, 'notify me later');
    await expect(conversation(a).getByText('notify me later')).toBeVisible();
    await a.goto(`/#task=${bystander}`);
    await expect(a.getByRole('heading', { level: 1, name: 'Notify bystander' })).toBeVisible();
    await expect.poll(async () => [...(await shown(a)), ...(await shown(b))]).toEqual(['Notify target: Finished']);

    // On screen in a visible page: not announced.
    await a.goto(url);
    await send(a, 'again while watching');
    await expect(conversation(a).getByText('Watched reply.')).toBeVisible();
    await expect(threadState(a, 'Finished')).toBeVisible();
    // A turn that ends off screen afterwards is announced: the watched one before it was not.
    await send(a, 'third off screen');
    await a.goto(`/#task=${bystander}`);
    await expect
      .poll(async () => [...(await shown(a)), ...(await shown(b))])
      .toEqual(['Notify target: Finished', 'Notify target: Finished']);

    // A click on the notice opens its Thread in the tab that showed it.
    const holder = (await shown(a)).length ? a : b;
    await holder.evaluate(() =>
      (window as unknown as { shown: { title: string; note: { onclick: () => void } }[] }).shown
        .find((n) => n.title.startsWith('Notify target'))!
        .note.onclick(),
    );
    await expect(holder).toHaveURL(url);
    await expect(holder.getByRole('heading', { level: 1, name: 'Notify target' })).toBeVisible();
  } finally {
    await context.close();
  }
});

/** Puts the page in the background, or back in front, as a tab switch does. */
const background = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

/** The offer to turn notifications on, over the pane. */
const notifyOffer = (page: Page) => page.getByRole('status').filter({ hasText: /notification/i });

test('a Thread that finishes while the page is hidden offers notifications once: Turn on asks the browser, Not now is for good', async ({
  browser,
  uam,
  project,
  model,
}) => {
  model.reply('offer on screen', 'Reply to offer on screen.');
  // These two are answered once the page is hidden, so that their turns end then.
  let answer = () => {};
  let away: Promise<void>;
  for (const prompt of ['offer hidden', 'offer again'])
    model.on({ userMessage: prompt }, async () => {
      await away;
      return { content: `Reply to ${prompt}.` };
    });
  for (const choice of ['Not now', 'Turn on']) {
    const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 1280, height: 900 } });
    try {
      expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
      await context.grantPermissions(['notifications']);
      await notifyingContext(context);
      const page = await context.newPage();
      await page.goto(`/#task=${await idleThread(uam.api, project, `Offer ${choice}`)}`);
      const turn = async (prompt: string, hidden: boolean) => {
        away = new Promise((resolve) => (answer = resolve));
        await send(page, prompt);
        if (hidden) {
          await expect(threadState(page, 'Working')).toBeVisible();
          await background(page, true);
          answer();
        }
        await expect(conversation(page).getByText(`Reply to ${prompt}.`)).toBeVisible();
        await expect(threadState(page, 'Finished')).toBeVisible();
        if (hidden) await background(page, false);
      };
      await turn('offer on screen', false);
      await expect(notifyOffer(page)).toHaveCount(0);

      await turn('offer hidden', true);
      await expect(notifyOffer(page)).toContainText('Get a notification when a thread needs you or finishes?');
      // The offer is a line between the newest reply and the field.
      const [offer, field, reply] = await Promise.all([
        notifyOffer(page).boundingBox(),
        page.getByRole('textbox', { name: 'Message' }).boundingBox(),
        conversation(page).getByText('Reply to offer hidden.', { exact: true }).boundingBox(),
      ]);
      expect(reply!.y + reply!.height).toBeLessThanOrEqual(offer!.y);
      expect(offer!.y + offer!.height).toBeLessThan(field!.y);
      expect(await asked(page)).toBe(0);
      await notifyOffer(page).getByRole('button', { name: choice }).click();
      await expect(notifyOffer(page)).toHaveCount(0);
      expect(await asked(page)).toBe(choice === 'Turn on' ? 1 : 0);
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('uam.notify')))
        .toBe(choice === 'Turn on' ? 'page' : null);

      // Never again, also after a reload.
      await page.reload();
      await turn('offer again', true);
      await expect(notifyOffer(page)).toHaveCount(0);
      expect(await asked(page)).toBe(0);
    } finally {
      await context.close();
    }
  }
});

test('on an iPhone the offer says that notifications need the installed app, and fits the screen', async ({
  browser,
  uam,
  project,
  model,
}) => {
  model.reply('phone offer', 'Reply for the phone.');
  const context = await browser.newContext({
    baseURL: uam.url,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
  });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const page = await context.newPage();
    await page.goto(`/#task=${await idleThread(uam.api, project, 'Phone offer')}`);
    await send(page, 'phone offer');
    await background(page, true);
    await expect(conversation(page).getByText('Reply for the phone.')).toBeVisible();
    await background(page, false);
    const offer = notifyOffer(page);
    await expect(offer).toContainText('Notifications work here only in the installed app');
    await expect(offer).toContainText('tap Share, then Add to Home Screen');
    await expect(offer.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
    const box = (await offer.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await offer.getByRole('button', { name: 'Not now' }).click();
    await expect(offer).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('the app manifest is served and the service worker registers when notifications are turned on', async ({
  browser,
  uam,
}) => {
  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 1280, height: 900 } });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    await context.grantPermissions(['notifications']);
    const page = await context.newPage();
    await page.goto('/#settings');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    const manifest = (await (await context.request.get(href!)).json()) as {
      name: string;
      start_url: string;
      display: string;
      icons: { src: string }[];
    };
    expect(manifest).toMatchObject({ name: 'UAM', start_url: '/', display: 'standalone' });
    for (const icon of manifest.icons) expect((await context.request.get(icon.src)).status()).toBe(200);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/')) === undefined)).toBe(
      true,
    );

    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Appearance & notifications', exact: true })
      .click();
    const toggle = page.getByRole('switch', { name: 'Notify me when a thread needs me or finishes' });
    await switchTarget(toggle).click();
    await expect(toggle).toBeChecked();
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.scriptURL ?? ''),
      )
      .toMatch(/\/sw\.js$/);
  } finally {
    await context.close();
  }
});

test('a save the service refuses shows a strip over the pane until a save succeeds', async ({
  browser,
  uam,
  workdir,
}) => {
  const own = await ownService(browser, uam.mock.url, workdir);
  const config = path.join(own.root, 'config');
  try {
    const { page } = own;
    const api = async (method: string, route: string, data?: unknown) =>
      (await own.context.request.fetch(route, { method, data })).json();
    const id = await idleThread(api, own.project, 'Save target');
    await page.goto(`/#task=${id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Save target' })).toBeVisible();
    const strip = page.getByText(/^Threads could not be saved: .*UAM tries again every 30 seconds\.$/);
    await expect(strip).toHaveCount(0);

    refuseThreadWrites(config, true);
    await api('PATCH', `/api/sessions/${id}`, { name: 'Save refused' });
    await expect(strip).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Save refused' })).toBeVisible();
    refuseThreadWrites(config, false);
    await api('PATCH', `/api/sessions/${id}`, { name: 'Save accepted' });
    await expect(page.getByRole('heading', { level: 1, name: 'Save accepted' })).toBeVisible();
    await expect(strip).toHaveCount(0);
    // The page has the name at once; the file is written a moment later, with whatever else changed.
    await expect.poll(() => JSON.stringify(savedThreads(config))).toContain('Save accepted');
  } finally {
    refuseThreadWrites(config, false);
    await own.stop();
  }
});

test('with browser storage refusing every read and write the app renders, opens Threads and shelves', async ({
  browser,
  uam,
  project,
}) => {
  const open = await idleThread(uam.api, project, 'Storage open thread');
  const settled = await idleThread(uam.api, project, 'Storage settled thread');
  await uam.api('POST', `/api/sessions/${settled}/settle`, {});
  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 1280, height: 900 } });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    await context.addInitScript(() => {
      const refuse = () => {
        throw new DOMException('Access is denied.', 'SecurityError');
      };
      Storage.prototype.getItem = refuse;
      Storage.prototype.setItem = refuse;
      Storage.prototype.removeItem = refuse;
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openHome(page);
    await threads(page)
      .getByRole('button', { name: rowName({ title: 'Storage open thread' }) })
      .click();
    await expect(page).toHaveURL(new RegExp(`#task=${open}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Storage open thread' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    const shelf = threads(page).getByRole('button', { name: /^Settled \d+/ });
    const was = await shelf.getAttribute('aria-expanded');
    await shelf.click();
    await expect(shelf).toHaveAttribute('aria-expanded', was === 'true' ? 'false' : 'true');
    await expect(page.getByText('UAM cannot draw this page')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
