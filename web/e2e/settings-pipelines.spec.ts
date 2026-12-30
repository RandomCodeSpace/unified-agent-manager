// Settings → Pipelines & reviews: what UAM does by itself with a Thread's branch, on one page, and the ways to it.
import type { Locator, Page } from '@playwright/test';
import { switchTarget, expect, test } from './harness';
import { keepSettings, openSettings, readSettings } from './settings-helpers';

const SWITCHES = [
  ['Send failed pipelines back to the thread', 'ci_fix_loop'],
  ['Send review comments back to the thread', 'review_feedback'],
  ['Merge when green', 'merge_when_green'],
  ['Ship', 'ship'],
  ['Investigate failed GitLab pipelines', 'gitlab_auto_investigate'],
] as const;
const KEYS = SWITCHES.map(([, key]) => key);
const rail = (page: Page) => page.getByRole('navigation', { name: 'Settings sections' });
const pipelines = (page: Page) => page.getByRole('region', { name: 'Pipelines & reviews' });

test('the page saves each switch, the account pages have none, and the rail fits at 1440x900', async ({
  page,
  uam,
}) => {
  const restore = await keepSettings(uam, KEYS);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(page, 'Pipelines & reviews');
    await expect(pipelines(page).getByRole('switch')).toHaveCount(SWITCHES.length);
    for (const [name, key] of SWITCHES) {
      const toggle = pipelines(page).getByRole('switch', { name });
      await expect(toggle).not.toBeChecked();
      await switchTarget(toggle).click();
      await expect(toggle).toBeChecked();
      await expect.poll(async () => (await readSettings(uam))[key]).toBe(true);
    }
    expect(await rail(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    for (const account of ['GitHub Copilot', 'GitLab']) {
      await openSettings(page, account);
      const card = page.getByRole('region', { name: account, exact: true });
      await expect(card).toBeVisible();
      await expect(card.getByRole('switch')).toHaveCount(0);
      await expect(pipelines(page)).toBeHidden();
    }
  } finally {
    await restore();
  }
});

test('the address of Settings opens it as before, and Find a setting takes the old words of a moved setting to it', async ({
  page,
}) => {
  await page.goto('/#settings');
  await expect(page.getByRole('region', { name: 'Features' })).toBeVisible();
  await expect(page).toHaveURL(/#settings$/);
  // A search field that becomes a combobox with its list of results.
  const find = rail(page).getByLabel('Find a setting', { exact: true });
  for (const [words, setting] of [
    ['automatic investigation', page.getByRole('switch', { name: 'Investigate failed GitLab pipelines' })],
    ['github copilot merge when green', page.getByRole('switch', { name: 'Merge when green' })],
    ['models decision model', page.getByRole('combobox', { name: 'Decision model' })],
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
      const row = rail(page).getByRole('button', { name: 'Pipelines & reviews', exact: true });
      await expect(row).toHaveAccessibleDescription('0 of 5 on');
      await row.tap();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pipelines & reviews · Settings');
      for (const [name] of SWITCHES) {
        const toggle = pipelines(page).getByRole('switch', { name });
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
      const merge = pipelines(page).getByRole('switch', { name: 'Merge when green' });
      await switchTarget(merge).tap();
      await expect(merge).toBeChecked();
      await page.getByRole('button', { name: 'All settings' }).tap();
      await expect(row).toBeFocused();
      await expect(row).toHaveAccessibleDescription('1 of 5 on');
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
        let part = el;
        while (!/auto|scroll/.test(getComputedStyle(part).overflowY)) part = part.parentElement!;
        return part.scrollTop;
      });
    await rail(page).getByRole('button', { name: 'Features', exact: true }).tap();
    await page.getByRole('switch', { name: 'Backups' }).scrollIntoViewIfNeeded();
    expect(await top('Features')).toBeGreaterThan(200);
    await page.getByRole('button', { name: 'All settings' }).tap();
    await rail(page).getByRole('button', { name: 'Conversation', exact: true }).tap();
    await expect(page.getByRole('switch', { name: 'Suggest replies' })).toBeVisible();
    expect(await top('Conversation')).toBe(0);
  });
});
