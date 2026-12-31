// A thread that was on screen before stays ready: it comes back at once as it was, and what belonged to that visit only
// (an open menu, a question that asks to be sure) does not. transcript-place.spec.ts has the place in older history,
// composer-switch.spec.ts what is typed at the change.
import type { Page } from '@playwright/test';
import {
  closePanel,
  conversation,
  expect,
  panel,
  send,
  startThread,
  test,
  threadState,
  turnDetails,
  type Model,
  type Project,
} from './harness';
import { offsetOf, settledScrollTop, threadId, topItem } from './transcript-helpers';
import { bash, chain, commitFixtures, startYoloThread } from './workspace-helpers';

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });
/** As Back and Forward do: a press on a row would close a menu by itself. */
async function go(page: Page, id: string) {
  await page.evaluate((to) => (location.hash = `#task=${to}`), id);
  await expect(page.locator(`button[data-key="${id}"]`)).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[data-stale]')).toHaveCount(0);
}

async function another(page: Page, project: Project, model: Model) {
  model.reply('open the other thread', 'The other reply.');
  await startThread(page, project, 'open the other thread');
  await expect(conversation(page).getByText('The other reply.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  return threadId(page);
}

test('the details that were open are open, and another turn goes on under them', async ({ page, project, model }) => {
  chain(model, 'say a word', [[bash('call_word', 'echo a-word-of-the-tool')]], 'It is said.');
  await startYoloThread(page, project, 'say a word');
  await expect(conversation(page).getByText('It is said.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const first = threadId(page);
  const other = await another(page, project, model);

  await go(page, first);
  await turnDetails(page).click();
  const step = conversation(page).getByRole('button', { name: /^Ran echo a-word-of-the-tool/ });
  await step.click();
  const output = conversation(page).getByRole('group', { name: 'output' }).getByText('a-word-of-the-tool');
  await expect(output.first()).toBeVisible();
  const kept = await output.count();

  await go(page, other);
  await go(page, first);
  await expect(turnDetails(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(output).toHaveCount(kept);
  await expect(output.first()).toBeVisible();
  await expect(box(page)).toBeFocused();
  model.reply('go on', 'It went on.');
  await send(page, 'go on');
  await expect(conversation(page).getByText('It went on.')).toBeVisible();
});

// The next version of Nodaic closes it.
test.fixme('a menu that was open is closed', async ({ page, project, model }) => {
  model.reply('open thread A', 'Reply in A.');
  await startThread(page, project, 'open thread A');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const first = threadId(page);
  const other = await another(page, project, model);
  await page.getByRole('button', { name: 'Thread actions', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Thread actions' })).toBeVisible();
  await go(page, first);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await go(page, other);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(box(page)).toBeFocused();
});

test('what another window wrote for it is in the message field', async ({ page, project, model, context }) => {
  model.reply('open thread A', 'Reply in A.');
  await startThread(page, project, 'open thread A');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const first = threadId(page);
  const other = await another(page, project, model);

  const second = await context.newPage();
  await second.goto(page.url());
  await go(second, first);
  await box(second).fill('Written in the other window.');
  await go(second, other);
  await second.close();

  await go(page, first);
  await expect(box(page)).toHaveValue('Written in the other window.');
});

test('its panel is open where it was, and the message field has the focus', async ({ page, project, model }) => {
  commitFixtures(project.dir, { 'notes.txt': 'one\n' });
  chain(model, 'add a line', [[bash('call_add', 'echo two >> notes.txt')]], 'It is added.');
  await startYoloThread(page, project, 'add a line');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const first = threadId(page);
  const other = await another(page, project, model);

  await go(page, first);
  await page.getByRole('button', { name: /^Changes 1 file\b.*Show them$/ }).click();
  await expect(panel(page, 'Changes').getByText('notes.txt').first()).toBeVisible();
  await go(page, other);
  await expect(panel(page, 'Changes')).toHaveCount(0);
  await go(page, first);
  await expect(panel(page, 'Changes').getByText('notes.txt').first()).toBeVisible();
  await expect(box(page)).toBeFocused();
  await closePanel(page);
  await expect(panel(page, 'Changes')).toHaveCount(0);
});

test('the reader is at the same words when the window has another width by then', async ({ page, project, model }) => {
  // Each answer is one paragraph, as the place is kept for a message.
  const said = (n: number) =>
    `answer ${n} ${'with some more words so that its lines break elsewhere '.repeat(14)}`.trim();
  for (let n = 1; n <= 8; n++) model.reply(`question ${n}.`, said(n), { chunkSize: 8000 });
  await startThread(page, project, 'question 1.');
  for (let n = 1; n <= 8; n++) {
    if (n > 1) await send(page, `question ${n}.`);
    await expect(conversation(page).getByText(said(n), { exact: true })).toBeAttached();
    await expect(threadState(page, 'Finished')).toBeVisible();
  }
  const first = threadId(page);
  const other = await another(page, project, model);

  await go(page, first);
  await conversation(page).hover({ position: { x: 8, y: 200 } });
  await page.mouse.wheel(0, -700);
  await settledScrollTop(page);
  const place = await topItem(page);
  await go(page, other);
  await page.setViewportSize({ width: 1000, height: 720 });
  await go(page, first);
  await expect
    .poll(async () => Math.abs(((await offsetOf(page, place.text)) ?? Infinity) - place.offset))
    .toBeLessThanOrEqual(4);
});
