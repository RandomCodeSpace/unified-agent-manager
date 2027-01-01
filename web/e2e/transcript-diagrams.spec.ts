// A diagram's card has its height before the diagram is drawn, so the text under it stays where it is.
import type { Browser, Page } from '@playwright/test';
import { conversation, expect, send, startThread, test, threadState } from './harness';
import { line, lines, settledScrollTop } from './transcript-helpers';

const ABOVE = 'The flow is this:';
const UNDER = 'The text under the diagram.';
// Taller than the 120 px a card takes before anything is known of its diagram.
const FLOW = 'graph TD\n  A[Start] -->|go| B{Ready?}\n  B --> C[(Store)]\n  C --> D[End]';
const STATES = 'stateDiagram-v2\n  Idle --> Busy: start\n  Busy --> Idle: done\n  Busy --> Failed: error';
const reply = (source: string) => `${ABOVE}\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\n${UNDER}`;

/** Notes, on every frame that shows the text under the diagram, how far it is from the text above it. */
const watchGap = (page: Page) =>
  page.addInitScript(
    ([above, under]) => {
      const gaps: number[] = [];
      Object.assign(window, { gaps });
      const look = () => {
        const p = [...document.querySelectorAll('.nd-conversation-view p')];
        const [a, u] = [above, under].map((text) => p.find((el) => el.textContent === text)?.getBoundingClientRect());
        if (a && u && u.top < innerHeight && u.bottom > 0) {
          const gap = Math.round(u.top - a.bottom);
          if (gaps.at(-1) !== gap) gaps.push(gap);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    [ABOVE, UNDER],
  );
const gaps = (page: Page) => page.evaluate(() => (window as unknown as { gaps: number[] }).gaps);

async function freshReader(browser: Browser, url: string, token: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  expect((await context.request.post(new URL('/api/login', url).href, { data: { token } })).status()).toBe(204);
  const page = await context.newPage();
  await watchGap(page);
  return page;
}

test('a diagram scrolled to or shown again takes its height at once, and the text under it does not move', async ({
  page,
  project,
  model,
  browser,
  uam,
}) => {
  test.setTimeout(150_000);
  model.reply('draw the flow', reply(FLOW));
  model.reply('and then some', lines(120));
  const url = await startThread(page, project, 'draw the flow');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'and then some');
  await expect(conversation(page).getByText(line(120), { exact: true })).toBeAttached();
  await expect(threadState(page, 'Finished')).toBeVisible();

  // A browser that never drew it: the parts near the view are in the page, so the drawing is ready when it comes into view.
  const reader = await freshReader(browser, url, uam.token);
  await reader.goto(url);
  const conv = conversation(reader);
  await expect(conv.getByText(line(120), { exact: true })).toBeInViewport();
  const store = conv.getByRole('application', { name: 'Flowchart, 4 steps' }).getByText('Store', { exact: true });
  await conv.hover();
  for (let i = 0; i < 40 && (await settledScrollTop(reader)) > 0; i++) {
    await reader.mouse.wheel(0, -300);
    // Once it is in the page, its height is found ahead of the view. A slow computer reads the code for it a little later.
    if (await conv.getByText(ABOVE, { exact: true }).count())
      await expect.poll(() => reader.evaluate(() => localStorage.getItem('uam.graphHeights'))).toMatch(/\d{3}/);
  }
  await expect(store).toBeInViewport();
  await settledScrollTop(reader);
  expect(await gaps(reader), 'gap while scrolled to').toHaveLength(1);
  // Shown again after a jump, and after another view took its place.
  await conv.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(store).not.toBeInViewport();
  await conv.evaluate((el) => (el.scrollTop = 0));
  await expect(store).toBeInViewport();
  await settledScrollTop(reader);
  await reader.evaluate(() => (location.hash = '#settings'));
  await expect(store).toHaveCount(0);
  await reader.goBack();
  await expect(store).toBeInViewport();
  await settledScrollTop(reader);
  expect(await gaps(reader), 'gap when shown again').toHaveLength(1);
  const drawn = (await gaps(reader))[0];
  expect(drawn).toBeGreaterThan(200);
  await reader.context().close();
});

for (const [what, source] of [
  ['React Flow', FLOW],
  ['Mermaid', STATES],
])
  test(`a ${what} diagram in view after a reload does not move the text under it`, async ({
    page,
    project,
    model,
    browser,
    uam,
  }) => {
    model.reply('draw it', reply(source));
    const url = await startThread(page, project, 'draw it');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const reader = await freshReader(browser, url, uam.token);
    const conv = conversation(reader);
    const drawing =
      source === FLOW
        ? conv.getByRole('application', { name: 'Flowchart, 4 steps' }).getByText('Store', { exact: true })
        : conv.getByRole('img', { name: /^State diagram/ });
    await reader.goto(url);
    await expect(drawing).toBeVisible({ timeout: 30_000 });
    // The browser notes the height of the drawing, and one frame later the one of its card.
    await expect.poll(() => reader.evaluate(() => Number(localStorage.getItem('uam.graphFrame')))).toBeGreaterThan(0);
    await reader.reload();
    await expect(drawing).toBeVisible({ timeout: 30_000 });
    expect(await gaps(reader), 'gap after the reload').toHaveLength(1);
    await reader.context().close();
  });
