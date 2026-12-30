// The composer's three buttons, each with one subject: the model with its effort, the permission with Autopilot, and the
// context ring with the Tools panel (composer/ModelSettings.tsx, PermissionMenu.tsx, ToolsButton.tsx).
import type { Locator, Page } from '@playwright/test';
import { axeFaults, forcedEdges, reactions } from './access-helpers';
import { toolsButton } from './composer-helpers';
import { conversation, expect, newThread, openHome, send, startThread, test, threadState } from './harness';
import { addMockModels, keepSettings, tag } from './settings-helpers';

const modelButton = (page: Page) => page.getByRole('button', { name: /^Model:/ });
const permissionButton = (page: Page) => page.getByRole('button', { name: /^Permissions:/ });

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

test('the model menu sets the effort by press and by keyboard, keeps it in sight in a low window, and the button names it', async ({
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

    // The mock model has no efforts, so its menu has no Effort part; choosing a model closes the menu.
    await modelButton(page).click();
    const menu = page.getByRole('menu', { name: /^Model:/ });
    await expect(menu.getByText('Effort')).toHaveCount(0);
    await menu.getByRole('menuitemradio', { name: 'Thinker' }).click();
    await expect(menu).toBeHidden();
    await expect(modelButton(page)).toHaveAccessibleName('Model: Thinker');
    await expect.poll(saved).toBe(id);

    // A press on a stop saves it and leaves the menu open.
    await modelButton(page).click();
    const track = menu.getByRole('group', { name: 'Effort' });
    const stop = (name: string) => track.getByRole('menuitemradio', { name, exact: true });
    const names = () =>
      track.getByRole('menuitemradio').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')));
    await expect.poll(names).toEqual(['Low', 'Medium', 'High', 'Extra high']);
    await expect(menu.getByRole('menuitem', { name: 'Default effort', exact: true })).toHaveCount(0);
    await stop('High').click();
    await expect(stop('High')).toBeChecked();
    await expect.poll(saved).toBe(`${id} high`);
    await expect(modelButton(page)).toHaveAccessibleName('Model: Thinker · High effort');
    await expect(modelButton(page)).toHaveText('Thinker High');

    // Left and right go along the track and choose, also faster than a save; Default takes the choice back and the keyboard goes on from the track.
    await stop('High').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(stop('Medium')).toBeChecked();
    await page.keyboard.press('ArrowLeft');
    await expect(stop('Low')).toBeFocused();
    await expect(stop('Low')).toBeChecked();
    await expect.poll(saved).toBe(`${id} low`);
    await stop('Low').focus();
    await page.keyboard.press('ArrowUp');
    await expect(menu.getByRole('menuitem', { name: 'Default effort', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(saved).toBe(id);
    await expect(stop('Low')).toBeFocused();
    await expect(modelButton(page)).toHaveAccessibleName('Model: Thinker');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(modelButton(page)).toBeFocused();

    // In a low window the list of models scrolls and the effort stays in sight.
    await page.setViewportSize({ width: 1000, height: 330 });
    await modelButton(page).click();
    await expect(stop('High')).toBeInViewport({ ratio: 1 });
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    await stop('Medium').click();
    await expect.poll(saved).toBe(`${id} medium`);
  } finally {
    await restore();
  }
});

test('the permission menu says each choice in one line with Autopilot as a switch; the ring opens Tools on Context, and "…" before a report', async ({
  page,
  uam,
  project,
  model,
}) => {
  const { restore } = await thinker(uam);
  try {
    model.reply('warm the ring', 'Ready.');
    // No context is reported before the first message: "…" names what the panel holds.
    await openHome(page);
    await newThread(page, project);
    await expect(toolsButton(page)).toHaveAccessibleName('Context, usage, style and skills');
    await toolsButton(page).click();
    const tools = page.getByRole('dialog', { name: 'Tools' });
    await expect(tools).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();
    await expect(toolsButton(page)).toBeFocused();

    await send(page, 'warm the ring');
    await expect(conversation(page).getByText('Ready.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(toolsButton(page)).toHaveAccessibleName(/^Context \d+% used\. Usage/);
    await expect(toolsButton(page)).toHaveText(/^\d+%$/);
    await toolsButton(page).click();
    await expect(tools.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();

    await permissionButton(page).click();
    const menu = page.getByRole('menu', { name: /^Permissions:/ });
    await expect(menu.getByRole('menuitemradio').filter({ hasNotText: 'Assisted' })).toHaveText([
      'Safe Asks before risky actions',
      'Allow all Approves by itself, within spending limits; in threads you start, the agent can also work in other projects and start threads',
    ]);
    // It holds the permission and Autopilot, nothing of the model or the context.
    await expect(menu.getByText(/Effort|Context|Usage/)).toHaveCount(0);
    expect((await menu.boundingBox())!.height).toBeLessThan(320);
    const autopilot = menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ });
    await expect(autopilot).toContainText('Keeps working between turns');
    await expect(autopilot).not.toBeChecked();
    await autopilot.click();
    await expect(autopilot).toBeChecked();
    await expect(permissionButton(page)).toHaveAccessibleName('Permissions: Safe · Autopilot');
    await autopilot.click();
    await expect(autopilot).not.toBeChecked();
    await menu.getByRole('menuitemradio', { name: /^Allow all/ }).click();
    await expect(menu).toBeHidden();
    await expect(permissionButton(page)).toHaveAccessibleName('Permissions: Allow all');
  } finally {
    await restore();
  }
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });

  test('the buttons stay on one row with 44px targets at 390 and 320px, Safe is the shield alone, and the effort is chosen in the model menu', async ({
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

      await expect(modelButton(page)).toHaveAccessibleName('Model: Thinker · Low effort');
      await expect(permissionButton(page).getByText('Safe')).toBeHidden();
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await fits(
          attach,
          modelButton(page),
          permissionButton(page),
          toolsButton(page),
          form.getByRole('button', { name: /^Send/ }),
        );
      }
      // A risk keeps its word.
      await uam.api('PATCH', `/api/sessions/${thread}`, { mode: 'yolo' });
      await expect(permissionButton(page).getByText('Allow all')).toBeInViewport({ ratio: 1 });

      // The menu: the effort under the list, by a tap; it stays open.
      await page.setViewportSize({ width: 390, height: 844 });
      await modelButton(page).tap();
      // On a phone it is a sheet with its own heading.
      const models = page.getByRole('menu', { name: 'Model', exact: true });
      const track = models.getByRole('group', { name: 'Effort' });
      await expect(track.getByRole('menuitemradio', { name: 'Low' })).toBeChecked();
      await usable(page, models);
      await track.getByRole('menuitemradio', { name: 'High', exact: true }).tap();
      await expect(track.getByRole('menuitemradio', { name: 'High', exact: true })).toBeChecked();
      await models.getByRole('menuitemradio', { name: 'Thinker', exact: true }).tap();
      await expect(models).toBeHidden();
      await expect(modelButton(page)).toHaveAccessibleName('Model: Thinker · High effort');

      await permissionButton(page).tap();
      await usable(page, page.getByRole('menu', { name: 'Permissions', exact: true }));
      await page.keyboard.press('Escape');

      // While a turn runs with text typed, Stop, Send and its menu are on the row too.
      await send(page, 'keep it running');
      await expect(stop).toBeVisible();
      await page.getByRole('textbox', { name: 'Message' }).fill('and this');
      await fits(
        attach,
        modelButton(page),
        permissionButton(page),
        toolsButton(page),
        stop,
        form.getByRole('button', { name: 'Send now' }),
        more,
      );
      await page.setViewportSize({ width: 320, height: 844 });
      await fits(
        attach,
        modelButton(page),
        permissionButton(page),
        stop,
        form.getByRole('button', { name: 'Send now' }),
        more,
      );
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
    const values = bar.getByRole('button', { name: /^Model, permission/ });
    // Wide, the values stand on the row.
    await expect(reopen).toBeVisible();
    await expect(bar.getByRole('button', { name: /^Model: Mock\./ })).toBeVisible();
    await expect(values).toBeHidden();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(bar.getByRole('button', { name: /^Model: |^Permissions: / })).toHaveCount(0);
      const sends = bar.getByRole('button', { name: 'Send', exact: true });
      for (const b of [reopen, values, toolsButton(page), sends]) await expect(b).toBeInViewport({ ratio: 1 });
      await usable(page, bar);
    }
    await values.tap();
    const shown = page.getByRole('dialog').filter({ hasText: 'This thread is read-only. Reopen it to change them.' });
    await expect(shown).toContainText('ModelMock');
    await expect(shown).toContainText('PermissionsSafe');
    await page.keyboard.press('Escape');
    await expect(shown).toBeHidden();
    await reopen.tap();
    await expect(permissionButton(page)).toBeVisible();
  });
});
