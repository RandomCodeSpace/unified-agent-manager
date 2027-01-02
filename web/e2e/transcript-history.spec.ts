// Older history: the service opens a conversation with its newest 24 items or 24 KiB and sends older
// pages of 50 items or 64 KiB (internal/web/history_page.go) as the reader scrolls up. Twelve turns
// of about 16 KiB each make a history of four or more pages without sixty scripted turns; each
// reply's bulk is one code block, which the page caps at 480 px, so the history stays a few screens tall.
import type { Browser, Page, Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  foundIn,
  openSearch,
  send,
  startThread,
  test,
  threadState,
  turnDetails,
  type Model,
  type Project,
} from './harness';
import { ownService } from './shell-helpers';
import {
  bring,
  expectPinned,
  frames,
  gap,
  line,
  lines,
  loadingPage,
  offsetOf,
  openEnd,
  perLine,
  readThrough,
  settledScrollTop,
  topItem,
} from './transcript-helpers';

const TURNS = 12;
const ask = (n: number) => `history turn ${String(n).padStart(2, '0')}`;
const answer = (n: number) => `Reply ${n} of the history`;
const bulk = (n: number) => Array.from({ length: 10 }, (_, k) => `${n}.${k} ${'x'.repeat(1600)}`).join('\n');

/** `turns` finished turns (twelve by default) in one Thread; returns its URL. */
async function history(page: Page, project: Project, model: Model, turns = TURNS) {
  for (let n = 1; n <= turns; n++)
    model.reply(ask(n), `${answer(n)}\n\n\`\`\`text\n${bulk(n)}\n\`\`\`\n`, { chunkSize: 8000 });
  const url = await startThread(page, project, ask(1));
  for (let n = 1; n <= turns; n++) {
    if (n > 1) await send(page, ask(n));
    await expect(conversation(page).getByText(answer(n), { exact: true })).toBeAttached();
    await expect(threadState(page, 'Finished')).toBeVisible();
  }
  return url;
}

/** A second reader with no cached pages: a fresh browser context signed in. Its window is lower than the newest page, so nothing older is read on opening. */
async function freshReader(browser: Browser, url: string, token: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 600 } });
  const res = await context.request.post(new URL('/api/login', url).href, { data: { token } });
  expect(res.status()).toBe(204);
  return context.newPage();
}

/** Holds every older-history request until the case lets it go, so the reader's place can be read before the page lands. */
async function holdHistory(page: Page) {
  const held: Route[] = [];
  const failed: number[] = [];
  await page.route(/\/api\/sessions\/[^/]+\/history\?/, (route) => {
    held.push(route);
  });
  page.on('response', (r) => {
    if (/\/api\/sessions\/[^/]+\/history\?/.test(r.url()) && r.status() >= 400) failed.push(r.status());
  });
  return { held, failed };
}

/** Scrolls the conversation up, with the pointer in its margin so no code block takes the wheel. */
async function wheelUp(page: Page, px: number) {
  const box = (await conversation(page).boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  await page.mouse.wheel(0, -px);
  await settledScrollTop(page);
}

const replyCounts = (page: Page) =>
  conversation(page).evaluate((el) => {
    const counts: Record<string, number> = {};
    for (const p of el.querySelectorAll('p')) {
      const m = /^Reply (\d+) of the history$/.exec(p.textContent ?? '');
      if (m) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
    }
    return counts;
  });

/**
 * Scrolls up until `done`, letting each held page land only after the topmost item's place was
 * read, and checks that place after the page landed (±4 px). Returns every reply seen.
 */
async function pageUp(page: Page, hold: Awaited<ReturnType<typeof holdHistory>>, done: () => Promise<boolean>) {
  const seen = new Set<string>();
  let pages = 0;
  const sample = async () => {
    const counts = await replyCounts(page);
    expect(
      Object.entries(counts).filter(([, c]) => c > 1),
      'a reply shown twice',
    ).toEqual([]);
    for (const n of Object.keys(counts)) seen.add(n);
  };
  await sample();
  const loading = loadingPage(conversation(page));
  for (let i = 0; i < 40 && !(await done()); i++) {
    await wheelUp(page, 1500);
    await sample();
    // The next page can already be in flight as a read-ahead. Keep scrolling until the reader requests it.
    if (!hold.held.length || !(await loading.count())) continue;
    await expect(loading).toBeVisible();
    const anchor = await topItem(page);
    await hold.held.shift()!.continue();
    await expect(loading).toHaveCount(0);
    await frames(page);
    const moved = await offsetOf(page, anchor.text);
    expect(moved, 'the item in view stayed in the DOM').not.toBeNull();
    expect(Math.abs(moved! - anchor.offset), 'the item in view stayed put').toBeLessThanOrEqual(4);
    pages++;
    await sample();
  }
  return { seen, pages };
}

test('scrolling up pages older history to the first message, holds still while a new turn streams, and Jump to bottom lands on the new reply', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  test.setTimeout(120_000);
  const url = await history(page, project, model);
  const reader = await freshReader(browser, url, uam.token);
  const hold = await holdHistory(reader);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.getByText(answer(TURNS), { exact: true })).toBeAttached();
  await expect(conv.getByText(answer(1), { exact: true })).toHaveCount(0);

  const first = conv.getByText(ask(1), { exact: true });
  const { seen, pages } = await pageUp(reader, hold, async () => (await first.count()) > 0);
  await expect(first).toBeAttached();
  expect(pages, 'older pages read').toBeGreaterThanOrEqual(2);
  expect([...seen].map(Number).sort((a, b) => a - b)).toEqual(Array.from({ length: TURNS }, (_, i) => i + 1));
  await expect(openEnd(conv)).toHaveCount(0);
  await expect(conv.getByText('Earlier history was truncated', { exact: false })).toHaveCount(0);
  expect(hold.failed).toEqual([]);
  await reader.context().close();

  model.reply('history live turn', lines(120), perLine(60));
  const live = await freshReader(browser, url, uam.token);
  const liveHold = await holdHistory(live);
  await live.goto(url);
  const liveConv = conversation(live);
  await expect(liveConv.getByText(answer(TURNS), { exact: true })).toBeAttached();
  await pageUp(live, liveHold, async () => (await liveConv.getByText(answer(4), { exact: true }).count()) > 0);
  // Let any further page land, then hold the reader's place. Unrouting lets a request still held
  // (a read-ahead the last page started) go on, so such a route is already handled.
  await live.unroute(/\/api\/sessions\/[^/]+\/history\?/);
  for (const r of liveHold.held.splice(0))
    await r.continue().catch((err: Error) => {
      if (!err.message.includes('Route is already handled')) throw err;
    });
  await expect(loadingPage(liveConv)).toHaveCount(0);
  await settledScrollTop(live);
  const anchor = await topItem(live);

  // The other tab sends the next prompt; the reader sees it stream in below.
  const below = await gap(live);
  await send(page, 'history live turn');
  await expect.poll(() => gap(live)).toBeGreaterThan(below + 500);
  await expect(threadState(live, 'Working')).toBeVisible();
  await expect.poll(() => gap(live)).toBeGreaterThan(below + 1000);
  expect(Math.abs((await offsetOf(live, anchor.text))! - anchor.offset)).toBeLessThanOrEqual(4);
  const jump = live.getByRole('button', { name: 'Go to the newest message' });
  await expect(jump.first()).toBeVisible();

  await jump.first().click();
  await expect(threadState(live, 'Finished')).toBeVisible();
  await expect(liveConv.getByText(line(120), { exact: true })).toBeInViewport();
  await expectPinned(live);
  const said = await readThrough(live, /Reply \d+ of the history|stream line \d{3}/);
  expect(said.slice(-121)).toEqual([answer(TURNS), ...Array.from({ length: 120 }, (_, i) => line(i + 1))]);
  expect(new Set(said).size, 'nothing stands twice').toBe(said.length);
  await live.context().close();
});

test('Jump to bottom while an older page loads: the next scroll up waits for that page again, and shows it', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  const turns = 4;
  const url = await history(page, project, model, turns);
  const reader = await freshReader(browser, url, uam.token);
  const { held } = await holdHistory(reader);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.getByText(answer(turns), { exact: true })).toBeVisible();
  const loading = loadingPage(conv);
  const readsPage = () =>
    expect(async () => {
      await wheelUp(reader, 1500);
      await expect(loading).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
  await readsPage();
  await reader.getByRole('button', { name: 'Go to the newest message' }).click();
  await expectPinned(reader);
  await expect(loading).toHaveCount(0);

  // A read ahead of the reader goes on after the jump, and this scroll takes it; else it is read again.
  await readsPage();
  expect(held.length).toBeLessThanOrEqual(2);
  await Promise.allSettled(held.map((route) => route.continue()));
  await expect(loading).toHaveCount(0);
  await bring(reader, conv.getByText(ask(1), { exact: true }));
  await expect(conv.getByText(ask(1), { exact: true })).toBeInViewport();
  await reader.context().close();
});

test('a turn longer than the first page says its time at its end before its prompt is loaded', async ({
  page,
  project,
  model,
  uam,
}) => {
  model.toolRound(
    'long turn',
    Array.from({ length: 30 }, (_, n) => ({
      id: `call_part_${n}`,
      name: 'glob',
      arguments: { pattern: `part-${n}-*.txt` },
    })),
    'Read every part.',
  );
  const { id } = (await uam.api('POST', '/api/sessions', {
    project_id: project.id,
    provider: 'copilot',
    model: 'mock/mock-1',
    name: 'Long turn',
    mode: 'yolo',
    prompt: 'long turn',
  })) as { id: string };
  const ended = async () => ((await uam.api('GET', `/api/sessions/${id}`)) as { state: string }).state;
  await expect.poll(ended).toBe('completed');

  await holdHistory(page);
  await page.goto(`${uam.url}/#task=${id}`);
  const conv = conversation(page);
  await expect(conv.getByText('Read every part.', { exact: true })).toBeVisible();
  await expect(conv.getByText('long turn', { exact: true })).toHaveCount(0);
  await expect(turnDetails(page)).toHaveAccessibleName(/^<?\d+(?:\.\d+)?s\s*, details of this turn$/);
  await turnDetails(page).hover();
  await expect(conv.getByRole('button', { name: 'Copy message' })).toBeVisible();
});

test('Home reaches the first message in one press, reading every older page', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  test.setTimeout(120_000);
  const url = await history(page, project, model);
  const reader = await freshReader(browser, url, uam.token);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.getByText(answer(TURNS), { exact: true })).toBeVisible();
  await expect(conv.getByText(ask(1), { exact: true })).toHaveCount(0);
  await conv.focus();
  await reader.keyboard.press('Home');
  await expect(conv.getByText(ask(1), { exact: true })).toBeInViewport();
  await expect(openEnd(conv)).toHaveCount(0);
  await reader.context().close();
});

test('the rail beside the conversation goes to a message whose page is not loaded, by pointer and by keyboard', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  test.setTimeout(120_000);
  const url = await history(page, project, model);
  const reader = await freshReader(browser, url, uam.token);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.getByText(answer(TURNS), { exact: true })).toBeVisible();
  const rail = reader.getByRole('slider', { name: 'Your messages' });
  /** "2 of 12, 16:42: history turn 02", and the start of the answer once its page is loaded. */
  const at = (n: number) => new RegExp(`^${n} of ${TURNS}, .+: ${ask(n)}(\\. Answer: Reply ${n} of the history .+)?$`);
  await expect(rail).toHaveAttribute('aria-valuetext', at(TURNS));
  await expect(conv.getByText(ask(2), { exact: true })).toHaveCount(0);

  // The second of twelve marks: the card says it before anything is loaded.
  const box = (await rail.boundingBox())!;
  const second = { x: box.x + 6, y: box.y + (box.height * 1.5) / TURNS };
  await reader.mouse.move(second.x, second.y);
  await expect(reader.getByText(ask(2), { exact: true })).toBeVisible();
  await expect(rail).toHaveAttribute('aria-valuetext', at(2));
  await expect(conv.getByText(ask(2), { exact: true })).toHaveCount(0);
  await reader.mouse.click(second.x, second.y);
  const landed = async (n: number) => {
    await expect(conv.getByText(ask(n), { exact: true })).toBeInViewport();
    const fromTop = async () => {
      const [top, message] = await Promise.all([
        conv.evaluate((el) => el.getBoundingClientRect().top),
        conv.getByText(ask(n), { exact: true }).evaluate((el) => el.closest('[data-id]')!.getBoundingClientRect().top),
      ]);
      return message - top;
    };
    await expect.poll(fromTop, 'the message stands near the top').toBeLessThanOrEqual(80);
    expect(await fromTop()).toBeGreaterThanOrEqual(0);
    await expect(rail).toHaveAttribute('aria-valuetext', at(n));
  };
  await landed(2);

  await rail.focus();
  await reader.keyboard.press('End');
  await reader.keyboard.press('ArrowUp');
  await reader.keyboard.press('ArrowUp');
  await expect(rail).toHaveAttribute('aria-valuetext', at(TURNS - 2));
  await reader.keyboard.press('Enter');
  await landed(TURNS - 2);

  // Back at the end by keyboard, the last message is the marked one.
  await reader.getByRole('button', { name: 'Go to the newest message' }).press('Enter');
  await expect(rail).toHaveAttribute('aria-valuetext', at(TURNS));
  await reader.context().close();

  // A second click while the pages to the first one's message load: no further page is read for the first.
  const other = await freshReader(browser, url, uam.token);
  const hold = await holdHistory(other);
  await other.goto(url);
  await expect(other.getByRole('slider', { name: 'Your messages' })).toBeVisible();
  await other.mouse.click(second.x, second.y);
  await expect.poll(() => hold.held.length).toBe(1);
  await other.mouse.click(second.x, box.y + (box.height * (TURNS - 0.5)) / TURNS);
  await hold.held.shift()!.continue();
  await expect(loadingPage(conversation(other))).toHaveCount(0);
  await expect(conversation(other).getByText(ask(TURNS), { exact: true })).toBeInViewport();
  await other.context().close();
});

test('Home reaches the top of a short Thread in one press, its unseen tall replies included', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  // Six tall, light replies: the whole Thread is one page, and a reader opening it at its end has never drawn the earlier ones.
  const turns = 6;
  for (let n = 1; n <= turns; n++) model.reply(ask(n), `${answer(n)}\n\n${lines(120)}`);
  const url = await startThread(page, project, ask(1));
  for (let n = 1; n <= turns; n++) {
    if (n > 1) await send(page, ask(n));
    await expect.poll(() => model.served().some((s) => s.fixture === `reply ${ask(n)}`)).toBe(true);
    await expect(threadState(page, 'Finished')).toBeVisible();
  }
  const reader = await freshReader(browser, url, uam.token);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.getByText(line(120), { exact: true })).toBeInViewport();
  await conv.focus();
  await reader.keyboard.press('Home');
  await expect.poll(() => settledScrollTop(reader)).toBe(0);
  await expect(openEnd(conv)).toHaveCount(0);
  await expect(conv.getByText(ask(1), { exact: true })).toBeInViewport();
  await reader.context().close();
});

test('a conversation at its end stays there when something above gets shorter and nobody scrolled', async ({
  page,
  project,
  model,
}) => {
  for (const n of [1, 2, 3]) model.reply(ask(n), `${answer(n)}\n\n${lines(30)}`);
  await startThread(page, project, ask(1));
  await expect(threadState(page, 'Finished')).toBeVisible();
  for (const n of [2, 3]) {
    await send(page, ask(n));
    await expect(conversation(page).getByText(answer(n), { exact: true })).toBeAttached();
    await expect(threadState(page, 'Finished')).toBeVisible();
  }
  await page.reload();
  await expect(conversation(page).getByText(line(30), { exact: true }).last()).toBeInViewport();
  const end = () =>
    conversation(page).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) <= 2);
  await expect.poll(end).toBe(true);
  // For one moment the answer is not there, as a card that gets its real height. The browser moves the page to the new end.
  await conversation(page).evaluate((el) => {
    const reply = [...el.querySelectorAll<HTMLElement>('.nd-talk-message')].at(-1)!;
    const height = reply.offsetHeight;
    reply.style.display = 'none';
    el.getBoundingClientRect();
    reply.style.cssText = `block-size: ${height - 120}px; overflow: hidden`;
    // The browser can tell of this before the list measures its content.
    el.dispatchEvent(new Event('scroll'));
  });
  await expect.poll(() => settledScrollTop(page)).toBeGreaterThan(0);
  expect(await end()).toBe(true);
});

test('a short last turn after a reply larger than the first page opens with that reply read in, without scrolling', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  // The first reply alone is over the first page's 24 KiB, so that page holds only the short last turn.
  model.reply(ask(1), `${answer(1)}\n\n\`\`\`text\n${bulk(1)}\n${bulk(2)}\n\`\`\`\n`, { chunkSize: 8000 });
  model.reply(ask(2), answer(2));
  const url = await startThread(page, project, ask(1));
  await expect(conversation(page).getByText(answer(1), { exact: true })).toBeAttached();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, ask(2));
  await expect(conversation(page).getByText(answer(2), { exact: true })).toBeAttached();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reader = await freshReader(browser, url, uam.token);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.locator('pre')).toBeAttached();
  await expect(conv.getByText(answer(2), { exact: true })).toBeInViewport();
  await expectPinned(reader);
  expect(await readThrough(reader, /Reply \d+ of the history/)).toEqual([answer(1), answer(2)]);
  await expect(openEnd(conv)).toHaveCount(0);
  await reader.context().close();
});

test("after a service restart the conversation is read back from Copilot's record, to its first message", async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  test.setTimeout(90_000);
  const turns = 6;
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const url = await history(own.page, own.project, model, turns);
    await own.restart();
    // uam keeps no transcript of its own: what the reader sees next can only come from Copilot's record.
    const sessionState = path.join(own.root, 'home', '.copilot', 'session-state');
    const record = fs
      .readdirSync(sessionState)
      .map((d) => path.join(sessionState, d, 'events.jsonl'))
      .filter((f) => fs.existsSync(f));
    expect(record.some((f) => fs.readFileSync(f, 'utf8').includes(answer(1)))).toBe(true);
    for (const dir of ['config', 'run', 'cache']) {
      for (const f of fs
        .readdirSync(path.join(own.root, dir), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())) {
        expect(fs.readFileSync(path.join(f.parentPath, f.name), 'latin1'), `${dir}/${f.name}`).not.toContain(answer(1));
      }
    }

    const token = fs.readFileSync(path.join(own.root, 'config', 'web-token'), 'utf8').trim();
    const reader = await freshReader(browser, url, token);
    await reader.goto(url);
    const conv = conversation(reader);
    await expect(conv.getByText(answer(turns), { exact: true })).toBeVisible();
    const first = conv.getByText(ask(1), { exact: true });
    for (let i = 0; i < 40 && !(await first.count()); i++) {
      await wheelUp(reader, 1500);
      await expect(loadingPage(conv)).toHaveCount(0);
    }
    await expect(first).toBeAttached();
    expect(await readThrough(reader, /Reply \d+ of the history/)).toEqual(
      Array.from({ length: turns }, (_, i) => answer(i + 1)),
    );
    await expect(conv.getByText('Earlier history was truncated', { exact: false })).toHaveCount(0);
    await reader.context().close();
  } finally {
    await own.stop();
  }
});

test('a hit of the conversation search opens its Thread at that turn, older pages included', async ({
  page,
  project,
  model,
}) => {
  model.reply(ask(2), `${answer(2)}\n\nA zebra crosses here.\n\n\`\`\`text\n${bulk(2)}\n\`\`\`\n`, { chunkSize: 8000 });
  await history(page, project, model, 7);
  const long = page.url();
  // Another Thread is on screen, and this browser holds only the newest page of the first.
  model.reply('something else', 'Else it is.');
  await startThread(page, project, 'something else');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const { search } = await openSearch(page);
  await search.fill('zebra');
  await foundIn(page, 'In conversations').getByRole('button').first().click();
  await expect(page).toHaveURL(long);
  const reply = conversation(page).getByText('A zebra crosses here.', { exact: true });
  await expect(reply).toBeInViewport();
  await expect(conversation(page).getByText(answer(7), { exact: true })).not.toBeInViewport();
  await expect(page.getByText(/not in the retained history/)).toHaveCount(0);
});
