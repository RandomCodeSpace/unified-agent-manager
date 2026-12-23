// Layouts that must fit small and short windows, and hit areas that grow without changing what is drawn.
import fs from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { delegate, subagentAsked } from './activity-helpers';
import { attach, uploadsDone } from './composer-helpers';
import {
  askArgs,
  conversation,
  expect,
  opened,
  openHome,
  openSearch,
  send,
  startThread,
  test,
  toPhone,
} from './harness';
import { openSettings } from './settings-helpers';
import { git, startWorktreeThread } from './workspace-helpers';

/** In forced colours, which take a fill away, `cue` still has a ground: the text it lies over does not show through. */
async function coversInForcedColours(page: Page, cue: Locator) {
  await page.emulateMedia({ forcedColors: 'active' });
  expect(await cue.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
  await page.emulateMedia({ forcedColors: 'none' });
}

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
  // A select is as wide as its value: "Safe" is not set in a 320px box.
  expect((await pane.getByRole('combobox', { name: 'Mode', exact: true }).boundingBox())!.width).toBeLessThan(200);

  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const fade = nav.locator(':scope > [aria-hidden="true"]').last();
  // The rail says so while pages are below its foot, and not at its end.
  await expect(fade.getByText('More below')).toBeVisible();
  await coversInForcedColours(page, fade);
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
    await expect(fade.getByText('More below')).toHaveCount(0);
    return overflows;
  };
  await fadeFollows();

  // Projects & worktrees has no cards of its own either.
  await openSettings(page, 'Projects & worktrees');
  const folders = page.getByRole('region', { name: 'Folders' });
  await expect(folders).toBeVisible();
  expect(
    await folders.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).boxShadow]),
  ).toEqual(['rgba(0, 0, 0, 0)', 'none']);

  // At 1440x900 every page of the rail fits.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => nav.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  await expect(fade.getByText('More below')).toHaveCount(0);

  // A phone shows the rail as the list of pages.
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: 'All settings' }).click();
  await expect(nav).toBeVisible();
  expect(await fadeFollows()).toBe(true);

  // A phone names the page once, in the sheet's head, and a switch sits at the end of its label's line.
  await nav.getByRole('button', { name: /^Conversation/ }).click();
  const conversationPage = page.getByRole('region', { name: 'Conversation' });
  await expect(conversationPage.getByRole('heading', { level: 2, name: 'Conversation' })).toBeHidden();
  const label = (await conversationPage.getByText('Suggest replies', { exact: true }).boundingBox())!;
  const toggle = (await conversationPage.getByRole('switch', { name: 'Suggest replies' }).boundingBox())!;
  expect(Math.abs(toggle.y + toggle.height / 2 - (label.y + label.height / 2))).toBeLessThan(8);
  await page.getByRole('button', { name: 'All settings' }).click();

  await openSettings(page, 'Appearance & notifications');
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

test("the composer's branch takes the room the row leaves, and gives way before the model does", async ({
  page,
  project,
  model,
  workdir,
}) => {
  const branch = 'feat/web-project-defaults-and-sidebar-revamp-for-low-windows';
  git(workdir, 'checkout', '-q', '-b', branch);
  model.reply('branch chip', 'Chip reply.');
  await startThread(page, project, 'branch chip');
  await expect(conversation(page).getByText('Chip reply.')).toBeVisible();
  const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Message' }) });
  const name = form.getByRole('button', { name: `Branch ${branch}` }).locator('.truncate');
  const cut = (el: Element) => el.scrollWidth - el.clientWidth;
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => name.evaluate(cut), { message: `px of the branch cut at ${width}px` }).toBe(0);
  }
  // A row just wide enough to name the branch: the branch is cut, the model and the actions are whole.
  await page.setViewportSize({ width: 1000, height: 800 });
  await form.evaluate((el) => (el.style.width = '620px'));
  await expect.poll(() => name.evaluate(cut)).toBeGreaterThan(0);
  expect(await form.getByRole('button', { name: 'Model: Mock' }).locator('.truncate').evaluate(cut)).toBe(0);
  const send = (await form.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
  const box = (await form.boundingBox())!;
  expect(send.x + send.width).toBeLessThanOrEqual(box.x + box.width);
});

test('a phone keeps the Thread actions menu inside the screen when a label is longer than it', async ({
  page,
  project,
  model,
}) => {
  model.reply('menu width', 'Menu reply.');
  await startThread(page, project, 'menu width');
  await expect(conversation(page).getByText('Menu reply.')).toBeVisible();
  await toPhone(page, { width: 375, height: 667 });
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

test('the Thread actions menu opens under its button with its right edge on it, also after the conversation scrolled', async ({
  page,
  project,
  model,
}) => {
  model.reply('menu place', Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the reply.`).join('\n\n'));
  await startThread(page, project, 'menu place');
  await expect(conversation(page).getByText('Line 80 of the reply.')).toBeVisible();
  const button = page.getByRole('button', { name: 'Thread actions' });
  const menu = page.getByRole('menu', { name: 'Thread actions' });
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const line of [80, 1]) {
      await conversation(page).getByText(`Line ${line} of the reply.`, { exact: true }).scrollIntoViewIfNeeded();
      await button.click();
      await expect(menu).toBeVisible();
      await expect
        .poll(async () => {
          const [b, m] = [(await button.boundingBox())!, (await menu.boundingBox())!];
          const [right, below] = [m.x + m.width - b.x - b.width, m.y - b.y - b.height];
          return Math.abs(right) < 2 && below >= 0 && below < 10;
        })
        .toBe(true);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  }
});

test('a phone gives a long thread title, subagent name and file name two lines, a desktop one; the menu has a longer title whole', async ({
  page,
  uam,
  project,
  model,
}) => {
  const title = 'Keep the reading place in the conversation when older messages load above the first one';
  const agent = 'Find every unclosed transaction in repositories';
  const file = 'quarterly-report-of-the-payments-team-with-every-region-2026.txt';
  const args = { name: 'caller-finder', description: agent, prompt: 'Find them', agent_type: 'general-purpose' };
  delegate(
    model,
    { userMessage: 'long names' },
    [[{ id: 'call_task', name: 'task', arguments: args }], 'The search runs.'],
    'caller-finder',
    'Found them.',
  );
  model.on(subagentAsked('Find them'), { content: 'There are 3 callers.' }, {}, 'subagent');
  const thread = await startThread(page, project, 'long names');
  await expect(conversation(page).getByText('Found them.')).toBeVisible();
  await uam.api('PATCH', `/api/sessions/${thread.split('#task=')[1]}`, { name: title });
  const name = page.getByRole('heading', { level: 1, name: title });
  await expect(name).toBeVisible();
  await attach(page, [{ name: file, mimeType: 'text/plain', buffer: Buffer.from('hello\n') }]);
  await uploadsDone(page);
  const chip = page.locator('form').getByTitle(file, { exact: true });
  const bar = name.locator('xpath=ancestor::header');
  const lines = (l: Locator) =>
    l.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));

  const barHeight = (await bar.boundingBox())!.height;
  expect([await lines(name), await lines(chip)]).toEqual([1, 1]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => [await lines(name), await lines(chip)]).toEqual([2, 2]);
  expect((await bar.boundingBox())!.height).toBe(barHeight);
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await expect(page.getByRole('menu').getByText(title, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^Agents, 1\. Show them$/ }).click();
  await page
    .getByRole('dialog', { name: 'Work' })
    .getByRole('button', { name: /Show the subagents$/ })
    .click();
  await page
    .getByRole('dialog', { name: 'Agents and commands' })
    .getByRole('button', { name: new RegExp(`^${agent} `) })
    .click();
  await page.getByRole('button', { name: 'Open as conversation' }).click();
  const trail = page.getByRole('navigation', { name: 'Trail' }).getByText(agent, { exact: true });
  await expect.poll(() => lines(trail)).toBe(2);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(() => lines(trail)).toBe(1);
});

test('a phone gives Home its title a row of its own, each line whole', async ({ page, uam, project, model }) => {
  const other = `${project.dir}-other`;
  fs.cpSync(uam.templateRepo, other, { recursive: true });
  await uam.api('POST', '/api/projects', { dir: other });
  model.reply('home title', 'Home reply.');
  await startThread(page, project, 'home title');
  await expect(conversation(page).getByText('Home reply.')).toBeVisible();
  // Only this Project's Threads: one of another case that waits for an answer takes the line under the title.
  const { dialog, search } = await openSearch(page);
  await search.fill(project.name);
  await dialog.getByRole('button', { name: project.name, exact: true }).click();
  await search.press('Escape');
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
  await page
    .getByRole('complementary')
    .getByRole('button', { name: /^Usage/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Usage' });
  await opened(dialog);
  const estimates = dialog.getByRole('button', { name: 'Estimates' });
  expect((await hitSpan(estimates)).height).toBeGreaterThanOrEqual(24);
  const add = dialog.getByRole('link', { name: 'Add prices' });
  if (await add.count()) expect((await hitSpan(add)).height).toBeGreaterThanOrEqual(24);
});

test('the open Usage reader adds no page height on a short window, where its own list scrolls (R-134)', async ({
  page,
}) => {
  await openHome(page);
  for (const height of [600, 400]) {
    await page.setViewportSize({ width: 1024, height });
    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^Usage/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Usage' });
    await expect(dialog).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight))
      .toBe(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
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
  const link = page
    .getByRole('list', { name: 'Worktrees and branches' })
    .getByRole('listitem')
    .first()
    .getByRole('button')
    .first();
  await link.scrollIntoViewIfNeeded();
  const hit = await hitSpan(link);
  expect(hit.box.height).toBeLessThan(24);
  expect(hit.height).toBeGreaterThanOrEqual(24);
});

test('a phone keeps Search and New thread inside the screen when a Project folder is longer than the screen', async ({
  page,
  uam,
  project,
}) => {
  const long = `${project.dir}-a-folder-name-long-enough-that-its-row-cannot-shrink-to-a-phone`;
  fs.cpSync(uam.templateRepo, long, { recursive: true });
  await uam.api('POST', '/api/projects', { dir: long });
  await page.setViewportSize({ width: 375, height: 667 });
  await openHome(page);
  const fits = (dialog: Locator) =>
    dialog.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left >= 0, right: r.right <= innerWidth, page: document.documentElement.scrollWidth };
    });
  await page.getByRole('region', { name: 'Home' }).getByRole('button', { name: 'New thread', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'New thread', exact: true });
  await expect(picker.getByText(long)).toBeAttached();
  expect(await fits(picker)).toEqual({ left: true, right: true, page: 375 });
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await page.getByRole('button', { name: /^Show sidebar/ }).click();
  await page.getByRole('button', { name: 'Search threads', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Search threads' });
  await expect(search.getByText(long)).toBeAttached();
  expect(await fits(search)).toEqual({ left: true, right: true, page: 375 });
});

test.describe('with a finger', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Search's rows and their icon buttons are 44px each way, side by side", async ({ page, project }) => {
    await openHome(page);
    await page.getByRole('button', { name: /^Show sidebar/ }).tap();
    await page.getByRole('button', { name: 'Search threads', exact: true }).tap();
    const search = page.getByRole('dialog', { name: 'Search threads' });
    // Measured once the sheet stands still.
    const all = search.getByRole('button', { name: 'All projects' });
    await expect.poll(async () => (await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const icons = [`Routines of ${project.name}`, `Edit ${project.name}`];
    const boxes = await Promise.all(
      icons.map(async (name) => (await search.getByRole('button', { name, exact: true }).boundingBox())!),
    );
    for (const box of boxes) expect(box.width).toBeGreaterThanOrEqual(44);
    expect(boxes[1].x).toBeGreaterThanOrEqual(boxes[0].x + boxes[0].width);
  });
});

test('at 1024x600 a question shows every option, or says that more are below', async ({ page, project, model }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  model.toolRound(
    'pick a region',
    [
      {
        id: 'call_region',
        name: 'ask_user',
        arguments: askArgs('Sales differ by region. Which region should I analyse?', [
          'North',
          'South',
          'East',
          'West',
        ]),
      },
    ],
    'Region noted.',
  );
  await startThread(page, project, 'pick a region');
  const question = page.getByRole('group', { name: 'Which region should I analyse?' });
  for (const region of ['North', 'South', 'East', 'West'])
    await expect(question.getByRole('radio', { name: region })).toBeInViewport({ ratio: 1 });
  const composer = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Your answer' }) });
  await expect(composer.getByText('More below')).toHaveCount(0);

  model.toolRound(
    'pick platforms',
    [
      {
        id: 'call_platforms',
        name: 'ask_user',
        arguments: askArgs(
          'Each platform adds build time. Which platforms should the release build?',
          Array.from({ length: 12 }, (_, i) => `platform ${i + 1}`),
        ),
      },
    ],
    'Platforms noted.',
  );
  await question.getByRole('radio', { name: 'West' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Region noted.')).toBeVisible();
  await send(page, 'pick platforms');
  const platforms = page.getByRole('group', { name: 'Which platforms should the release build?' });
  await expect(composer.getByText('More below')).toBeVisible();
  await coversInForcedColours(page, composer.getByText('More below').locator('xpath=..'));
  await platforms.getByRole('radio', { name: 'platform 12' }).scrollIntoViewIfNeeded();
  await expect(composer.getByText('More below')).toHaveCount(0);
});

test('a phone stacks a facts grid, each value under its label at the full width', async ({ page, project, model }) => {
  model.reply('facts on a phone', '- **Branch:** `main`\n- **Owner:** the web team\n- **SDK:** v1.0.26 → v1.0.28');
  await startThread(page, project, 'facts on a phone');
  const facts = conversation(page).locator('[data-reply] dl').first();
  await expect(facts.locator('dt')).toHaveText(['Branch', 'Owner', 'SDK']);
  await toPhone(page, { width: 375, height: 667 });
  const [label, value] = [
    (await facts.locator('dt').first().boundingBox())!,
    (await facts.locator('dd').first().boundingBox())!,
  ];
  expect(Math.abs(value.x - label.x)).toBeLessThan(1);
  expect(value.y).toBeGreaterThan(label.y);
});

test('the conversation draws its keyboard focus ring inside its own box', async ({ page, project, model }) => {
  model.reply('ring check', 'Ring reply.');
  await startThread(page, project, 'ring check');
  const conv = conversation(page);
  await expect(conv.getByText('Ring reply.')).toBeVisible();
  // Focus that follows a key draws a quiet 1 px ring inset in the conversation's own box.
  await page.keyboard.press('Shift');
  await conv.focus();
  await page.keyboard.press('End');
  expect(
    await conv.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset];
    }),
  ).toEqual(['solid', '1px', '-1px']);
});
