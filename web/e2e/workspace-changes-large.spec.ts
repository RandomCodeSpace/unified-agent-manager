// A diff of thousands of lines in Changes: only the rows near the view are drawn, and everything one does with a diff
// still reaches the rest (docs/guide/git-and-gitlab.md, "Changes").
/* global document, requestAnimationFrame, window -- page.evaluate callbacks run in the browser */
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { conversation, expect, test, threadState, type Model, type Project } from './harness';
import { changedFile, changesPanel, git, startYoloThread } from './workspace-helpers';

const LINES = 5000;
const before = (i: number) => `  const value${i} = compute(${i}, options.limit ?? ${i * 7}, 'item ${i}');`;
/** Three lines of every twenty change, so the diff is 250 hunks of 13 rows with their bars. */
const changed = (i: number) => i % 20 >= 10 && i % 20 < 13;
const after = (i: number) => (changed(i) ? before(i).replace('compute(', 'computeAll(') : before(i));
const text = (line: (i: number) => string) => Array.from({ length: LINES }, (_, i) => `${line(i)}\n`).join('');

/** Starts a Thread whose one changed file has a diff of 3,000 lines, and opens it in Changes. */
async function openLargeDiff(page: Page, project: Project, model: Model, dir: string) {
  const file = path.join(dir, 'large.ts');
  fs.writeFileSync(file, text(before));
  git(dir, 'add', 'large.ts');
  git(dir, 'commit', '-q', '-m', 'large');
  model.toolRound(
    'change the large file',
    [{ id: 'call_large', name: 'edit', arguments: { path: file, old_str: before(10), new_str: after(10) } }],
    'Large file changed.',
  );
  await startYoloThread(page, project, 'change the large file');
  await expect(conversation(page).getByText('Large file changed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The rest of the change does not go through the model: a file's diff is all that differs from HEAD.
  fs.writeFileSync(file, text(after));
  await page.getByRole('button', { name: /^Changes .*1 file ?\. Show them$/ }).click();
  const panel = await changesPanel(page);
  await panel.getByRole('button', { name: 'Refresh' }).click();
  const region = await changedFile(panel, 'large.ts');
  await expect(region).toContainText('value4990 = computeAll(');
  return { file, panel, region };
}

/** Every DOM node of the diff: elements and texts. */
const nodes = (region: Locator) =>
  region.getByRole('table').evaluate((el) => {
    const walk = document.createTreeWalker(el);
    let n = 0;
    while (walk.nextNode()) n++;
    return n;
  });

/** The box that scrolls the diff: the table of its lines. */
const scroller = (region: Locator) => region.getByRole('table');

/** Scrolls the diff to its start or its end, which moves on while the rows near it are laid out. */
const scrollTo = (region: Locator, end: 'start' | 'end') =>
  scroller(region).evaluate(async (el, to) => {
    const there = () => (to === 'end' ? el.scrollTop + el.clientHeight >= el.scrollHeight - 1 : el.scrollTop === 0);
    do {
      el.scrollTop = to === 'end' ? el.scrollHeight : 0;
      await new Promise((shown) => requestAnimationFrame(() => requestAnimationFrame(shown)));
    } while (!there());
  }, end);

/** The comment button of the line that holds value `n`. */
const line = (region: Locator, n: number) =>
  region.getByRole('button', { name: `Comment on line ${n + 1}`, exact: true });

test('a diff of 3,000 lines holds few nodes, however far it was scrolled', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { region } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 10)).toBeVisible();
  expect(await nodes(region)).toBeLessThan(6000);
  // The whole way down a screen at a time, then back up: rows are there at each end, and the far ones are let go.
  await scroller(region).evaluate(async (el) => {
    for (let at = -1; el.scrollTop > at;) {
      at = el.scrollTop;
      el.scrollTop += el.clientHeight;
      await new Promise((shown) => requestAnimationFrame(() => requestAnimationFrame(shown)));
    }
  });
  await expect(line(region, 4992)).toBeInViewport();
  expect(await nodes(region)).toBeLessThan(6000);
  await expect(region.getByRole('row', { name: /value4992 = computeAll\(/ })).toBeVisible();
  await expect(region.locator('.nd-diff-word').last()).toHaveText('computeAll');
  await expect(line(region, 10)).toHaveCount(0);
  await scrollTo(region, 'start');
  await expect(line(region, 10)).toBeInViewport();
  await expect(line(region, 4992)).toHaveCount(0);
  expect(await nodes(region)).toBeLessThan(6000);
});

test('one jump to the end of a long diff whose lines wrap stays at its last lines, which can be used', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { region } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 10)).toBeVisible();
  // As the End key and the scrollbar do: once, to where the end is taken to be.
  await scroller(region).evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(line(region, 4992)).toBeInViewport();
  const below = () => scroller(region).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  expect(await below()).toBeLessThan(2);
  await line(region, 4990).click();
  await expect(region.getByRole('textbox', { name: 'Comment on line 4991' })).toBeInViewport();
});

// A slice out of view has one searchable fallback row inside data-nd-far.
const drawnRows = (region: Locator) => region.locator('[role="rowgroup"]:not([data-nd-far])');

test('find keeps a match on lines of a long diff that are not drawn', async ({ page, project, model, workdir }) => {
  const { region } = await openLargeDiff(page, project, model, workdir);
  const row = (name: RegExp) => drawnRows(region).getByRole('row', { name });
  await expect(row(/value7 = compute\(/)).toBeVisible();
  await expect(row(/value4730 = compute/)).toHaveCount(0);

  // The browser's own search finds a line far down; the test scrolls to it, as the search bar does.
  const find = (text: string) =>
    scroller(region).evaluate(async (el, t) => {
      if (!(window as unknown as { find: (t: string) => boolean }).find(t)) throw new Error(`${t} was not found`);
      // Lines that wrap move the match on as those above it are laid out, until it rests in the middle.
      for (let from = NaN; from !== el.scrollTop;) {
        from = el.scrollTop;
        const match = document.getSelection()!.getRangeAt(0).getBoundingClientRect();
        el.scrollTop += Math.round(match.top - el.getBoundingClientRect().top - el.clientHeight / 2);
        await new Promise((shown) => requestAnimationFrame(() => requestAnimationFrame(shown)));
      }
    }, text);
  const match = () =>
    page.evaluate(() => {
      const s = document.getSelection()!;
      return { text: s.toString(), top: s.getRangeAt(0).getBoundingClientRect().top };
    });
  await find('value2230');
  await expect(row(/value2230 = compute\(/)).toBeInViewport();
  expect((await match()).text).toBe('value2230');

  // The search bar has the focus while it jumps: the text it marks stays until the page has the focus again.
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  await find('value4730');
  await expect(region.locator('pre', { hasText: 'value4730 = compute(' })).toBeInViewport();
  await expect(row(/value4730 = compute\(/)).toHaveCount(0);
  const { top } = await match();
  await page.evaluate(() => {
    delete (document as Partial<Document>).hasFocus;
    window.dispatchEvent(new Event('focus'));
  });
  await expect(row(/value4730 = compute\(/)).toBeInViewport();
  expect((await match()).text).toBe('value4730');
  // The rows take the place of the texts one screen at a time; the line ends where it was.
  await expect.poll(async () => Math.abs((await match()).top - top)).toBeLessThan(4);
});

test('selection and copy reach the lines of a long diff that are not drawn', async ({
  page,
  context,
  project,
  model,
  workdir,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { region } = await openLargeDiff(page, project, model, workdir);
  const row = (name: RegExp) => drawnRows(region).getByRole('row', { name });
  // From one line to another 3,000 rows on: a drag over the first lines, then Shift and a press in the last.
  await scrollTo(region, 'start');
  const first = row(/value7 = compute\(/).locator('[data-nd-text]');
  // hover waits until the line stands still.
  await first.hover({ position: { x: 60, y: 10 } });
  const from = (await first.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 50, { steps: 4 });
  await page.mouse.up();
  await scrollTo(region, 'end');
  await row(/value4995 = compute\(/)
    .locator('[data-nd-text]')
    .click({ modifiers: ['Shift'], position: { x: 60, y: 10 } });
  await page.keyboard.press('ControlOrMeta+c');
  const between: string[] = [];
  for (let i = 8; i < 4995; i++) {
    const at = i % 20;
    if ((at >= 7 && at < 10) || (at >= 13 && at < 16)) between.push(before(i));
    if (at === 10) between.push(...[i, i + 1, i + 2].map(before), ...[i, i + 1, i + 2].map(after));
  }
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  // Both clicks are just after "  const". Only the part inside the selection is copied.
  const lines = copied.split('\n');
  expect(lines).toHaveLength(3000);
  expect(lines[0]).toBe(before(7).slice('  const'.length));
  expect(lines.at(-1)).toBe('  const');
  expect(copied).not.toMatch(/^(?:[+-]|@@)/m);
  expect(lines.slice(1, -1)).toEqual(between);
});

test('a page without focus draws the rows that a wheel brings into view, and heights do not outlast a new width', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { panel, region } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 10)).toBeVisible();
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  // Turns of the wheel larger than the view, so the lines come into it at once.
  const at = (await scroller(region).boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  const middle = () =>
    page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('[role="row"], pre')?.getAttribute('role'),
      [at.x + at.width / 2, at.y + at.height / 2],
    );
  // Only compare slices we saw drawn. Far slices that have never been drawn have an estimated height.
  const drawn = new Set<number>();
  const slices = region.getByRole('rowgroup');
  for (let i = 0; i < 3; i++) {
    for (const index of await slices.evaluateAll((all) =>
      all.flatMap((s, index) => (s.querySelector('[data-nd-kind]') ? [index] : [])),
    ))
      drawn.add(index);
    const top = await scroller(region).evaluate((el) => el.scrollTop);
    await page.mouse.wheel(0, 9000);
    await expect.poll(() => scroller(region).evaluate((el) => el.scrollTop)).toBeGreaterThan(top + 1000);
    await expect.poll(middle).toBe('row');
  }

  /** The heights that slices out of view keep: those of the rows they had. */
  const kept = () =>
    slices.evaluateAll(
      (all, seen) => seen.map((i) => parseFloat((all[i] as HTMLElement).style.minBlockSize)).filter(Boolean),
      [...drawn],
    );
  await expect.poll(async () => (await kept()).length).toBeGreaterThan(0);
  const narrow = Math.min(...(await kept()));
  await panel.getByRole('button', { name: 'Expand changes' }).click();
  // The lines wrap no more, so the rows are half as high. The wheel can still be turning: a slice that leaves the view
  // at the new width keeps its height of that width.
  await expect.poll(async () => Math.max(0, ...(await kept()))).toBeLessThan(narrow);
  await expect.poll(middle).toBe('row');
});

test('a comment and a revert far down a long diff work, and a comment being written waits through a scroll', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { file, panel, region } = await openLargeDiff(page, project, model, workdir);
  await scrollTo(region, 'end');
  await line(region, 4990).click();
  const box = region.getByRole('textbox', { name: 'Comment on line 4991' });
  await box.fill('Half a thought');
  await panel.getByRole('button', { name: 'Refresh' }).focus();
  await scrollTo(region, 'start');
  await expect(line(region, 10)).toBeInViewport();
  await scrollTo(region, 'end');
  await expect(box).toBeInViewport();
  await expect(box).toHaveValue('Half a thought');
  await region.getByRole('button', { name: 'Add comment' }).click();
  await expect(drawnRows(region).getByRole('row', { name: /Half a thought/ })).toBeVisible();
  // Posted, it is found from afar like the lines around it. (A caret in its slice would keep the rows drawn.)
  await panel.getByRole('button', { name: 'Refresh' }).focus();
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await scrollTo(region, 'start');
  await expect(line(region, 10)).toBeInViewport();
  await expect(drawnRows(region).getByRole('row', { name: /Half a thought/ })).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const view = window as unknown as { find: (t: string) => boolean };
      return (
        view.find('Half a thought') && !!document.getSelection()!.anchorNode!.parentElement!.closest('[role="table"]')
      );
    }),
  ).toBe(true);
  await panel.getByRole('button', { name: 'Refresh' }).focus();
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await scrollTo(region, 'end');
  await expect(drawnRows(region).getByRole('row', { name: /Half a thought/ })).toBeInViewport();

  // git removes the file and writes it again, so it is read once the revert is answered.
  const reverted = page.waitForResponse('**/changes/revert');
  await region.getByRole('button', { name: 'Revert', exact: true }).last().click();
  expect((await reverted).ok()).toBe(true);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  expect([lines[4990], lines[4970]]).toEqual([before(4990), after(4970)]);
  await expect(region.getByRole('row', { name: /value4990 = computeAll\(/ })).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });

  test('the lines of a long diff wrap', async ({ page, project, model, workdir }) => {
    await openLargeDiff(page, project, model, workdir);
    await page.setViewportSize({ width: 390, height: 844 });
    const region = page.getByRole('region', { name: 'large.ts', exact: true });
    const row = region.getByRole('row', { name: /value10 = computeAll\(/ });
    await expect(row).toBeVisible();
    // Two lines of 21 px or more: the line wraps, and nothing scrolls sideways.
    await expect.poll(async () => (await row.boundingBox())?.height ?? 0).toBeGreaterThan(38);
    expect(await scroller(region).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // Lines that wrap make the diff higher than it was taken for, so its end moves on as they are laid out.
    await expect(async () => {
      await scrollTo(region, 'end');
      await expect(line(region, 4992)).toBeInViewport({ timeout: 500 });
    }).toPass();
    expect(await nodes(region)).toBeLessThan(6000);
  });
});
