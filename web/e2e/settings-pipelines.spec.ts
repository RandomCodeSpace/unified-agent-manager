// Settings → Git and pipelines: what UAM does by itself with a Thread's branch, on one page, and the ways to it.
import type { Locator, Page } from '@playwright/test';
import { switchTarget, expect, test } from './harness';
import { keepSettings, openSettings, readSettings, settingsPage, settingsPages } from './settings-helpers';

const SWITCHES = [
  ['Failed pipelines', 'ci_fix_loop'],
  ['Review comments', 'review_feedback'],
  ['Investigate failed GitLab pipelines', 'gitlab_auto_investigate'],
  ['Ship', 'ship'],
] as const;
const KEYS = [...SWITCHES.map(([, key]) => key), 'merge_when_green'];
const pipelines = (page: Page) => page.getByRole('region', { name: 'Git and pipelines' });
const toggleOf = (page: Page, name: string) => pipelines(page).getByRole('switch', { name, exact: true });

test('the page saves each switch, the accounts have none, and the list of the pages fits at 1440x900', async ({
  page,
  uam,
}) => {
  const restore = await keepSettings(uam, KEYS);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(page, 'Git and pipelines');
    for (const [name, key] of SWITCHES) {
      const toggle = toggleOf(page, name);
      await expect(toggle).not.toBeChecked();
      await switchTarget(toggle).click();
      await expect(toggle).toBeChecked();
      await expect.poll(async () => (await readSettings(uam))[key]).toBe(true);
    }
    // A merge without the owner is one of the high risks, and those are together.
    await expect(toggleOf(page, 'Merge when green')).toHaveCount(0);
    await openSettings(page, 'Features');
    const merge = page.getByRole('group', { name: 'High risk' }).getByRole('switch', { name: 'Merge when green' });
    await switchTarget(merge).click();
    await expect.poll(async () => (await readSettings(uam)).merge_when_green).toBe(true);
    const all = settingsPages(page).getByRole('list', { name: 'All pages' }).locator('xpath=..');
    expect(await all.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    await openSettings(page, 'Accounts');
    const accounts = page.getByRole('region', { name: 'Accounts', exact: true });
    await expect(accounts.getByRole('group', { name: 'GitLab' })).toBeVisible();
    await expect(accounts.getByRole('switch')).toHaveCount(0);
    await expect(pipelines(page)).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('Find a setting takes the old words of a moved setting to it', async ({ page }) => {
  await page.goto('/#settings');
  await expect(page.getByRole('region', { name: 'Features' })).toBeVisible();
  const find = settingsPages(page).getByLabel('Find a setting', { exact: true });
  for (const [words, setting] of [
    ['automatic investigation', page.getByRole('switch', { name: 'Investigate failed GitLab pipelines' })],
    ['github copilot merge when green', page.getByRole('switch', { name: 'Merge when green' })],
    ['models decision model', page.getByRole('combobox', { name: 'Decision model' })],
    // It stands in the head of its page.
    ['byom key', page.getByRole('button', { name: 'Add provider' })],
  ] as [string, Locator][]) {
    await find.fill(words);
    await find.press('Enter');
    await expect(setting, words).toBeFocused();
    await expect(find).toHaveValue('');
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the list counts the switches that are on, and each is a 44px target on a page that does not scroll sideways', async ({
    page,
    uam,
  }) => {
    const restore = await keepSettings(uam, KEYS);
    try {
      await page.goto('/#settings');
      const row = settingsPage(page, 'Git and pipelines');
      await expect(row).toContainText('0 of 4 on');
      await row.tap();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Git and pipelines');
      for (const [name] of SWITCHES) {
        const toggle = toggleOf(page, name);
        // The press that lands, not the drawn switch: its hit area reaches past it.
        const height = await toggle.evaluate((el) => {
          const r = el.getBoundingClientRect();
          // A press on the switch's label turns it too.
          const target = el.closest('label') ?? el;
          const on = (y: number) => target.contains(document.elementFromPoint(r.left + r.width / 2, y));
          const middle = r.top + r.height / 2;
          let [top, bottom] = [middle, middle];
          while (on(top - 1)) top--;
          while (on(bottom + 1)) bottom++;
          return bottom - top + 1;
        });
        expect(height, name).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      const comments = toggleOf(page, 'Review comments');
      await switchTarget(comments).tap();
      await expect(comments).toBeChecked();
      await page.getByRole('button', { name: 'All settings' }).tap();
      await expect(row).toBeFocused();
      await expect(row).toContainText('1 of 4 on');
    } finally {
      await restore();
    }
  });

  test('a page opens at its top after another was read to its end', async ({ page }) => {
    // Low enough that Features is longer than the window.
    await page.setViewportSize({ width: 390, height: 480 });
    await page.goto('/#settings');
    const top = (name: string) =>
      page.getByRole('region', { name }).evaluate((el) => {
        const scrolls = [...el.children].find((part) => getComputedStyle(part).overflowY === 'auto')!;
        return scrolls.scrollTop;
      });
    await settingsPage(page, 'Features').tap();
    await page.getByRole('switch', { name: 'My computer' }).scrollIntoViewIfNeeded();
    expect(await top('Features')).toBeGreaterThan(100);
    await page.getByRole('button', { name: 'All settings' }).tap();
    await settingsPage(page, 'Conversation').tap();
    await expect(page.getByRole('switch', { name: 'Suggest replies' })).toBeVisible();
    expect(await top('Conversation')).toBe(0);
  });
});
