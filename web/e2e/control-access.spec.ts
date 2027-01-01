// Every control can be seen, heard and touched: a 44px reaction area on a phone, an edge and a state in forced
// colours (Windows High Contrast), names axe-core accepts, and the live region's words.
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { axeFaults, forcedEdges, reactions } from './access-helpers';
import { agentsPage, delegate, script, spawn, startLaunched, subagentAsked } from './activity-helpers';
import { attach, sendBy, uploadsDone } from './composer-helpers';
import {
  MOCK_MODEL,
  askArgs,
  conversation,
  expect,
  homeButton,
  openHome,
  openProjects,
  send,
  startThread,
  tally,
  test,
  threadList,
  threadState,
  toPhone,
  type Model,
  panel,
} from './harness';
import { addMockModels, autopilotOn, keepSettings, openSettings, settingsPages } from './settings-helpers';
import { changeList, changeRow, diffLine, startWorktreeThread, commandStatus, typeCommand } from './workspace-helpers';

const PHONE = { width: 390, height: 844 };
const TOUCH = 44;
/** Controls that may react on less, each with why. */
const EXCEPTIONS: [name: RegExp, why: string][] = [
  [/^a "(docs|Create one on GitHub|[0-9a-f]{7})"$/, 'a link in a sentence is as high as its line'],
];
/** The number of a diff line: the lines touch, so it is as high as its line, 24px. The rest of the line takes the tap too. */
const DIFF_LINE = /^button "Comment on (removed )?line \d+"$/;

/** Holds what is on screen in `root` to 44px for a finger and an edge in forced colours. */
async function usable(page: Page, root: Locator): Promise<number> {
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  // A control that still slides in or fades is measured once it stands. A popup that has just come is smaller and unseen
  // for a frame before its animation begins; Base UI marks it until then. A line that has just come (ui/collapse.tsx)
  // stands closed for that frame, round content that is not hidden. A part that still loads is marked busy: its controls
  // are to come. A request that has just come takes no press for a moment (lib/arrivalGuard.ts).
  await expect(root).toBeVisible();
  // The soft edges follow the scroll position. Only animations on the document clock can finish here.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const moving = document.querySelectorAll(
          '[data-starting-style], [data-ending-style], [data-state="closing"], [data-state="closed"] > [aria-hidden="false"], [data-arrived]',
        );
        const busy = [...document.querySelectorAll('[aria-busy="true"]')].filter(
          (e) =>
            e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            !e.closest('[inert], [aria-hidden="true"]'),
        );
        const animations = document
          .getAnimations()
          .filter(
            (a) =>
              a.timeline === document.timeline &&
              a.playState !== 'finished' &&
              a.effect?.getComputedTiming().iterations !== Infinity,
          );
        return [
          ...[...moving, ...busy].map((el) => el.outerHTML.split('>')[0]),
          ...animations.map((a) => (a instanceof CSSAnimation ? a.animationName : a.playState)),
        ];
      }),
    )
    .toEqual([]);
  const touched = await reactions(root);
  expect(touched.length).toBeGreaterThan(1);
  const held = touched.filter((r) => !EXCEPTIONS.some(([name]) => name.test(r.name)));
  expect(
    held.filter((r) => r.width < TOUCH || r.height < (DIFF_LINE.test(r.name) ? 24 : TOUCH)),
    'controls that react on less than 44x44',
  ).toEqual([]);
  expect(
    held.filter((r) => r.taken),
    'controls that lose taps to the hit area of a neighbour',
  ).toEqual([]);
  const edges = await forcedEdges(page, root);
  expect(
    edges.filter((e) => !e.edge),
    'controls without an edge in forced colours',
  ).toEqual([]);
  return edges.length;
}

/** Holds a whole screen to that, and to what axe-core finds in it. */
async function accessible(page: Page, root: Locator) {
  expect(await usable(page, root), 'controls that forced colours take the look of').toBeGreaterThan(0);
  await passesAxe(page);
}

/** Axe-core finds nothing in the page, light and dark. */
async function passesAxe(page: Page) {
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await axeFaults(page), `axe-core, ${colorScheme}`).toEqual([]);
  }
}

const question = {
  id: 'call_format',
  name: 'ask_user',
  arguments: askArgs(
    'The folder is empty, so there is no config to copy. Which **export format** should payouts use?',
    ['CSV', 'Parquet'],
  ),
};
const write = (id: string, file: string, file_text: string) => ({
  id,
  name: 'create',
  arguments: { path: file, file_text },
});

/** A finished turn that edited README.md, with a link in its reply. */
async function threadWithChanges(
  page: Page,
  model: Model,
  project: Parameters<typeof startThread>[1],
  workdir: string,
) {
  const edit = {
    id: 'call_edit',
    name: 'edit',
    arguments: { path: path.join(workdir, 'README.md'), old_str: '# Fixture', new_str: '# Edited' },
  };
  model.toolRound('edit the readme', [edit], 'README.md is edited. See the [docs](https://example.com).');
  await startThread(page, project, 'edit the readme');
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Changes.*1 file/ }).first()).toBeVisible();
}

test.describe('to a finger', () => {
  test.use({ hasTouch: true });

  test('Home, its projects and a Thread with a question react on 44x44, keep an edge in forced colours and pass axe-core', async ({
    page,
    project,
    model,
  }) => {
    model.toolRound('set up payouts', [question], 'Using CSV.');
    await startThread(page, project, 'set up payouts');
    await expect(threadState(page, 'Needs answer')).toBeVisible();
    await toPhone(page);
    await accessible(page, page.locator('body'));

    await openHome(page);
    // Other cases of the worker may have left Threads that wait, too.
    await expect(tally(page, 'need you')).toBeVisible();
    await expect(
      threadList(page)
        .getByRole('button', { name: /^Answer: / })
        .first(),
    ).toBeVisible();
    await accessible(page, page.locator('body'));
    await usable(page, await openProjects(page));
  });

  test('a Thread with changes, its actions, its diff and its queue react on 44x44, keep an edge in forced colours and pass axe-core', async ({
    page,
    project,
    model,
    workdir,
  }) => {
    await threadWithChanges(page, model, project, workdir);
    await toPhone(page);
    await accessible(page, page.locator('body'));
    // A long press on the message shows its actions.
    const message = conversation(page).locator('.nd-talk-user > .nd-talk-card').first();
    const { x, y } = (await message.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const finger = { x: x + 12, y: y + 12 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
    await expect(page.getByRole('menuitem', { name: 'Edit message' })).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await usable(page, page.getByRole('menu'));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.getByRole('button', { name: 'Thread actions' }).tap();
    await usable(page, page.getByRole('menu'));
    await page.getByRole('menuitem', { name: /^Changes/ }).tap();
    const sheet = page.getByRole('dialog', { name: 'Changes' });
    await expect(
      sheet
        .getByRole('group', { name: 'README.md', exact: true })
        .getByRole('button', { name: 'Comment on line 1', exact: true }),
    ).toBeVisible();
    await accessible(page, sheet);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    // An attachment, before and after it is sent, and a message that waits for the turn's end.
    model.toolRound('hold the turn', [write('call_hold', path.join(workdir, 'hold.txt'), 'held\n')], 'Held.');
    await attach(page, [{ name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('hello\n') }]);
    await uploadsDone(page);
    await accessible(page, page.locator('body'));
    await send(page, 'hold the turn');
    await expect(page.getByRole('button', { name: 'Allow once' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Message' }).fill('then this');
    await sendBy(page, 'After this turn');
    await expect(page.getByRole('button', { name: '1 waiting' })).toBeVisible();
    await accessible(page, page.locator('body'));
    await page.getByRole('button', { name: '1 waiting' }).tap();
    await usable(page, page.getByRole('dialog', { name: 'Queued messages' }));
  });

  test('the Terminal, Usage and the fold of child threads react on 44x44, keep an edge in forced colours and pass axe-core', async ({
    page,
    uam,
    project,
    model,
  }) => {
    const restore = await keepSettings(uam, ['custom_models']);
    try {
      script(model, { userMessage: 'start a port helper' }, [
        spawn('call_port', project.id, 'find the port', 'Port helper'),
        'Helper started.',
      ]);
      model.reply('find the port', 'Port 8080.').title('start a port helper', 'Port coordinator');
      await startThread(page, project, 'start a port helper');
      await startLaunched(page);
      await expect(conversation(page).getByText('Helper started.')).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
      await page.setViewportSize(PHONE);
      await page.getByRole('button', { name: 'Thread actions' }).tap();
      await page.getByRole('menuitem', { name: 'Open terminal' }).tap();
      const terminal = panel(page, 'Terminal');
      await typeCommand(terminal, 'echo hi');
      await expect(commandStatus(terminal)).toHaveText('Exit 0');
      await accessible(page, terminal);
      await terminal.getByRole('button', { name: 'Close terminal' }).tap();
      await expect(terminal).toBeHidden();

      await homeButton(page).tap();
      const list = threadList(page);
      await expect(
        list.getByRole('button', { name: 'Child threads of Port coordinator', expanded: true }),
      ).toBeVisible();
      await accessible(page, list);
      // Two models with names of one length: their rows stand one above the other.
      const pair = ['pair-a', 'pair-b'];
      await addMockModels(
        uam,
        pair.map((id) => ({ model_id: id, display_name: id })),
      );
      model.reply('count another model', 'Counted.');
      for (const id of pair)
        await uam.api('POST', '/api/sessions', {
          project_id: project.id,
          provider: 'copilot',
          model: `${MOCK_MODEL.name}/${id}`,
          name: id,
          prompt: 'count another model',
        });
      // No price for the mock's model, so the page says nothing of costs, and only leads to the prices.
      await list.getByRole('button', { name: /^Usage/ }).tap();
      const usage = page.getByRole('region', { name: 'Usage' });
      await expect(usage.getByRole('link', { name: 'token prices' })).toBeVisible();
      for (const id of pair) {
        await expect(usage.getByRole('img', { name: new RegExp(`^${id} token split: `) })).toBeVisible();
      }
      await expect(usage.getByRole('columnheader', { name: 'Estimated cost' })).toHaveCount(0);
      await accessible(page, usage);
    } finally {
      await restore();
    }
  });

  test('a subagent, its trail and the agents sheet react on 44x44, keep an edge in forced colours and pass axe-core', async ({
    page,
    project,
    model,
  }) => {
    const agent = {
      name: 'counter',
      description: 'Count files',
      prompt: 'Count the files',
      agent_type: 'general-purpose',
    };
    delegate(
      model,
      { userMessage: 'count them' },
      [[{ id: 'call_task', name: 'task', arguments: agent }], 'The counter runs.'],
      'counter',
      'Counted.',
    );
    model.on(subagentAsked('Count the files'), { content: 'There are 3 files.' }, {}, 'subagent');
    await startThread(page, project, 'count them');
    await expect(conversation(page).getByText('Counted.')).toBeVisible();
    // Beside the conversation, where the work column has a row for each kind of work.
    await passesAxe(page);
    await page.setViewportSize(PHONE);
    await page.getByRole('button', { name: /^1 agent\. Show them$/ }).tap();
    const work = page.getByRole('dialog', { name: 'Work' });
    await usable(page, work);
    await passesAxe(page);
    // On a phone the page fills the window, and an agent opens in its row.
    await work.getByRole('button', { name: /Show every agent$/ }).tap();
    const list = agentsPage(page);
    // First as it opens: a tap right after another one near it is no new tap (lib/pressGuard.ts).
    await usable(page, list);
    await passesAxe(page);
    const fold = list.getByRole('button', { name: '1 finished' });
    const row = list.getByRole('button', { name: /^Count files / });
    // On a slow computer the page can still come in under the finger: such a tap does nothing, and a person taps again.
    await expect(async () => {
      if ((await fold.getAttribute('aria-expanded')) === 'false') await fold.tap();
      await expect(row).toBeVisible({ timeout: 2_000 });
    }).toPass();
    await usable(page, list);
    await row.tap();
    await expect(list.getByText('There are 3 files.')).toBeVisible();
    await accessible(page, list);
    await list.getByRole('button', { name: 'Open the conversation' }).tap();
    await expect(page.getByRole('region', { name: /^Transcript of Count files/ })).toBeVisible();
    await accessible(page, page.locator('body'));
  });

  test('Settings reacts on 44x44, keeps an edge in forced colours and passes axe-core', async ({
    page,
    project,
    model,
  }) => {
    // With a worktree, its page has the list, and the clean-up beside the heading.
    model.reply('work apart', 'Worked apart.');
    await startWorktreeThread(page, project, 'work apart');
    await expect(conversation(page).getByText('Worked apart.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.setViewportSize(PHONE);
    await page.goto('/#settings');
    const settings = page.getByRole('main');
    const nav = settingsPages(page);
    await expect(nav).toBeVisible();
    await accessible(page, settings);
    for (const label of ['Conversation', 'Projects and worktrees', 'Models', 'Appearance']) {
      await openSettings(page, label);
      const back = page.getByRole('button', { name: 'All settings' });
      await expect(back).toBeVisible();
      if (label === 'Projects and worktrees') {
        await expect(settings.getByRole('button', { name: /^Clean up merged/ })).toBeVisible();
        // On a wider phone the clean-up shares a row with the heading and its help.
        await page.setViewportSize({ width: 430, height: 932 });
        await usable(page, settings);
        await page.setViewportSize(PHONE);
      }
      await accessible(page, settings);
      await back.tap();
      await expect(nav).toBeVisible();
    }
  });

  test('a phone numbers each diff line once, and a tap on the line opens its comment', async ({
    page,
    project,
    model,
    workdir,
  }) => {
    await threadWithChanges(page, model, project, workdir);
    await page.setViewportSize(PHONE);
    await page.getByRole('button', { name: 'Thread actions' }).tap();
    await page.getByRole('menuitem', { name: /^Changes/ }).tap();
    const file = page.getByRole('dialog', { name: 'Changes' }).getByRole('group', { name: 'README.md', exact: true });
    const removed = diffLine(file, 'removed', '# Fixture');
    const added = diffLine(file, 'added', '# Edited');
    // The numbers are drawn from an attribute, so copying the code omits them.
    const numbers = (row: Locator) =>
      row.getByRole('button').evaluateAll((cells) => cells.map((c) => getComputedStyle(c, '::after').content));
    // One number, also in a wider window: the old one for a line that is gone.
    for (const width of [PHONE.width, 481]) {
      await page.setViewportSize({ ...PHONE, width });
      await expect.poll(() => numbers(removed)).toEqual(['"1"']);
      expect(await numbers(added)).toEqual(['"1"']);
      await expect(removed.getByRole('button', { name: 'Comment on removed line 1' })).toBeVisible();
    }
    // The whole line is the target, not only its number.
    await added.locator('.nd-listing-text').tap({ position: { x: 200, y: 8 } });
    await expect(file.getByRole('textbox', { name: 'Comment on line 1' })).toBeVisible();
  });
});

test('at 200% zoom the list of the changed files opens over the lines, and gives them their place back', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await threadWithChanges(page, model, project, workdir);
  // What a window of 1280x800 leaves at 200%.
  await page.setViewportSize({ width: 640, height: 400 });
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Changes/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Changes' });
  const file = sheet.getByRole('group', { name: 'README.md', exact: true });
  await expect(diffLine(file, 'added', '# Edited')).toBeInViewport({ ratio: 1 });
  await changeList(sheet);
  await expect(changeRow(sheet, 'README.md')).toBeInViewport({ ratio: 1 });
  await changeRow(sheet, 'README.md').click();
  await expect(diffLine(file, 'added', '# Edited')).toBeInViewport({ ratio: 1 });
});

test('in forced colours a control shows whether it is on, chosen, highlighted, disabled or focused', async ({
  page,
  uam,
  project,
}) => {
  const restore = await autopilotOn(uam);
  try {
    await page.emulateMedia({ forcedColors: 'active' });
    const css = (l: Locator, ...props: string[]) =>
      l.evaluate((el, names) => names.map((n) => getComputedStyle(el).getPropertyValue(n)).join(' '), props);
    const system = (color: string) =>
      page.evaluate((name) => {
        const i = document.body.appendChild(document.createElement('i'));
        i.style.color = name;
        const { color } = getComputedStyle(i);
        i.remove();
        return color;
      }, color);
    await openSettings(page, 'Conversation');
    const [highlight, canvas] = [await system('Highlight'), await system('Canvas')];

    const pane = page.getByRole('region', { name: 'Conversation' });
    const on = pane.getByRole('switch', { name: 'Suggest replies' });
    const off = pane.getByRole('switch', { name: 'Offer Fusion when a model is rate-limited' });
    await expect(on).toBeChecked();
    await expect(off).not.toBeChecked();
    expect(await css(on, 'background-color')).toBe(highlight);
    expect(await css(off, 'background-color')).not.toBe(highlight);
    for (const s of [on, off])
      expect(await s.evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).not.toBe(
        await css(s, 'background-color'),
      );

    // Only the chosen segment of a track has the ground and the letters of a choice.
    const segments = pane.getByRole('radiogroup', { name: 'Enter while a thread is running' }).getByRole('radio');
    await expect(segments).toHaveCount(2);
    for (const segment of await segments.all()) {
      const colors = await css(segment.locator('xpath=parent::label'), 'background-color', 'color');
      if (await segment.isChecked()) expect(colors).toBe(`${highlight} ${await system('HighlightText')}`);
      else expect(colors).not.toContain(highlight);
    }

    // Focus draws its ring on a button and in a text field.
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus');
    await expect
      .poll(() => css(focused, 'outline-style', 'outline-width', 'outline-color'))
      .toBe(`solid 2px ${highlight}`);
    const search = page.getByLabel('Find a setting', { exact: true });
    await search.focus();
    await expect.poll(() => css(search, 'outline-style')).toBe('solid');

    // A menu's highlighted row is the only one with an edge; a control that is off reads in the system's grey.
    const id = (
      (await uam.api('POST', '/api/sessions', {
        project_id: project.id,
        provider: 'copilot',
        model: 'mock/mock-1',
        name: 'High contrast',
      })) as { id: string }
    ).id;
    await page.goto(`/#task=${id}`);
    await page.getByRole('button', { name: 'Thread actions' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).hover();
    await expect
      .poll(() => css(page.getByRole('menuitem', { name: 'Rename' }), 'outline-style', 'outline-color'))
      .toBe(`solid ${highlight}`);
    expect(await css(page.getByRole('menuitem', { name: 'Pin', exact: true }), 'outline-style')).toBe('none');
    await page.keyboard.press('Escape');
    const sendButton = page.getByRole('button', { name: 'Send', exact: true });
    await expect(sendButton).toBeDisabled();
    const gray = await system('GrayText');
    expect(await css(sendButton, 'color', 'border-top-color', 'opacity')).toBe(`${gray} ${gray} 1`);

    // The tabs of the panel: the open one's line shows, the others' does not.
    await page.getByRole('button', { name: 'Terminal' }).first().click();
    const tabs = page.getByRole('tablist').getByRole('tab');
    await expect(tabs.first()).toBeVisible();
    const lines = await tabs.evaluateAll((els) =>
      els.map((el) => [el.getAttribute('aria-selected'), getComputedStyle(el).borderBottomColor]),
    );
    expect(lines.filter(([, color]) => color !== canvas)).toEqual([['true', highlight]]);
  } finally {
    await restore();
  }
});

test('the live region says once that the agent asks and that the turn finished, and nothing of it after a reload', async ({
  page,
  project,
  model,
}) => {
  // Every text a live region takes, in order.
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver((changes) => {
      for (const c of changes) {
        const text =
          (c.target as Node).parentElement?.closest('[role="status"]')?.textContent ??
          (c.target as Element).closest?.('[role="status"]')?.textContent;
        if (text && said.at(-1) !== text) said.push(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const said = () =>
    page.evaluate(() =>
      (window as unknown as { said: string[] }).said.filter((t) => /^(Needs|Finished|Working)/.test(t)),
    );
  model.toolRound('set up payouts', [question], 'Using CSV.');
  await startThread(page, project, 'set up payouts');
  const asks = 'Needs answer: Which export format should payouts use?';
  await expect.poll(said).toContain(asks);
  await page.getByRole('radio', { name: 'CSV' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Using CSV.')).toBeVisible();
  await expect.poll(said).toContain('Finished');
  expect((await said()).filter((t) => t !== 'Working')).toEqual([asks, 'Finished']);

  await page.reload();
  await expect(conversation(page).getByText('Using CSV.')).toBeVisible();
  // Longer than the region waits between two announcements.
  await page.waitForFunction((since) => performance.now() > since + 5500, await page.evaluate(() => performance.now()));
  expect(await said()).toEqual([]);
});

test.describe('offline on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('a phone says that the connection is lost in one line, which an open sheet leaves whole', async ({
    page,
    project,
    model,
  }) => {
    model.reply('say hello', 'Hello.');
    await startThread(page, project, 'say hello');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.setViewportSize(PHONE);
    // The code of Settings comes with its first opening, which needs the connection.
    const openFromList = async () => {
      if (!(await threadList(page).isVisible())) await homeButton(page).click();
      await threadList(page).getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(settingsPages(page)).toBeVisible();
    };
    await openFromList();
    await page.keyboard.press('Escape');
    await expect(settingsPages(page)).toBeHidden();
    await page.context().setOffline(true);
    try {
      const banner = page.getByRole('main').getByRole('status').filter({ hasText: 'Work continues' });
      const short = banner.getByText(/^(Reconnecting|Offline, retrying)\. Work continues\.$/);
      await expect(short).toBeVisible({ timeout: 30_000 });
      const box = await short.evaluate((el) => ({
        lines: el.getClientRects().length,
        bottom: el.getBoundingClientRect().bottom,
      }));
      expect(box.lines).toBe(1);
      // Settings is a page above the same line, which stands at the foot.
      await openFromList();
      await expect(page).toHaveURL(/#settings$/);
      await expect(short).toBeInViewport({ ratio: 1 });
      expect(await short.evaluate((el) => el.getClientRects().length)).toBe(1);
      const list = (await settingsPages(page).boundingBox())!;
      expect(await short.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(list.y + list.height);
      // A wider window keeps the whole sentence.
      await page.keyboard.press('Escape');
      await expect(settingsPages(page)).toBeHidden();
      await page.setViewportSize({ width: 1280, height: 900 });
      await expect(
        banner.getByText(/(Connection lost, reconnecting|Offline, retrying)\. Work continues on the server\.$/),
      ).toBeVisible();
    } finally {
      await page.context().setOffline(false);
    }
  });
});
