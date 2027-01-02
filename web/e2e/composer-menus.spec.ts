// The composer's two buttons: who works on the next message, how hard and with which permission, and the context ring with
// its page (composer/ModelMenu.tsx, PageButtons.tsx).
import type { Locator, Page } from '@playwright/test';
import { axeFaults, forcedEdges, reactions } from './access-helpers';
import {
  contextRing,
  pagesButton,
  autopilotSwitch,
  closeModels,
  closePage,
  modelButton,
  modelMenu,
  modelOption,
  openModels,
  openDetails,
  permits,
  showTab,
  works,
} from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  openHome,
  send,
  startThread,
  test,
  threadState,
  switchTarget,
  explained,
  wrongScrolls,
} from './harness';
import { addMockModels, keepSettings, tag } from './settings-helpers';

/** An effort of the chosen model, in the open menu. */
const effort = (page: Page, name: string) =>
  modelMenu(page).getByRole('listbox', { name: 'Effort' }).getByRole('option', { name, exact: true });

/** Every control of an open menu or sheet reacts on 44x44, keeps an edge in forced colours, and axe-core finds nothing. */
async function usable(page: Page, root: Locator) {
  // The soft edges follow the scroll position. Only animations on the document clock can finish here.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelectorAll('[data-starting-style], [data-ending-style]').length +
          document
            .getAnimations()
            .filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().iterations !== Infinity)
            .length,
      ),
    )
    .toBe(0);
  expect((await reactions(root)).filter((r) => r.width < 44 || r.height < 44 || r.taken)).toEqual([]);
  expect((await forcedEdges(page, root)).filter((e) => !e.edge)).toEqual([]);
  expect(await axeFaults(page)).toEqual([]);
}

/** A model of the mock's provider with four efforts, until the returned function takes it back. */
async function thinker(uam: Parameters<typeof keepSettings>[0]) {
  const restore = await keepSettings(uam, ['custom_models', 'autopilot']);
  const id = `thinker-${tag()}`;
  await addMockModels(uam, [{ model_id: id, display_name: 'Thinker', efforts: ['low', 'medium', 'high', 'xhigh'] }]);
  await uam.api('PATCH', '/api/settings', { autopilot: true });
  return { id, restore };
}

test('the model menu sets the model and its effort in one visit, by press and by keyboard, keeps the effort in sight in a low window, and the button names it', async ({
  page,
  uam,
  project,
  model,
}) => {
  const { id, restore } = await thinker(uam);
  try {
    model.reply('warm the effort', 'Ready.');
    const thread = (await startThread(page, project, 'warm the effort')).split('#task=')[1];
    await expect(threadState(page, 'Finished')).toBeVisible();
    const saved = async () => {
      const s = (await uam.api('GET', `/api/sessions/${thread}`)) as { model: string; effort?: string };
      return `${s.model.split('/').at(-1)} ${s.effort ?? ''}`.trim();
    };

    // The mock model has no efforts, so there is nothing beside it to set.
    await openModels(page);
    const menu = modelMenu(page);
    await expect(menu.getByRole('group', { name: 'Mock', exact: true })).toContainText(
      'This model has one effort and one context size.',
    );
    await expect(menu.getByRole('listbox', { name: 'Effort' })).toHaveCount(0);
    // A choice shows its efforts, and the menu stays open for them.
    await modelOption(page, 'Thinker').click();
    await expect(modelButton(page)).toHaveAccessibleName(works('Thinker'));
    const names = () => menu.getByRole('listbox', { name: 'Effort' }).getByRole('option').allTextContents();
    await expect.poll(names).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high']);
    await effort(page, 'High').click();
    await expect(effort(page, 'High')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(saved).toBe(`${id} high`);
    await expect(modelButton(page)).toHaveAccessibleName(works('Thinker High'));
    await expect(modelButton(page).locator('.nd-choice-button-words')).toHaveText('Thinker High');

    // By keyboard: from the search to the efforts, along them without a choice, Enter chooses, and back to the search.
    const search = menu.getByRole('combobox', { name: 'Search models' });
    await search.focus();
    await page.keyboard.press('ArrowRight');
    await expect(effort(page, 'High')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(effort(page, 'Low')).toBeFocused();
    await expect(effort(page, 'High')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect.poll(saved).toBe(`${id} low`);
    await page.keyboard.press('Home');
    await expect(effort(page, 'Default')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(saved).toBe(id);
    await expect(modelButton(page)).toHaveAccessibleName(works('Thinker'));
    await page.keyboard.press('ArrowLeft');
    await expect(search).toBeFocused();
    // A few letters find a model.
    await page.keyboard.type('mock');
    await expect(modelOption(page, 'Thinker')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect.poll(saved).toBe('mock-1');
    await search.fill('');
    await modelOption(page, 'Thinker').click();
    await expect.poll(saved).toBe(id);
    await closeModels(page);
    await expect(modelButton(page)).toBeFocused();

    // In a low window the list of models scrolls and the effort stays in reach.
    await page.setViewportSize({ width: 1000, height: 330 });
    await openModels(page);
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(330);
    await effort(page, 'Medium').click();
    await expect.poll(saved).toBe(`${id} medium`);
  } finally {
    await restore();
  }
});

test('the foot of the model menu says what each permission lets through, with Autopilot as a switch; the ring opens Thread details', async ({
  page,
  uam,
  project,
  model,
}) => {
  const { restore } = await thinker(uam);
  try {
    model.reply('warm the ring', 'Ready.');
    // A new thread has its agent in the place of the ring: there is no context yet.
    await openHome(page);
    await newThread(page, project);
    await expect(page.getByRole('button', { name: /^Agent: / })).toBeVisible();
    await expect(contextRing(page)).toHaveCount(0);

    await send(page, 'warm the ring');
    await expect(conversation(page).getByText('Ready.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(contextRing(page)).toHaveAccessibleName(/^Context \d+% used\. Thread details$/);
    await expect(contextRing(page)).toHaveText(/^\d+%$/);
    await openDetails(page, 'Context');
    // On a low screen too, only the open tab scrolls, and only down.
    await page.setViewportSize({ width: 1280, height: 600 });
    for (const tab of ['Context', 'Usage', 'Agent', 'MCP servers'] as const)
      expect(await wrongScrolls(await showTab(page, tab)), tab).toEqual([]);
    await closePage(page);
    await expect(contextRing(page)).toBeFocused();

    await openModels(page);
    const menu = modelMenu(page);
    const rules = await explained(page, 'Permissions', menu);
    expect(rules).toContain('Safe asks before risky actions.');
    expect(rules).toContain('Allow all approves by itself, within spending limits.');
    const autopilot = autopilotSwitch(page);
    await expect(autopilot).toHaveAccessibleName('Autopilot');
    await expect(autopilot).not.toBeChecked();
    await switchTarget(autopilot).click();
    await expect(autopilot).toBeChecked();
    await expect(modelButton(page)).toHaveAccessibleName(permits('Safe, Autopilot'));
    expect(await explained(page, 'Autopilot', menu)).toContain('It works best with Allow all');
    await switchTarget(autopilot).click();
    await expect(autopilot).not.toBeChecked();
    await menu.getByRole('radio', { name: 'Allow all' }).click();
    await expect(modelButton(page)).toHaveAccessibleName(permits('Allow all'));
  } finally {
    await restore();
  }
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });

  test('the buttons stay on one row with 44px targets at 390 and 320px, and the effort and the permission are chosen in the sheet', async ({
    page,
    uam,
    project,
    model,
  }) => {
    const { id, restore } = await thinker(uam);
    try {
      model.reply('warm the phone', 'Ready.');
      model.reply('keep it running', Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n\n'), {
        latency: 250,
        chunkSize: 4,
      });
      const thread = (await startThread(page, project, 'warm the phone')).split('#task=')[1];
      await expect(threadState(page, 'Finished')).toBeVisible();
      await uam.api('PATCH', `/api/sessions/${thread}`, { model: `mock/${id}`, effort: 'low' });

      await page.setViewportSize({ width: 390, height: 844 });
      const form = page.locator('#composer-form');
      /** Nothing sideways, one row, and each visible button of it 44px wide and high to a finger. */
      const fits = async (...buttons: Locator[]) => {
        for (const b of buttons) await expect(b).toBeInViewport({ ratio: 1 });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          .toBe(true);
        const boxes = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!));
        for (const [i, b] of boxes.entries()) {
          expect(Math.round(b.width), `width of button ${i}`).toBeGreaterThanOrEqual(44);
          if (i) expect(b.x, `button ${i} after ${i - 1}`).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width);
          expect(Math.abs(b.y + b.height / 2 - boxes[0].y - boxes[0].height / 2)).toBeLessThan(4);
        }
      };
      const attach = form.getByRole('button', { name: /^Attach files/ });
      const stop = form.getByRole('button', { name: 'Stop turn' });
      const more = form.getByRole('button', { name: 'More send options' });

      await expect(modelButton(page)).toHaveAccessibleName(works('Thinker Low'));
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await fits(attach, modelButton(page), pagesButton(page), form.getByRole('button', { name: /^Send/ }));
      }
      // The sheet: the efforts as cells below the chosen model, by a tap; it stays open.
      await page.setViewportSize({ width: 390, height: 844 });
      await modelButton(page).tap();
      const sheet = modelMenu(page);
      const cells = sheet.getByRole('radiogroup', { name: 'Effort' });
      await expect(cells.getByRole('radio', { name: 'Low' })).toBeChecked();
      await usable(page, sheet);
      await cells.getByRole('radio', { name: 'High', exact: true }).tap();
      await expect(cells.getByRole('radio', { name: 'High', exact: true })).toBeChecked();
      // Behind the sheet the button is out of reach, so it has its words and no name.
      await expect(modelButton(page)).toHaveText(works('Thinker High'));
      const permissions = sheet.getByRole('radiogroup', { name: 'Permissions' });
      await permissions.getByRole('radio', { name: 'Allow all' }).tap();
      await expect(modelButton(page)).toHaveText(permits('Allow all'));
      await permissions.getByRole('radio', { name: 'Safe' }).tap();
      await expect(modelButton(page)).toHaveText(permits('Safe'));
      await closeModels(page);
      await expect(modelButton(page)).toHaveAccessibleName(works('Thinker High'));

      // While a turn runs with text typed, Stop, Send and its menu are on the row too.
      await send(page, 'keep it running');
      await expect(stop).toBeVisible();
      await page.getByRole('textbox', { name: 'Message' }).fill('and this');
      await fits(
        attach,
        modelButton(page),
        pagesButton(page),
        stop,
        form.getByRole('button', { name: 'Send now' }),
        more,
      );
      await page.setViewportSize({ width: 320, height: 844 });
      await fits(attach, modelButton(page), stop, form.getByRole('button', { name: 'Send now' }), more);
      await stop.tap();
    } finally {
      await restore();
    }
  });

  test('the bar of a settled Thread has its state and Reopen first, and its values behind one button', async ({
    page,
    uam,
    project,
    model,
  }) => {
    model.reply('warm the settled bar', 'Ready.');
    const thread = (await startThread(page, project, 'warm the settled bar')).split('#task=')[1];
    await expect(threadState(page, 'Finished')).toBeVisible();
    await uam.api('POST', `/api/sessions/${thread}/settle`);
    const bar = page.locator('#composer-form');
    const reopen = bar.getByRole('button', { name: 'Reopen' });
    const values = modelButton(bar);
    await expect(reopen).toBeVisible();
    await expect(values).toHaveAccessibleName(works('Mock'));
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const sends = bar.getByRole('button', { name: 'Send', exact: true });
      for (const b of [reopen, values, pagesButton(page), sends]) await expect(b).toBeInViewport({ ratio: 1 });
      await usable(page, bar);
    }
    await values.tap();
    const shown = page.getByRole('dialog').filter({ hasText: 'This thread is read-only. Reopen it to change them.' });
    await expect(shown).toContainText('ModelMock');
    await expect(shown).toContainText('PermissionsSafe');
    await page.keyboard.press('Escape');
    await expect(shown).toBeHidden();
    await reopen.tap();
    await openModels(page);
    await expect(modelMenu(page).getByRole('radio', { name: 'Safe' })).toBeChecked();
  });
});
