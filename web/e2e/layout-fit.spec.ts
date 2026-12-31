// Layouts that must fit small and short windows, and hit areas that grow without changing what is drawn.
import fs from 'node:fs';
import type { Locator } from '@playwright/test';
import { delegate, subagentAsked } from './activity-helpers';
import { attach, uploadsDone, modelButton } from './composer-helpers';
import { askArgs, conversation, expect, openHome, openSearch, send, startThread, test, toPhone } from './harness';
import { openSettings, settingsPage, settingsPages, usageButton } from './settings-helpers';
import { git, startWorktreeThread } from './workspace-helpers';

const fits = (area: Locator) =>
  area.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left >= 0, right: r.right <= innerWidth, page: document.documentElement.scrollWidth };
  });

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
      return { start: lo, length: hi - lo + 1 };
    };
    const horizontal = span((x) => on(x, cy), cx);
    return {
      left: horizontal.start,
      width: horizontal.length,
      height: span((y) => on(cx, y), cy).length,
      box: { width: r.width, height: r.height },
    };
  });

test('Settings pages have no frame, selects no wider than 320px, all pages in view beside them, and Motion on one line on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSettings(page, 'New threads');
  const pane = page.getByRole('region', { name: 'New threads' });
  await expect(pane.getByRole('combobox').first()).toBeVisible();
  // The page is the raised surface: a group draws no card of its own.
  const framed = (area: Locator) =>
    area.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.borderLeftWidth, s.backgroundColor, s.boxShadow];
    });
  for (const group of await pane.getByRole('group').all())
    expect(await framed(group)).toEqual(['0px', 'rgba(0, 0, 0, 0)', 'none']);
  for (const select of await pane.getByRole('combobox').all())
    expect((await select.boundingBox())!.width).toBeLessThanOrEqual(320);

  // Every page of the list is in view, also in a low window.
  const last = settingsPage(page, 'Appearance');
  for (const size of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1280, height: 600 },
  ]) {
    await page.setViewportSize(size);
    await expect(settingsPage(page, 'Features')).toBeInViewport({ ratio: 1 });
    await expect(last).toBeInViewport({ ratio: 1 });
  }

  // A phone shows the list first, and its end can be reached.
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: 'All settings' }).click();
  await expect(settingsPages(page)).toBeVisible();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });

  // A phone names the page once, in its head, and a switch sits at the end of its row, in the middle.
  await settingsPage(page, 'Conversation').click();
  const conversationPage = page.getByRole('region', { name: 'Conversation' });
  await expect(conversationPage.getByRole('heading', { name: 'Conversation' })).toHaveCount(1);
  const label = (await conversationPage.getByText('Suggest replies', { exact: true }).boundingBox())!;
  const switchOf = conversationPage.getByRole('switch', { name: 'Suggest replies' });
  const toggle = (await switchOf.boundingBox())!;
  const row = (await conversationPage
    .locator('[data-setting]')
    .filter({ has: page.getByRole('switch', { name: 'Suggest replies' }) })
    .boundingBox())!;
  expect(Math.abs(toggle.y + toggle.height / 2 - (row.y + row.height / 2))).toBeLessThan(8);
  expect(toggle.x).toBeGreaterThan(label.x + label.width);
  await page.getByRole('button', { name: 'All settings' }).click();

  await settingsPage(page, 'Appearance').click();
  const motion = page.getByRole('radiogroup', { name: 'Motion' });
  await expect(motion).toBeInViewport({ ratio: 1 });
  const tops = await motion.locator('label').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
});

test('the model button keeps its logo and its marks whole in a full row', async ({ page, project, model, workdir }) => {
  // A running turn with a queued draft and a long branch fills the row, as with the Changes panel open at 1366x768.
  git(workdir, 'checkout', '-q', '-b', 'feat/web-project-defaults-and-sidebar-revamp');
  const lines = Array.from({ length: 80 }, (_, i) => `long line ${i + 1}`).join('\n\n');
  model.reply('glyph check', lines, { latency: 250, chunkSize: 4 });
  await startThread(page, project, 'glyph check');
  await expect(conversation(page).getByText('long line 1', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('next');

  const cut = (el: Element) => {
    const logo = el.querySelector('.nd-marked')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return Math.max(box.left - logo.left, logo.right - box.right);
  };
  for (let width = 600; width >= 560; width -= 4) {
    await page.setViewportSize({ width, height: 768 });
    // Polled: the toolbar refolds after a resize.
    await expect.poll(() => modelButton(page).evaluate(cut), { message: `at ${width}px` }).toBeLessThanOrEqual(0);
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
  expect(await modelButton(form).locator('.nd-choice-button-words').evaluate(cut)).toBe(0);
  const send = (await form.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
  const box = (await form.boundingBox())!;
  expect(send.x + send.width).toBeLessThanOrEqual(box.x + box.width);
  // On a phone the number beside the ring goes first, and the branch keeps its button.
  await form.evaluate((el) => el.style.removeProperty('width'));
  await toPhone(page, { width: 360, height: 740 });
  const button = form.getByRole('button', { name: `Branch ${branch}` });
  await expect(button).toBeVisible();
  const ring = (await form.locator('#composer-tools').boundingBox())!;
  const at = (await button.boundingBox())!;
  expect(ring.x + ring.width).toBeLessThanOrEqual(at.x);
  expect(at.x + at.width).toBeLessThanOrEqual(
    (await form.getByRole('button', { name: 'Send', exact: true }).boundingBox())!.x,
  );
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
  // The title now belongs to the card, which also contains the size and Remove button. Measure the name alone.
  const chip = page.locator('form').getByTitle(file, { exact: true }).locator('.nd-file-card-name');
  const bar = name.locator('xpath=ancestor::header');
  const lines = (l: Locator) =>
    l.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));

  const barHeight = (await bar.boundingBox())!.height;
  const lineHeight = await name.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  expect([await lines(name), await lines(chip)]).toEqual([1, 1]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => [await lines(name), await lines(chip)]).toEqual([2, 2]);
  // The name has a row of its own under the Project: the second line of it is all that the bar grows by.
  expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(barHeight + lineHeight);
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await expect(page.getByRole('menu').getByText(title, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^1 agent\. Show them$/ }).click();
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
  await dialog.getByRole('button', { name: new RegExp(`^${project.name}($| /)`) }).click();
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

test('the Usage controls are 24px tall to a pointer at 1024x600', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await openHome(page);
  await usageButton(page).click();
  const dialog = page.getByRole('region', { name: 'Usage' });
  await expect(dialog).toBeVisible();
  for (const action of [
    dialog.getByRole('radio', { name: 'Lifetime' }),
    dialog.getByRole('button', { name: 'Close usage' }),
  ])
    expect((await hitSpan(action)).height).toBeGreaterThanOrEqual(24);
  const add = dialog.getByRole('link', { name: 'token prices' });
  await expect(add).toBeVisible();
  expect((await hitSpan(add)).height).toBeGreaterThanOrEqual(24);
});

test('the open Usage reader adds no page height on a short window, where its own list scrolls (R-134)', async ({
  page,
}) => {
  await openHome(page);
  for (const height of [600, 400]) {
    await page.setViewportSize({ width: 1024, height });
    await usageButton(page).click();
    const dialog = page.getByRole('region', { name: 'Usage' });
    await expect(dialog).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight))
      .toBe(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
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
  await page.getByRole('region', { name: 'Home' }).getByRole('button', { name: 'New thread', exact: true }).click();
  const rows = page.getByRole('region', { name: 'Project', exact: true });
  await expect(rows.getByText(long)).toBeAttached();
  expect(await fits(rows)).toEqual({ left: true, right: true, page: 375 });
  await page.getByRole('button', { name: /^Show sidebar/ }).click();
  await page.getByRole('button', { name: /^Search threads( in .+)?$/ }).click();
  const search = page.getByRole('dialog', { name: 'Search threads' });
  await expect(search.getByText(long)).toBeAttached();
  expect(await fits(search)).toEqual({ left: true, right: true, page: 375 });
});

test.describe('with a finger', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a worktree row in Settings names its Thread, and the name takes a finger', async ({ page, project, model }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    model.reply('tree link', 'Tree reply.');
    const tree = await startWorktreeThread(page, project, 'tree link');
    await expect(conversation(page).getByText('Tree reply.')).toBeVisible();
    await page.setViewportSize({ width: 375, height: 667 });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await openSettings(page, 'Projects and worktrees');
    const row = page
      .getByRole('list', { name: 'Worktrees', exact: true })
      .getByRole('listitem')
      .filter({ has: page.getByText(tree.branch, { exact: true }) });
    const link = row.getByRole('button').first();
    await expect(link).not.toHaveAccessibleName(/^Remove/);
    await link.scrollIntoViewIfNeeded();
    const hit = await hitSpan(link);
    // The name opens the thread. The rest of the row says what removing it loses, and holds the question.
    expect(hit.height).toBeGreaterThanOrEqual(44);
    expect(hit.width).toBeGreaterThanOrEqual(44);
  });

  test("Search's rows and their icon buttons are 44px each way, side by side", async ({ page, project }) => {
    await openHome(page);
    await page.getByRole('button', { name: /^Show sidebar/ }).tap();
    await page.getByRole('button', { name: /^Search threads( in .+)?$/ }).tap();
    const search = page.getByRole('dialog', { name: 'Search threads' });
    // Measured once the sheet stands still.
    const all = search.getByRole('button', { name: 'All projects' });
    await expect.poll(async () => (await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const icons = [`Routines of ${project.name}`, `Edit ${project.name}`];
    // With many projects the row can stand below the view.
    await search.getByRole('button', { name: icons[1], exact: true }).scrollIntoViewIfNeeded();
    const measure = () => Promise.all(icons.map((name) => hitSpan(search.getByRole('button', { name, exact: true }))));
    await expect.poll(async () => Math.min(...(await measure()).map((t) => t.width))).toBeGreaterThanOrEqual(44);
    const targets = await measure();
    for (const target of targets) {
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
    }
    expect(targets[1].left).toBeGreaterThanOrEqual(targets[0].left + targets[0].width);
  });
});

test('at 1024x600 a question shows every option, also twelve of them', async ({ page, project, model }) => {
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
  const question = page.getByRole('radiogroup', { name: 'Which region should I analyse?' });
  for (const region of ['North', 'South', 'East', 'West'])
    await expect(question.getByRole('radio', { name: region })).toBeInViewport({ ratio: 1 });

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
  const platforms = page.getByRole('radiogroup', { name: 'Which platforms should the release build?' });
  for (let i = 1; i <= 12; i++)
    await expect(platforms.getByRole('radio', { name: `platform ${i}`, exact: true })).toBeInViewport({ ratio: 1 });
});

test('on a phone each fact stands below its label with the full width, and a long value wraps inside the pane', async ({
  page,
  project,
  model,
}) => {
  const owner = 'the web team with a long name that must wrap without pushing the page sideways';
  model.reply('facts on a phone', '- **Branch:** `main`\n- **Owner:** ' + owner + '\n- **SDK:** v1.0.26 → v1.0.28');
  await startThread(page, project, 'facts on a phone');
  const facts = conversation(page).locator('[data-reply] dl');
  await expect(facts.locator('dt')).toHaveText(['Branch', 'Owner', 'SDK']);
  await expect(facts.locator('dd')).toHaveText(['main', owner, 'v1.0.26 → v1.0.28']);
  await toPhone(page, { width: 375, height: 667 });
  const rows = await facts.locator('dd').evaluateAll((values) =>
    values.map((value) => {
      const label = value.previousElementSibling!.getBoundingClientRect();
      const box = value.getBoundingClientRect();
      return {
        width: box.width,
        right: box.right,
        below: box.top >= label.bottom - 1,
        edge: box.left - label.left,
        overflow: value.scrollWidth - value.clientWidth,
        height: box.height,
      };
    }),
  );
  for (const row of rows) {
    expect(row.below).toBe(true);
    expect(row.edge).toBe(0);
    expect(row.width).toBeGreaterThanOrEqual(300);
    expect(row.overflow).toBeLessThanOrEqual(0);
    expect(row.right).toBeLessThanOrEqual(375);
  }
  expect(rows[1].height).toBeGreaterThan(rows[0].height);
  expect(await fits(facts)).toEqual({ left: true, right: true, page: 375 });
});

test('the conversation draws its keyboard focus ring inside its own box', async ({ page, project, model }) => {
  model.reply('ring check', 'Ring reply.');
  await startThread(page, project, 'ring check');
  const conv = conversation(page);
  await expect(conv.getByText('Ring reply.')).toBeVisible();
  // Focus that follows a key draws a quiet 1 px ring inset in the conversation's own box.
  await conv.focus();
  await page.keyboard.press('Tab');
  await expect(conv).not.toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(conv).toBeFocused();
  await page.keyboard.press('End');
  expect(
    await conv.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset];
    }),
  ).toEqual(['solid', '1px', '-1px']);
});
