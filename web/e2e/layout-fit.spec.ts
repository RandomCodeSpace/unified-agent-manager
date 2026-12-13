// Layouts that must fit small and short windows, and hit areas that grow without changing what is drawn.
import fs from 'node:fs';
import type { Locator } from '@playwright/test';
import { conversation, expect, openHome, startThread, test } from './harness';
import { openSettings } from './settings-helpers';
import { git, startWorktreeThread } from './workspace-helpers';

/** The pressable span of `target` through its centre, in px, on each axis: its box plus any hit area around it. */
const hitSpan = (target: Locator) =>
  target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const on = (x: number, y: number) => {
      const t = document.elementFromPoint(x, y);
      return !!t && el.contains(t);
    };
    const span = (at: (v: number) => boolean, c: number) => {
      let lo = c;
      let hi = c;
      while (c - lo < 60 && at(lo - 1)) lo--;
      while (hi - c < 60 && at(hi + 1)) hi++;
      return hi - lo + 1;
    };
    return {
      width: span((x) => on(x, cy), cx),
      height: span((y) => on(cx, y), cy),
      box: { width: r.width, height: r.height },
    };
  });

test('Settings pages have one frame, selects no wider than 320px, a rail fade while pages are below, and Motion on one line on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSettings(page, 'New threads');
  const pane = page.getByRole('region', { name: 'New threads' });
  const model = pane.getByRole('combobox').first();
  await expect(model).toBeVisible();
  // The dialog is the one raised surface: a section draws no card of its own.
  const frame = await pane.evaluate((el) => {
    const s = getComputedStyle(el);
    return { border: s.borderTopWidth, background: s.backgroundColor };
  });
  expect(frame).toEqual({ border: '0px', background: 'rgba(0, 0, 0, 0)' });
  for (const select of await pane.getByRole('combobox').all())
    expect((await select.boundingBox())!.width).toBeLessThanOrEqual(320);

  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const fade = nav.locator(':scope > [aria-hidden="true"]').last();
  /** While the rail scrolls, the fade sits on its visible foot; at its end it sits under the last page, over nothing. */
  const fadeFollows = async () => {
    const overflows = await nav.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    await nav.evaluate((el) => el.scrollTo({ top: 0 }));
    const foot = await nav.evaluate((el) => el.getBoundingClientRect().bottom);
    const box = (await fade.boundingBox())!;
    if (overflows) expect(Math.abs(box.y + box.height - foot)).toBeLessThan(1);
    await nav.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    const last = (await nav.getByRole('button').last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual((await fade.boundingBox())!.y + 0.5);
    return overflows;
  };
  await fadeFollows();

  // A phone shows the rail as the list of pages.
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: 'All settings' }).click();
  await expect(nav).toBeVisible();
  expect(await fadeFollows()).toBe(true);

  await openSettings(page, 'Appearance & alerts');
  const motion = page.getByRole('radiogroup', { name: 'Motion' });
  const system = motion.getByRole('radio', { name: 'Match system' });
  // The short word shows; the full one stays the radio's name.
  const short = system.locator('[aria-hidden="true"]');
  await expect(short).toBeVisible();
  await expect(short).toHaveText('System');
  const heights = await motion
    .getByRole('radio')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  await page.setViewportSize({ width: 1366, height: 768 });
  await expect(short).toBeHidden();
  await expect(system).toHaveText('Match system', { useInnerText: true });
});

test('the icon-only Model picker keeps its width and the toolbar wraps instead', async ({
  page,
  project,
  model,
  workdir,
}) => {
  // A running turn with a queued draft and a long branch fills the row, as with the Changes panel open at 1366x768.
  git(workdir, 'checkout', '-q', '-b', 'feat/web-project-defaults-and-sidebar-revamp');
  const lines = Array.from({ length: 80 }, (_, i) => `long line ${i + 1}`).join('\n\n');
  model.reply('glyph check', lines, { latency: 250, chunkSize: 4 });
  await startThread(page, project, 'glyph check');
  await expect(conversation(page).getByText('long line 1', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('next');

  const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Message' }) });
  const picker = form.getByRole('button', { name: 'Model: Mock' });
  // Across these widths the row reaches the model fold with too little room for the glyph.
  for (let width = 600; width >= 560; width -= 4) {
    await page.setViewportSize({ width, height: 768 });
    // Polled: the toolbar refolds after a resize.
    await expect
      .poll(() => picker.evaluate((el) => `${el.clientWidth} of ${el.scrollWidth}`), { message: `at ${width}px` })
      .toMatch(/^(\d+) of \1$/);
  }
});

test('a phone keeps the Thread actions menu inside the screen when a label is longer than it', async ({
  page,
  project,
  model,
}) => {
  model.reply('menu width', 'Menu reply.');
  await startThread(page, project, 'menu width');
  await expect(conversation(page).getByText('Menu reply.')).toBeVisible();
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: 'Thread actions' }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  // A long branch's "Open <branch> on the web" item: this service never links the branch, so one label takes its text.
  await menu
    .getByRole('menuitem', { name: 'Rename' })
    .evaluate(
      (el) => (el.querySelector('span')!.textContent = 'Open feat/web-project-defaults-and-sidebar-revamp on the web'),
    );
  // A resize places the menu again around its new width.
  await page.setViewportSize({ width: 375, height: 668 });
  await expect
    .poll(() =>
      menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left >= 8, right: r.right <= 375 - 8, page: document.documentElement.scrollWidth };
      }),
    )
    .toEqual({ left: true, right: true, page: 375 });
});

test('a phone gives Home its title a row of its own, each line whole', async ({ page, uam, project, model }) => {
  const other = `${project.dir}-other`;
  fs.cpSync(uam.templateRepo, other, { recursive: true });
  await uam.api('POST', '/api/projects', { dir: other });
  model.reply('home title', 'Home reply.');
  await startThread(page, project, 'home title');
  await expect(conversation(page).getByText('Home reply.')).toBeVisible();
  await page.setViewportSize({ width: 375, height: 667 });
  await openHome(page);
  const home = page.getByRole('region', { name: 'Home' });
  const title = home.getByRole('heading', { level: 1 });
  const lines = (l: Locator) =>
    l.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  expect(await lines(title)).toBe(1);
  expect(await lines(title.locator('xpath=following-sibling::p'))).toBe(1);
  // Home has no Project filter of its own: it follows the sidebar's scope.
  await expect(home.getByRole('combobox', { name: 'Filter by project' })).toHaveCount(0);
  const newThread = home.getByRole('button', { name: 'New thread', exact: true });
  const titleBottom = await title.locator('xpath=..').evaluate((el) => el.getBoundingClientRect().bottom);
  expect((await newThread.boundingBox())!.y).toBeGreaterThanOrEqual(titleBottom);
});

test('the Usage footer controls are 24px tall to a pointer at 1024x600', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await openHome(page);
  await page.getByRole('complementary').getByRole('button', { name: 'Usage', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Usage' });
  await expect(dialog).toBeVisible();
  const estimates = dialog.getByRole('button', { name: 'Estimates' });
  expect((await hitSpan(estimates)).height).toBeGreaterThanOrEqual(24);
  const add = dialog.getByRole('link', { name: 'Add prices' });
  if (await add.count()) expect((await hitSpan(add)).height).toBeGreaterThanOrEqual(24);
});

test('a worktree row in Settings names its Thread on a link 24px tall to a pointer', async ({
  page,
  project,
  model,
}) => {
  model.reply('tree link', 'Tree reply.');
  await startWorktreeThread(page, project, 'tree link');
  await expect(conversation(page).getByText('Tree reply.')).toBeVisible();
  await page.setViewportSize({ width: 375, height: 667 });
  await openSettings(page, 'Projects & worktrees');
  const link = page.getByRole('list', { name: 'Worktrees' }).getByRole('listitem').first().getByRole('button').first();
  await link.scrollIntoViewIfNeeded();
  const hit = await hitSpan(link);
  expect(hit.box.height).toBeLessThan(24);
  expect(hit.height).toBeGreaterThanOrEqual(24);
});
