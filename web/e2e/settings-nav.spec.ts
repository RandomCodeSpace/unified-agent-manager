// Settings as a place: the list of its pages and its search, a phone's list, "More", this browser's look, theme and motion.
import { type Locator, type Page } from '@playwright/test';
import { switchTarget, expect, test, explained, wrongScrolls } from './harness';
import {
  closeSettings,
  keepSettings,
  openSettings,
  readSettings,
  settingsPage,
  settingsPages,
} from './settings-helpers';

const find = (page: Page) => settingsPages(page).getByLabel('Find a setting', { exact: true });
const results = (page: Page) => settingsPages(page).getByRole('listbox', { name: 'Matching settings' });
const PAGES = [
  'Features',
  'New threads',
  'Conversation',
  'Projects and worktrees',
  'Archived threads',
  'Git and pipelines',
  'Models',
  'Background AI',
  'Accounts',
  'Health',
  'Access',
  'Alerts',
  'Session stats',
  'Appearance',
];

test('the list has all pages in one order, the address names the open one; Find a setting goes to the setting, and a page keeps its form', async ({
  page,
}) => {
  await page.goto('/#settings');
  const links = settingsPages(page).getByRole('list', { name: 'All pages' }).getByRole('link');
  await expect(links).toHaveCount(PAGES.length);
  for (const [at, name] of PAGES.entries()) await expect(links.nth(at)).toHaveAccessibleName(new RegExp(`^${name}`));
  // The page of a feature that is off is not there.
  for (const name of ['Browser and computer', 'Backups']) await expect(links.filter({ hasText: name })).toHaveCount(0);
  await expect(settingsPage(page, 'Accounts')).toHaveAccessibleName('Accounts Signed out');
  // A wide screen opens on a page: Features, before another one was open.
  await expect(page).toHaveURL(/#settings\/features$/);
  await expect(settingsPage(page, 'Features')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('region', { name: 'Features' })).toBeVisible();

  // Every word must match: the setting, then the page.
  await find(page).fill('byom key');
  await expect(results(page).getByRole('option')).toHaveText([/^Add provider/, /^Models/]);
  await find(page).fill('suggest replies');
  await expect(results(page).getByRole('option').first()).toHaveAccessibleName('Conversation Suggest replies Now: On');
  await find(page).press('Enter');
  await expect(find(page)).toHaveValue('');
  await expect(page).toHaveURL(/#settings\/conversation$/);
  await expect(page.getByRole('switch', { name: 'Suggest replies' })).toBeFocused();
  await expect(links).toHaveCount(PAGES.length);

  // What is typed in a form stays while another page is open, and while Settings is closed.
  await openSettings(page, 'Models');
  await page.getByRole('button', { name: 'Add provider' }).click();
  const name = page.getByRole('form', { name: 'Add a provider' }).getByRole('textbox', { name: 'Provider name' });
  await name.fill('kept-while-away');
  await openSettings(page, 'Conversation');
  await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
  await expect(name).toHaveCount(0);
  await closeSettings(page);
  await openSettings(page, 'Models');
  await expect(name).toHaveValue('kept-while-away');

  // No match says so; Escape clears the search first and leaves Settings open.
  await find(page).fill('zzzz nothing');
  await expect(settingsPages(page).getByRole('status')).toHaveText('No setting matches “zzzz nothing”.');
  await find(page).press('Escape');
  await expect(find(page)).toHaveValue('');
  await expect(name).toHaveValue('kept-while-away');
});

test('Settings takes nearly the whole screen, and only a part of a page scrolls, never to the side', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto('/#settings');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settingsPage(page, 'Features')).toBeVisible();
  const box = (await settings.boundingBox())!;
  expect(box.width).toBeGreaterThan(1200);
  expect(box.height).toBeGreaterThan(600);
  for (const name of PAGES) {
    await openSettings(page, name);
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
    expect(await wrongScrolls(settings), name).toEqual([]);
  }

  // The switches of a long report stay in view while it scrolls.
  await openSettings(page, 'Session stats');
  const stats = page.getByRole('region', { name: 'Session stats', exact: true });
  const view = stats.getByRole('radiogroup', { name: 'View' });
  await view.getByRole('radio', { name: 'Every counter' }).click();
  await stats.getByRole('region', { name: 'config', exact: true }).scrollIntoViewIfNeeded();
  await expect(view).toBeInViewport();
  expect(await wrongScrolls(settings)).toEqual([]);
});

test('the addresses that the pages had before go to the page that has their settings now', async ({ page }) => {
  for (const [before, now] of [
    ['composer', 'conversation'],
    ['providers', 'models'],
    ['copilot', 'accounts'],
    ['pipelines', 'git'],
    ['uam', 'health'],
  ]) {
    await page.goto(`/#settings/${before}`);
    await expect(page, before).toHaveURL(new RegExp(`#settings/${now}$`));
    await expect(settingsPages(page).locator('[aria-current="page"]')).toHaveAttribute('href', `#settings/${now}`);
  }
  // The address without a page opens the last one.
  await page.goto('/#settings/alerts');
  await expect(page.getByRole('region', { name: 'Alerts' })).toBeVisible();
  await closeSettings(page);
  await page.goto('/#settings');
  await expect(page).toHaveURL(/#settings\/alerts$/);
});

test('the list is one tab stop on the open page: arrow keys, Home and End move between the pages, and Tab leaves for the page', async ({
  page,
}) => {
  await page.goto('/#settings/features');
  await expect(settingsPage(page, 'Features')).toHaveAttribute('aria-current', 'page');
  await find(page).focus();
  await page.keyboard.press('Tab');
  await expect(settingsPage(page, 'Features')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(settingsPage(page, 'New threads')).toBeFocused();
  await page.keyboard.press('End');
  await expect(settingsPage(page, 'Appearance')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(settingsPage(page, 'Features')).toBeFocused();
  // Moving opens nothing; one Tab leaves the list.
  await expect(settingsPage(page, 'Features')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Tab');
  await expect(settingsPages(page).locator(':focus')).toHaveCount(0);
});

test.describe('at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('Settings is a list of pages with their current values; a page opens with focus on its back button, and back returns focus to its row', async ({
    page,
    uam,
  }) => {
    const restore = await keepSettings(uam, ['suggest_replies']);
    try {
      await page.goto('/#settings');
      await expect(settingsPage(page, 'Features')).toContainText(/\d of \d on, high risk: /);
      const conversation = settingsPage(page, 'Conversation');
      await expect(conversation).toContainText('Enter while running: Send now');
      // A page with no state worth a line has its name alone.
      await expect(settingsPage(page, 'Archived threads')).toHaveText('Archived threads');
      await expect(settingsPage(page, 'Health')).toContainText(/UAM \S+ is running/);
      await expect(settingsPage(page, 'Appearance')).toContainText('Theme: Match system');
      await expect(settingsPage(page, 'Models')).toContainText(/\d+ of \d+ in the menus/);
      await expect(settingsPage(page, 'Accounts')).toContainText('Signed out');
      // The list is the whole view: no page beside it.
      await expect(page.getByRole('region', { name: 'New threads' })).toHaveCount(0);

      await conversation.click();
      const back = page.getByRole('button', { name: 'All settings' });
      await expect(back).toBeFocused();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Conversation');
      await expect(settingsPages(page)).toHaveCount(0);
      await switchTarget(page.getByRole('switch', { name: 'Suggest replies' })).click();
      await expect.poll(async () => (await readSettings(uam)).suggest_replies).toBe(false);

      await back.click();
      await expect(conversation).toBeFocused();
      await expect(page.getByRole('region', { name: 'Conversation' })).toHaveCount(0);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
      // Back of the browser goes from a page to the list too.
      await conversation.click();
      await expect(back).toBeFocused();
      await page.goBack();
      await expect(conversation).toBeFocused();
    } finally {
      await restore();
    }
  });

  test('a page starts right under its head, with its help behind a mark', async ({ page }) => {
    await page.goto('/#settings');
    const bar = page.locator('header', { has: page.getByRole('button', { name: 'All settings' }) });
    const gap = async (first: Locator) => {
      await expect(first).toBeVisible();
      return (await first.boundingBox())!.y - (await bar.boundingBox())!.y - (await bar.boundingBox())!.height;
    };
    await settingsPage(page, 'Appearance').click();
    expect(await gap(page.getByRole('heading', { level: 2, name: 'This browser' }))).toBeLessThanOrEqual(17);
    await page.getByRole('button', { name: 'All settings' }).click();
    await settingsPage(page, 'Features').click();
    expect(await explained(page, 'Features')).toContain('A feature that is off shows no settings.');
    expect(await gap(page.getByRole('switch').first())).toBeLessThanOrEqual(80);
  });
});

test.describe('the help of a setting', () => {
  // A tap needs a touch screen; the mouse and the keyboard work beside it.
  test.use({ hasTouch: true });

  test('a mark at its name has the help and the complete rule, for the mouse, a finger and the keyboard', async ({
    page,
  }) => {
    await openSettings(page, 'Conversation');
    const toggle = page.getByRole('switch', { name: 'Suggest replies' });
    const mark = page.getByRole('button', { name: 'About Suggest replies' });
    const tip = page.getByRole('tooltip');
    await expect(toggle).toBeChecked();
    await expect(toggle).toHaveAccessibleDescription(/^The Utility model writes the reply that you would likely send/);
    await mark.hover();
    await expect(tip).toContainText('The Utility model writes the reply that you would likely send next.');
    await expect(tip).toContainText('It writes none when no reply is clearly likely.');
    await page.mouse.move(2, 2);
    await expect(tip).toHaveCount(0);
    await mark.tap();
    await expect(tip).toBeVisible();
    await mark.tap();
    await expect(tip).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(mark).toBeFocused();
    await expect(tip).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
    // Escape closed only the text, and reading it changed nothing.
    await expect(toggle).toBeChecked();

    // The mock model has no effort levels: the reason is on the page.
    await openSettings(page, 'New threads');
    const effort = page.getByRole('combobox', { name: 'Effort' });
    await expect(effort).toBeDisabled();
    await expect(effort).toHaveAccessibleDescription(/\S/);
  });
});

test('Look is kept in this browser: Transit loads its styles when it is chosen, and shows from the first draw after a reload', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const styles: string[] = [];
  page.on('request', (r) => /transit.*\.css/.test(r.url()) && styles.push(r.url()));
  await openSettings(page, 'Appearance');
  const look = page.getByRole('radiogroup', { name: 'Look' });
  const root = page.locator('html');
  const canvas = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await expect(look.getByRole('radio', { name: 'Paper' })).toBeChecked();
  await expect(root).toHaveAttribute('data-nd-look', 'paper');
  const paper = await canvas();
  expect(styles).toEqual([]);

  await look.getByRole('radio', { name: 'Transit' }).click();
  await expect(root).toHaveAttribute('data-nd-look', 'transit');
  expect(styles).toHaveLength(1);
  const transit = await canvas();
  expect(transit).not.toBe(paper);
  // The bar of the browser takes the canvas of the look.
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#fff');

  await page.reload();
  await expect(look).toBeVisible();
  await expect(root).toHaveAttribute('data-nd-look', 'transit');
  expect(await canvas()).toBe(transit);
  await openSettings(page, 'Appearance');
  await look.getByRole('radio', { name: 'Paper' }).click();
  await expect(root).toHaveAttribute('data-nd-look', 'paper');
  expect(await canvas()).toBe(paper);
});

test('Theme and Motion are kept in this browser, applied at once and still after a reload; Match system follows the OS', async ({
  page,
  uam,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openSettings(page, 'Appearance');
  const section = page.getByRole('region', { name: 'Appearance' });
  const theme = section.getByRole('radiogroup', { name: 'Theme' });
  const motion = section.getByRole('radiogroup', { name: 'Motion' });
  const root = page.locator('html');
  const stored = (key: string) => page.evaluate((k) => localStorage.getItem(k), key);
  await expect(theme.getByRole('radio', { name: 'Match system' })).toBeChecked();
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await stored('uam.theme')).toBeNull();
  await expect(motion.getByRole('radio', { name: 'Match system' })).toBeChecked();
  await expect(root).not.toHaveAttribute('data-nd-motion');

  await theme.getByRole('radio', { name: 'Dark' }).click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await stored('uam.theme')).toBe('dark');
  await motion.getByRole('radio', { name: 'Off', exact: true }).click();
  await expect(root).toHaveAttribute('data-nd-motion', 'none');
  expect(await stored('uam.motion')).toBe('off');
  // This browser's alone: the service keeps neither.
  const saved = await readSettings(uam);
  expect(saved).not.toHaveProperty('theme');
  expect(saved).not.toHaveProperty('motion');

  // The scheme the page has before React runs: no flash of the OS scheme on a reload.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { early: string }).early = document.documentElement.dataset.theme ?? '';
    });
  });
  await page.reload();
  expect(await page.evaluate(() => (window as unknown as { early: string }).early)).toBe('dark');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await openSettings(page, 'Appearance');
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await expect(motion.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(root).toHaveAttribute('data-nd-motion', 'none');

  await theme.getByRole('radio', { name: 'Light' }).click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await stored('uam.theme')).toBe('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'light');

  await theme.getByRole('radio', { name: 'Match system' }).click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await stored('uam.theme')).toBe('system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-theme', 'light');

  await motion.getByRole('radio', { name: 'On', exact: true }).click();
  await expect(root).toHaveAttribute('data-nd-motion', 'full');
  expect(await stored('uam.motion')).toBe('on');
});
