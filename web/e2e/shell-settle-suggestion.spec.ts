import { savedThreads, writeThreads } from './state';
import type { Locator } from '@playwright/test';
import path from 'node:path';
import {
  switchTarget,
  conversation,
  expect,
  newThread,
  openHome,
  send,
  test,
  threadState,
  rowName,
  freshPointer,
  settleOf,
  threadList,
} from './harness';
import { ownService } from './shell-helpers';
import { openSettings } from './settings-helpers';

const REASON = 'The work you asked for looks finished, and nothing waits on you.';

/** A row's Settle is its icon in the state's place; its tip has the word. */
async function expectRowSettle(action: Locator) {
  await action.hover();
  await expect(action).toHaveText('');
  await expect(action).toHaveAttribute('data-variant', 'quiet');
  await expect(action.locator(`svg.lucide-check-check`)).toBeVisible();
  await expect(action).toHaveAttribute('title', 'Settle');
}

// The pack runs signed out, so no decision model judges a turn: the verdict it would leave is written into the
// stored state while the service is down. What is under test is everything after the verdict.
test('a stored "done" verdict marks the Thread Can settle after a restart; a new turn clears it and the row\'s Settle settles it', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model.title('write the first note', 'First note');
  model.reply('write the first note', 'The first note is written.');
  model.title('write the second note', 'Second note');
  model.reply('write the second note', 'The second note is written.');
  model.reply('add one more line', 'Added the line.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const rows = page.getByRole('list', { name: 'Unsettled threads' });
    await openHome(page);
    for (const [prompt, reply] of [
      ['write the first note', 'The first note is written.'],
      ['write the second note', 'The second note is written.'],
    ]) {
      await newThread(page, own.project);
      await send(page, prompt);
      await expect(conversation(page).getByText(reply)).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
    }
    // Without a decision model nothing is asked and nothing is marked.
    await expect(
      rows.getByRole('button', { name: rowName({ title: '(First|Second) note', state: 'Finished' }) }),
    ).toHaveCount(2);
    await expect(rows.getByRole('button', { name: /Can settle/ })).toHaveCount(0);

    await own.restart(() => {
      const config = path.join(own.root, 'config');
      const state = savedThreads(config) as { sessions: Record<string, { web: object }> };
      for (const record of Object.values(state.sessions))
        Object.assign(record.web, { settle_verdict: { item_id: 'seeded', choice: 'done', score: 0.97 } });
      writeThreads(config, state);
    });
    const first = rows.getByRole('button', { name: rowName({ title: 'First note', state: 'Can settle' }) });
    const second = rows.getByRole('button', { name: rowName({ title: 'Second note', state: 'Can settle' }) });
    await expect(first).toBeVisible({ timeout: 30_000 });
    await expect(second).toBeVisible();
    // A line above Settled counts them; a press shows only them; on Home the news have their Settle.
    const ready = page.getByRole('button', { name: '2 can settle', exact: true });
    await ready.click();
    await page.getByRole('group', { name: 'Show only' }).getByRole('button', { name: 'Home' }).click();
    await expect(threadList(page).getByRole('heading', { level: 1, name: '2 can settle' })).toBeVisible();
    await expect(first).toContainText(REASON);
    for (const name of ['First note', 'Second note'])
      await expect(
        page
          .getByRole('region', { name: 'Can settle' })
          .getByRole('listitem')
          .filter({ has: page.getByRole('button', { name, exact: true }) })
          .getByRole('button', { name: 'Settle', exact: true }),
      ).toBeVisible();
    await ready.click();
    await rows.getByRole('button', { name: rowName({ title: 'Second note' }) }).click();
    // The open Thread says it once, in its header's state.
    await expect(threadState(page, 'Can settle')).toBeVisible();
    await first.hover();
    await expect(page.getByRole('tooltip')).toContainText(`Can settle: ${REASON}`);

    // A new turn clears the open Thread's verdict; the other Thread keeps its own.
    await send(page, 'add one more line');
    await expect(conversation(page).getByText('Added the line.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(
      rows.getByRole('button', { name: rowName({ title: 'Second note', state: 'Finished' }) }),
    ).toBeVisible();
    await expect(second).toHaveCount(0);
    await expect(first).toBeVisible();

    // A row that is not suggested has the same Settle.
    const plainSettle = await settleOf(
      rows.getByRole('button', { name: rowName({ title: 'Second note', state: 'Finished' }) }),
    );
    await expectRowSettle(plainSettle);
    const suggestedSettle = await settleOf(first);
    await expectRowSettle(suggestedSettle);

    // Acting on it is the row's existing Settle.
    await suggestedSettle.click();
    // Its place says so, with Undo, until some time after the pointer has left the list.
    await expect(rows.getByRole('button', { name: /^Undo/ })).toBeVisible();
    await freshPointer(page);
    await expect(rows.getByRole('button', { name: /First note/ })).toHaveCount(0);
    await expect(rows.getByRole('button', { name: rowName({ title: 'Second note', state: 'Finished' }) })).toHaveCount(
      1,
    );
  } finally {
    await own.stop();
  }
});

// Signed out there is no decision model, so both checks are refused with the reason shown; the seeded check's
// result is what the state in the header reports. The interval sits under Suggest settling and is kept.
test("the logo's menu and the state in the header start the settle check, which a thread can be left out of, Settings keeps its interval, and a routine's Thread is flagged", async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model.title('write the note', 'The note');
  model.reply('write the note', 'The note is written.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const rows = page.getByRole('list', { name: 'Unsettled threads' });
    await openHome(page);
    await newThread(page, own.project);
    await send(page, 'write the note');
    await expect(conversation(page).getByText('The note is written.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();

    // The logo's hidden menu.
    await page.locator('#sidebar-hide').filter({ visible: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Suggest auto settle' }).click();
    await expect(page.getByText(/^Could not suggest auto settle:/)).toBeVisible();

    // The title is generated separately from the reply. Let it arrive before stopping the service.
    await expect(rows.getByRole('button', { name: rowName({ title: 'The note', state: 'Finished' }) })).toBeVisible();
    await own.restart(() => {
      const config = path.join(own.root, 'config');
      const state = savedThreads(config) as { sessions: Record<string, { web: object }> };
      const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
      for (const record of Object.values(state.sessions))
        Object.assign(record.web, {
          settle_verdict: { item_id: 'seeded', choice: 'asks', score: 0.9, at },
          routine_id: 'seeded-routine',
        });
      writeThreads(config, state);
    });
    const row = rows.getByRole('button', { name: /^The note .*Started by a routine/ });
    await expect(row).toBeVisible({ timeout: 30_000 });
    // A row that comes under a still pointer shows no tip.
    await freshPointer(page);
    await row.hover();
    await expect(page.getByRole('tooltip')).toContainText('Started by a routine');

    // The menu in the header shows the last result; its check is refused without a decision model.
    await row.click();
    const main = page.getByRole('main');
    const open = async () => {
      await main.getByRole('button', { name: 'Thread actions' }).click();
      await page.getByRole('menuitem', { name: 'Check for settling' }).click();
    };
    await open();
    const check = page.getByRole('menuitem', { name: /^Check now/ });
    await expect(check).toContainText('Last check: asks you something · 2h ago');
    await check.click();
    await expect(page.getByText(/^Could not check the thread:/)).toBeVisible();
    // Out of the check, and in it again.
    await open();
    await page.getByRole('menuitem', { name: 'Stop suggesting' }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(async () => {
      await main.getByRole('button', { name: 'Thread actions' }).click();
      await page.getByRole('menuitem', { name: 'Suggest settling' }).click({ timeout: 2000 });
    }).toPass();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await open();
    await expect(check).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    // The interval: under the switch, kept across a reload, gone with the switch.
    await openSettings(page, 'Conversation');
    const every = page.getByRole('radiogroup', { name: 'Check finished threads every' });
    await expect(every.getByRole('radio')).toHaveCount(4);
    await expect(every.getByRole('radio', { name: '15 min' })).toBeChecked();
    const halfHour = every.getByRole('radio', { name: '30 min' });
    await halfHour.click();
    await expect(halfHour).toBeChecked();
    await page.reload();
    await openSettings(page, 'Conversation');
    await expect(halfHour).toBeChecked();
    await switchTarget(page.getByRole('switch', { name: 'Suggest settling' })).click();
    await expect(every).toHaveCount(0);
  } finally {
    await own.stop();
  }
});
