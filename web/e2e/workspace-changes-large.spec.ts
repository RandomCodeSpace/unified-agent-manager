// A diff of thousands of lines in Changes: only the rows near the view are drawn, and everything one does with a diff
// still reaches the rest (docs/guide/git-and-gitlab.md, "Changes").
/* global document, requestAnimationFrame, window -- page.evaluate callbacks run in the browser */
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { conversation, expect, test, threadState, type Model, type Project } from './harness';
import {
  changedFile,
  changedLines,
  changesPanel,
  diffLine,
  git,
  readAgain,
  startYoloThread,
} from './workspace-helpers';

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
  await page.getByRole('button', { name: /^Changes 1 file\b.*Show them$/ }).click();
  const panel = await changesPanel(page);
  await readAgain(page, panel);
  const region = await changedFile(panel, 'large.ts');
  await expect(diffLine(region, 'added', 'value12 = computeAll(')).toBeVisible();
  return { file, panel, region, lines: changedLines(panel) };
}

/** Every DOM node of the lines: elements and texts. */
const nodes = (lines: Locator) =>
  lines.evaluate((el) => {
    const walk = document.createTreeWalker(el);
    let n = 0;
    while (walk.nextNode()) n++;
    return n;
  });

/** Scrolls the lines to their start or their end, which moves on while the ones near it are laid out. */
const scrollTo = (lines: Locator, end: 'start' | 'end') =>
  lines.evaluate(async (el, to) => {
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
  const { region, lines } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 10)).toBeVisible();
  expect(await nodes(lines)).toBeLessThan(2500);
  // The whole way down a screen at a time, then back up: lines are there at each end, and the far ones are let go.
  await lines.evaluate(async (el) => {
    for (let at = -1; el.scrollTop > at;) {
      at = el.scrollTop;
      el.scrollTop += el.clientHeight;
      await new Promise((shown) => requestAnimationFrame(() => requestAnimationFrame(shown)));
    }
  });
  await expect(line(region, 4992)).toBeInViewport();
  expect(await nodes(lines)).toBeLessThan(2500);
  await expect(diffLine(region, 'added', 'value4992 = computeAll(')).toBeVisible();
  await expect(region.locator('.nd-listing-word').last()).toHaveText('computeAll');
  await expect(line(region, 10)).toHaveCount(0);
  await scrollTo(lines, 'start');
  await expect(line(region, 10)).toBeInViewport();
  await expect(line(region, 4992)).toHaveCount(0);
  expect(await nodes(lines)).toBeLessThan(2500);
});

test('one jump to the end of a long diff whose lines wrap stays at its last lines, which can be used', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { region, lines } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 10)).toBeVisible();
  // As the End key and the scrollbar do: once, to where the end is taken to be.
  await lines.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(line(region, 4992)).toBeInViewport();
  const below = () => lines.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(below).toBeLessThan(2);
  await line(region, 4990).click();
  await expect(region.getByRole('textbox', { name: 'Comment on line 4991' })).toBeInViewport();
});

test('find reaches the lines of a long diff that are not drawn', async ({ page, project, model, workdir }) => {
  const { panel, region, lines } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 4730)).toHaveCount(0);
  // The keys of the browser, while the lines have the focus.
  await lines.focus();
  await page.keyboard.press('ControlOrMeta+f');
  const field = panel.getByRole('textbox', { name: /^Find/ });
  await expect(field).toBeFocused();
  await field.fill('value4730');
  await expect(line(region, 4730).first()).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(line(region, 4730).first()).toBeInViewport();
  // And from the menu.
  await panel.getByRole('button', { name: 'More for Changes' }).click();
  await page.getByRole('menuitem', { name: 'Find in the lines' }).click();
  await expect(field).toBeFocused();
});

test('selection and copy reach the lines of a long diff that are not drawn', async ({
  page,
  context,
  project,
  model,
  workdir,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { region, lines } = await openLargeDiff(page, project, model, workdir);
  const text = (n: number) => diffLine(region, 'context', `value${n} = compute(`).locator('.nd-listing-text');
  // From one line to another 3,000 rows on: a drag over the first lines, then Shift and a press in the last.
  await scrollTo(lines, 'start');
  const first = text(7);
  // hover waits until the line stands still.
  await first.hover({ position: { x: 60, y: 10 } });
  const from = (await first.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 50, { steps: 4 });
  await page.mouse.up();
  await scrollTo(lines, 'end');
  await text(4995).click({ modifiers: ['Shift'], position: { x: 60, y: 10 } });
  await page.keyboard.press('ControlOrMeta+c');
  const between: string[] = [];
  for (let i = 8; i < 4995; i++) {
    const at = i % 20;
    if ((at >= 7 && at < 10) || (at >= 13 && at < 16)) between.push(before(i));
    if (at === 10) between.push(...[i, i + 1, i + 2].map(before), ...[i, i + 1, i + 2].map(after));
  }
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  // Both clicks are just after "  const". Only the part inside the selection is copied.
  const copy = copied.split('\n');
  expect(copy).toHaveLength(3000);
  expect(copy[0]).toBe(before(7).slice('  const'.length));
  expect(copy.at(-1)).toBe('  const');
  expect(copied).not.toMatch(/^(?:[+-]|@@)/m);
  expect(copy.slice(1, -1)).toEqual(between);
});

test('a page without focus draws the lines that a wheel brings into view, also in a new width', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { panel, region, lines } = await openLargeDiff(page, project, model, workdir);
  await expect(line(region, 10)).toBeVisible();
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  const wheel = async () => {
    // Turns of the wheel larger than the view, so the lines come into it at once.
    const at = (await lines.boundingBox())!;
    const middle = [at.x + at.width / 2, at.y + at.height / 2] as const;
    await page.mouse.move(...middle);
    for (let i = 0; i < 3; i++) {
      const top = await lines.evaluate((el) => el.scrollTop);
      await page.mouse.wheel(0, 9000);
      await expect.poll(() => lines.evaluate((el) => el.scrollTop)).toBeGreaterThan(top + 1000);
      await expect
        .poll(() => page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role=listitem]'), middle))
        .toBe(true);
    }
  };
  await wheel();
  // Beside the list the lines wrap no more, so they are half as high; what is in view stays there.
  const seen = await lines.evaluate((el) => {
    const { left, top } = el.getBoundingClientRect();
    const row = document
      .elementsFromPoint(left + 200, top + 80)
      .map((e) => e.closest('.nd-listing-line'))
      .find(Boolean);
    return row?.querySelector('.nd-listing-text')?.textContent;
  });
  await panel.getByRole('button', { name: 'Full width' }).click();
  await expect(region.locator('.nd-listing-text').filter({ hasText: seen! }).first()).toBeInViewport();
  await wheel();
});

test('a comment and a revert far down a long diff work, and a comment being written waits through a scroll', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const { file, panel, region, lines } = await openLargeDiff(page, project, model, workdir);
  const away = panel.getByRole('button', { name: 'Next change' });
  await scrollTo(lines, 'end');
  await line(region, 4990).click();
  const box = region.getByRole('textbox', { name: 'Comment on line 4991' });
  await box.fill('Half a thought');
  await away.focus();
  await scrollTo(lines, 'start');
  await expect(line(region, 10)).toBeInViewport();
  await scrollTo(lines, 'end');
  await expect(box).toBeInViewport();
  await expect(box).toHaveValue('Half a thought');
  await region.getByRole('button', { name: 'Add to the comments' }).click();
  const remark = region.getByText('Half a thought');
  await expect(remark).toBeVisible();
  await scrollTo(lines, 'start');
  await expect(line(region, 10)).toBeInViewport();
  await scrollTo(lines, 'end');
  await expect(remark).toBeInViewport();

  // git removes the file and writes it again, so it is read once the revert is answered.
  const reverted = page.waitForResponse('**/changes/revert');
  await region.getByRole('button', { name: 'Revert', exact: true }).last().click();
  expect((await reverted).ok()).toBe(true);
  const text = () => fs.readFileSync(file, 'utf8').split('\n');
  expect([text()[4990], text()[4970]]).toEqual([before(4990), after(4970)]);
  await expect(diffLine(region, 'added', 'value4990 = computeAll(')).toHaveCount(0);
  // Undo stands where the part was, and puts back the same text.
  await expect(region.getByText(/^You reverted this part/)).toBeInViewport();
  await region.getByRole('button', { name: 'Undo' }).click();
  await expect(diffLine(region, 'added', 'value4990 = computeAll(')).toBeVisible();
  expect(text()[4990]).toBe(after(4990));
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });

  test('the lines of a long diff wrap', async ({ page, project, model, workdir }) => {
    await openLargeDiff(page, project, model, workdir);
    await page.setViewportSize({ width: 390, height: 844 });
    const region = page.getByRole('group', { name: 'large.ts', exact: true });
    const lines = changedLines(page.getByRole('dialog', { name: 'Changes' }));
    const row = diffLine(region, 'added', 'value10 = computeAll(');
    await expect(row).toBeVisible();
    // Two lines of 21 px or more: the line wraps, and nothing scrolls sideways.
    await expect.poll(async () => (await row.boundingBox())?.height ?? 0).toBeGreaterThan(38);
    expect(await lines.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // Lines that wrap make the diff higher than it was taken for, so its end moves on as they are laid out.
    await expect(async () => {
      await scrollTo(lines, 'end');
      await expect(line(region, 4992)).toBeInViewport({ timeout: 500 });
    }).toPass();
    expect(await nodes(lines)).toBeLessThan(2500);
  });
});
