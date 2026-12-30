// Text selected in a reply gets a small bar: quote it in the message box, ask aside about it, copy it.
import type { Locator, Page } from '@playwright/test';
import { reactions } from './access-helpers';
import { conversation, expect, newThread, startThread, test, threadState } from './harness';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const LINES = Array.from({ length: 40 }, (_, n) => `Line ${n} of the answer, long enough to select a part of it.`);
/** The message box: a combobox while one of its lists is open. */
const messageBox = (page: Page) =>
  page.getByRole('textbox', { name: 'Message' }).or(page.getByRole('combobox', { name: 'Message' }));
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Actions for the selected text' });

/** Drags with the mouse over the text of `from`, or from it to `to`. */
async function drag(page: Page, from: Locator, to = from) {
  const [a, b] = [(await from.boundingBox())!, (await to.boundingBox())!];
  await page.mouse.move(a.x + 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 120, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
}
const selected = (page: Page) => page.evaluate(() => document.getSelection()!.toString());

test('a drag in a reply shows the bar beside the text; Quote and Copy take it, Ask aside keeps the draft', async ({
  page,
  project,
  model,
}) => {
  model.reply('tell me a lot', LINES.join('\n\n'));
  await startThread(page, project, 'tell me a lot');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const line = (n: number) => conv.getByText(LINES[n], { exact: true });
  await line(20).scrollIntoViewIfNeeded();

  await drag(page, line(20));
  await expect(bar(page)).toBeVisible();
  const text = await selected(page);
  expect(text.length).toBeGreaterThan(5);
  const [at, row, pane] = [
    (await bar(page).boundingBox())!,
    (await line(20).boundingBox())!,
    (await conv.boundingBox())!,
  ];
  // Just over the line, inside the conversation, and it covers none of the selected text.
  expect(at.y + at.height).toBeLessThanOrEqual(row.y);
  expect(row.y - at.y - at.height).toBeLessThan(16);
  expect(at.x).toBeGreaterThanOrEqual(pane.x);
  await bar(page).getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Copied$/ })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  // The press left the selection as it was.
  expect(await selected(page)).toBe(text);

  await messageBox(page).fill('First this.');
  await drag(page, line(20));
  await bar(page).getByRole('button', { name: 'Quote' }).click();
  await expect(messageBox(page)).toHaveValue(`First this.\n\n> ${text}\n\n`);
  await expect(messageBox(page)).toBeFocused();
  await page.keyboard.type('Why?');
  await expect(messageBox(page)).toHaveValue(`First this.\n\n> ${text}\n\nWhy?`);
  await expect(bar(page)).toHaveCount(0);

  // Two paragraphs: the bar is over them, clear of what is selected.
  await drag(page, line(20), line(22));
  await expect(bar(page)).toBeVisible();
  const over = (await bar(page).boundingBox())!;
  expect(over.y + over.height).toBeLessThanOrEqual((await line(20).boundingBox())!.y);
  await bar(page).getByRole('button', { name: 'Ask aside' }).click();
  await expect(messageBox(page)).toHaveValue(/^\/btw > Line 20 [^\n]*\n>\n> Line 21 [^\n]*\n>\n> Line 22/);
  await expect(page.getByText('Your draft is kept. It comes back after the question.')).toBeVisible();
  await messageBox(page).fill('');
  await expect(messageBox(page)).toHaveValue(`First this.\n\n> ${text}\n\nWhy?`);
});

test('a message sent in place of the side question leaves the draft that waited, also when the thread is left meanwhile', async ({
  page,
  project,
  model,
}) => {
  model.reply('tell me a lot', LINES.join('\n\n'));
  model.reply('Run the tests', 'They all pass.');
  const url = await startThread(page, project, 'tell me a lot');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await messageBox(page).fill('My draft');
  await drag(page, conversation(page).getByText(LINES.at(-1)!, { exact: true }));
  await bar(page).getByRole('button', { name: 'Ask aside' }).click();
  await expect(messageBox(page)).toHaveValue(/^\/btw > /);

  // The service takes the message once another page is open.
  let go = () => {};
  const left = new Promise<void>((resolve) => (go = resolve));
  await page.route('**/api/sessions/*/prompt', async (route) => {
    await left;
    await route.continue();
  });
  await messageBox(page).fill('Run the tests');
  await messageBox(page).press('Enter');
  await newThread(page, project);
  const taken = page.waitForResponse('**/api/sessions/*/prompt');
  go();
  await taken;
  await page.goto(url);
  await expect(conversation(page).getByText('They all pass.')).toBeVisible();
  await expect(messageBox(page)).toHaveValue('My draft');
});

test('a triple click takes one paragraph; Tab goes to the bar; Escape and a scroll close it', async ({
  page,
  project,
  model,
}) => {
  model.reply('tell me a lot', LINES.join('\n\n'));
  await startThread(page, project, 'tell me a lot');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const last = conv.getByText(LINES.at(-1)!, { exact: true });
  await last.click({ clickCount: 3 });
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);
  expect((await selected(page)).trim()).toBe(LINES.at(-1));

  await last.click({ clickCount: 3 });
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(bar(page).getByRole('button', { name: 'Quote' })).toBeFocused();
  expect((await selected(page)).trim()).toBe(LINES.at(-1));
  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);
  await expect(conv).toBeFocused();

  await last.click({ clickCount: 3 });
  await expect(bar(page)).toBeVisible();
  await page.mouse.wheel(0, -300);
  await expect(bar(page)).toHaveCount(0);
});

test('on a phone the bar is at the foot, clear of the selection and its own menu', async ({
  browser,
  page: desktop,
  uam,
  project,
  model,
}) => {
  model.reply('tell me a lot', LINES.join('\n\n'));
  const url = await startThread(desktop, project, 'tell me a lot');
  await expect(threadState(desktop, 'Finished')).toBeVisible();
  const context = await browser.newContext({
    baseURL: uam.url,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const page = await context.newPage();
    await page.goto(url);
    const conv = conversation(page);
    const line = conv.getByText(LINES[33], { exact: true });
    await line.scrollIntoViewIfNeeded();
    const cdp = await context.newCDPSession(page);
    const selectWord = async () => {
      const point = await line.evaluate((el) => {
        const range = document.createRange();
        range.setStart(el.firstChild!, 0);
        range.setEnd(el.firstChild!, 4);
        const { left, top, width, height } = range.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
      });
      // Desktop Chromium emulates the finger, but not Android's word selection.
      // Hold the real touch point while the browser extends the selection by one word.
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      try {
        const selectable = await line.evaluate((el, at) => {
          if (!el.contains(document.elementFromPoint(at.x, at.y)) || getComputedStyle(el).userSelect === 'none')
            return false;
          const selection = document.getSelection()!;
          selection.collapse(el.firstChild!, 0);
          selection.modify('extend', 'forward', 'word');
          return true;
        }, point);
        expect(selectable).toBe(true);
        expect(await selected(page)).toBe('Line');
        await expect(bar(page)).toBeVisible();
      } finally {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      expect(await selected(page)).toBe('Line');
    };
    await selectWord();
    await expect(bar(page)).toBeVisible();
    const [at, pane] = [(await bar(page).boundingBox())!, (await conv.boundingBox())!];
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width).toBeLessThanOrEqual(390);
    const clearance = pane.y + pane.height - at.y - at.height;
    const controls = await reactions(bar(page));
    expect(controls).toHaveLength(3);
    for (const control of controls) {
      expect(control.height, control.name).toBeGreaterThanOrEqual(44);
      expect(control.width, control.name).toBeGreaterThanOrEqual(44);
    }
    const text = await selected(page);
    await bar(page).getByRole('button', { name: 'Quote' }).tap();
    await expect(messageBox(page)).toHaveValue(`> ${text}\n\n`);

    // A low window, as with the keyboard up: 80 px of the conversation have no room for the bar and that row.
    const rest = 844 - (await conv.boundingBox())!.height;
    await page.setViewportSize({ width: 390, height: Math.round(rest) + 80 });
    await expect(async () => {
      await line.scrollIntoViewIfNeeded();
      // A new selection each time: right after the tap on Quote the bar still takes one for that tap's own.
      await line.evaluate(() => document.getSelection()!.removeAllRanges());
      await selectWord();
      await expect(bar(page)).toBeVisible({ timeout: 1000 });
      const [low, high] = [(await bar(page).boundingBox())!, (await conv.boundingBox())!];
      expect(high.height).toBeLessThan(104);
      expect(low.y).toBeGreaterThanOrEqual(high.y);
    }).toPass({ timeout: 20_000 });
    // Clear of the row at the foot, which is 44 px high for a finger.
    expect(clearance).toBeGreaterThanOrEqual(44);
    expect(clearance).toBeLessThan(70);
  } finally {
    await context.close();
  }
});
