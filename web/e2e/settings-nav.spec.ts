// Settings as a place: the rail and its search, the phone's list, help tips, this browser's theme and motion, Log out.
import { type Locator, type Page } from '@playwright/test';
import { switchTarget, expect, test } from './harness';
import { keepSettings, openSettings, readSettings } from './settings-helpers';

const rail = (page: Page) => page.getByRole('navigation', { name: 'Settings sections' });
// A search field that becomes a combobox with its list of results.
const find = (page: Page) => rail(page).getByLabel('Find a setting', { exact: true });
const railPage = (page: Page, label: string) => rail(page).getByRole('button', { name: label, exact: true });

test('the rail lists the pages by group; Find a setting narrows them by words, Enter opens the first, and a page keeps its form once shown', async ({
  page,
}) => {
  await page.goto('/#settings');
  const pagesOf = (group: string) => rail(page).getByRole('list', { name: group, exact: true }).getByRole('button');
  await expect(pagesOf('Threads')).toHaveText([
    'New threads',
    'Conversation',
    'Output styles',
    'Projects & worktrees',
    'Archived',
    'Commits & pull requests',
    'Pipelines & reviews',
  ]);
  await expect(pagesOf('Models & AI')).toHaveText(['Models', 'Background AI', 'Custom providers']);
  // What shows: the words of a page's mark are for a screen reader alone.
  await expect(pagesOf('Accounts')).toHaveText(['GitHub Copilot', 'GitLab'], { useInnerText: true });
  await expect(railPage(page, 'Features')).toBeVisible();
  await expect(pagesOf('Server')).toHaveText(['UAM and access', 'Health', 'Alerts to a web address', 'Session stats']);
  await expect(pagesOf('This browser')).toHaveText(['Appearance & notifications']);
  // A wide screen opens on Features; a page not shown yet is not in the document.
  await expect(railPage(page, 'Features')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('region', { name: 'Features' })).toBeVisible();
  const providers = page.getByRole('region', { name: 'Custom providers', includeHidden: true });
  await expect(providers).toHaveCount(0);

  // Every word must match: "key" alone also finds Conversation (keyboard), "byom key" only Custom providers.
  await find(page).fill('key');
  await expect(rail(page).getByRole('button')).toHaveText(['Conversation', 'Custom providers']);
  await find(page).fill('byom key');
  await expect(rail(page).getByRole('button')).toHaveText(['Custom providers']);
  await expect(page.getByRole('button', { name: 'Models & AI Custom providers' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Features' })).toBeHidden();
  await find(page).press('Enter');
  await expect(find(page)).toHaveValue('');
  await expect(railPage(page, 'Custom providers')).toHaveAttribute('aria-current', 'page');
  await expect(rail(page).getByRole('button')).toHaveCount(18);
  await expect(page.getByRole('region', { name: 'Custom providers' })).toBeVisible();

  // The page stays mounted, hidden, once shown: its open form keeps what was typed.
  await page.getByRole('region', { name: 'Custom providers' }).getByRole('button', { name: 'Add provider' }).click();
  const name = page.getByRole('form', { name: 'Add a provider' }).getByRole('textbox', { name: 'Provider name' });
  await name.fill('kept-while-away');
  await railPage(page, 'Conversation').click();
  await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Custom providers' })).toBeHidden();
  await expect(providers).toHaveCount(1);
  await railPage(page, 'Custom providers').click();
  await expect(name).toHaveValue('kept-while-away');

  // No match says so; Escape clears the search first and leaves Settings open.
  await find(page).fill('zzzz nothing');
  await expect(rail(page).getByRole('status')).toHaveText('No setting matches “zzzz nothing”.');
  await expect(rail(page).getByRole('button')).toHaveCount(0);
  await find(page).press('Escape');
  await expect(find(page)).toHaveValue('');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(name).toHaveValue('kept-while-away');
});

test('the rail is one tab stop on the open page: arrow keys, Home and End move between the pages, and Tab leaves for the page', async ({
  page,
}) => {
  await page.goto('/#settings');
  await expect(railPage(page, 'Features')).toHaveAttribute('aria-current', 'page');
  await find(page).focus();
  await page.keyboard.press('Tab');
  await expect(railPage(page, 'Features')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(railPage(page, 'New threads')).toBeFocused();
  await page.keyboard.press('End');
  await expect(railPage(page, 'Appearance & notifications')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(railPage(page, 'Features')).toBeFocused();
  // Moving opens nothing; one Tab leaves the rail.
  await expect(railPage(page, 'Features')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Tab');
  await expect(rail(page).locator(':focus')).toHaveCount(0);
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
      await expect(railPage(page, 'Features')).toHaveAccessibleDescription('0 of 10 on');
      const conversation = railPage(page, 'Conversation');
      await expect(conversation).toHaveAccessibleDescription('Enter while running: Send now');
      // A page with no state worth a line has its name alone.
      await expect(railPage(page, 'Archived')).toHaveAccessibleDescription('');
      await expect(railPage(page, 'UAM and access')).toHaveAccessibleDescription(/^Running \S+$/);
      await expect(railPage(page, 'Appearance & notifications')).toHaveAccessibleDescription('Theme: Match system');
      await expect(railPage(page, 'Custom providers')).toHaveAccessibleDescription(/^mock · \d+ models?$/);
      await expect(railPage(page, 'GitHub Copilot')).toHaveAccessibleDescription(/^Signed out/);
      // The list is the whole view: no page beside it.
      await expect(page.getByRole('region', { name: 'New threads' })).toBeHidden();

      await conversation.click();
      const back = page.getByRole('button', { name: 'All settings' });
      await expect(back).toBeFocused();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Conversation · Settings');
      await expect(rail(page)).toBeHidden();
      await switchTarget(
        page.getByRole('region', { name: 'Conversation' }).getByRole('switch', { name: 'Suggest replies' }),
      ).click();
      await expect.poll(async () => (await readSettings(uam)).suggest_replies).toBe(false);

      await back.click();
      await expect(conversation).toBeFocused();
      await expect(page.getByRole('region', { name: 'Conversation' })).toBeHidden();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
    } finally {
      await restore();
    }
  });

  test('a page starts right under its head, with its help in words where the head took the title', async ({ page }) => {
    await page.goto('/#settings');
    const bar = page.locator('header', { has: page.getByRole('button', { name: 'All settings' }) });
    const gap = async (first: Locator) => {
      await expect(first).toBeVisible();
      return (await first.boundingBox())!.y - (await bar.boundingBox())!.y - (await bar.boundingBox())!.height;
    };
    await railPage(page, 'Appearance & notifications').click();
    // The page's own top padding (16px) and no empty title line under it.
    expect(await gap(page.getByRole('region', { name: 'Appearance & notifications' }))).toBeLessThanOrEqual(17);
    expect(await gap(page.locator('[data-setting]:visible').first())).toBeLessThanOrEqual(17);
    await page.getByRole('button', { name: 'All settings' }).click();
    await railPage(page, 'Models').click();
    // The text is centred on its help tip, 24px high.
    expect(await gap(page.locator('[data-page-help]:visible'))).toBeLessThanOrEqual(20);
  });
});

test.describe('help tips', () => {
  // A tap needs a touch screen; the mouse and the keyboard work beside it.
  test.use({ hasTouch: true });

  test("a help tip beside a label opens on hover, on keyboard focus and on a tap; a disabled control's reason stays on the page", async ({
    page,
  }) => {
    await openSettings(page, 'Conversation');
    const composer = page.getByRole('region', { name: 'Conversation' });
    const help = composer.getByRole('button', { name: 'About Suggest replies' });
    const toggle = composer.getByRole('switch', { name: 'Suggest replies' });
    const tip = page.getByRole('tooltip').filter({ hasText: 'written by the Utility model' });
    await expect(toggle).toBeChecked();
    await expect(tip).toBeHidden();

    await help.hover();
    await expect(tip).toBeVisible();
    // The taps happen with the mouse resting on the button: desktop Chromium keeps a mouse a phone does not have,
    // and reports it leaving when the page under it changes, which would close the tip a tap opened.
    // A press on a tip that the pointer opened keeps it; the next one closes it, and one more opens it.
    await help.tap();
    await expect(tip).toBeVisible();
    await help.tap();
    await expect(tip).toBeHidden();
    await help.tap();
    await expect(tip).toBeVisible();
    await page.getByRole('heading', { level: 1, name: 'Settings' }).click();
    await expect(tip).toBeHidden();

    // Tab from the control before it: the keyboard reaches the tip's button.
    await composer.getByRole('radio', { name: 'After this turn' }).focus();
    await page.keyboard.press('Tab');
    await expect(help).toBeFocused();
    await expect(tip).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    // Reading the help changed nothing.
    await expect(toggle).toBeChecked();

    // The mock model has no effort levels: the reason is on the page, not behind a tip.
    await openSettings(page, 'New threads');
    const threads = page.getByRole('region', { name: 'New threads' });
    const effort = threads.getByRole('combobox', { name: 'Effort' });
    await expect(effort).toBeDisabled();
    await expect(effort).toHaveAccessibleDescription('Model default.');
    await expect(threads.getByRole('button', { name: 'About Effort' })).toHaveCount(0);
    await expect(threads.getByRole('button', { name: 'About Mode' })).toBeVisible();
    // On the page means drawn at its size; help behind a tip is kept for screen readers in one pixel.
    const drawn = async (text: string) => (await threads.getByText(text, { exact: true }).first().boundingBox())!.width;
    expect(await drawn('Model default.')).toBeGreaterThan(40);
    expect(await drawn('Asks before risky actions')).toBeLessThanOrEqual(1);
  });
});

test('Look is kept in this browser: Transit loads its styles when it is chosen, and shows from the first draw after a reload', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const styles: string[] = [];
  page.on('request', (r) => /transit.*\.css/.test(r.url()) && styles.push(r.url()));
  await openSettings(page, 'Appearance & notifications');
  const look = page
    .getByRole('region', { name: 'Appearance & notifications' })
    .getByRole('radiogroup', { name: 'Look' });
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
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  await expect(root).toHaveAttribute('data-nd-look', 'transit');
  expect(await canvas()).toBe(transit);
  await openSettings(page, 'Appearance & notifications');
  await look.getByRole('radio', { name: 'Paper' }).click();
  await expect(root).toHaveAttribute('data-nd-look', 'paper');
  expect(await canvas()).toBe(paper);
});

test('Theme and Motion are kept in this browser, applied at once and still after a reload; Match system follows the OS', async ({
  page,
  uam,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openSettings(page, 'Appearance & notifications');
  const section = page.getByRole('region', { name: 'Appearance & notifications' });
  const theme = section.getByRole('radiogroup', { name: 'Theme' });
  const motion = section.getByRole('radiogroup', { name: 'Motion' });
  const root = page.locator('html');
  const stored = (key: string) => page.evaluate((k) => localStorage.getItem(k), key);
  await expect(theme.getByRole('radio', { name: 'Match system' })).toBeChecked();
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await stored('uam.theme')).toBeNull();
  // Nothing moves unless the owner chooses it.
  await expect(motion.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
  await expect(root).toHaveAttribute('data-nd-motion', 'none');

  await theme.getByRole('radio', { name: 'Dark' }).click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await stored('uam.theme')).toBe('dark');
  await motion.getByRole('radio', { name: 'Match system' }).click();
  await expect(root).not.toHaveAttribute('data-nd-motion');
  expect(await stored('uam.motion')).toBe('system');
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
  await openSettings(page, 'Appearance & notifications');
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await expect(motion.getByRole('radio', { name: 'Match system' })).toBeChecked();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(root).not.toHaveAttribute('data-nd-motion');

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
