// A thread that was on screen before stays ready: it comes back at once as it was, and what belonged to that visit only
// (an open menu, a question that asks to be sure) does not. transcript-place.spec.ts has the place in older history,
// composer-switch.spec.ts what is typed at the change.
import type { Locator, Page } from '@playwright/test';
import {
  askArgs,
  closePanel,
  conversation,
  expect,
  panel,
  request,
  send,
  startThread,
  stepCalled,
  openStep,
  test,
  threadState,
  turnDetails,
  type Model,
  type Project,
} from './harness';
import { offsetOf, settledScrollTop, threadId, topItem } from './transcript-helpers';
import { bash, chain, commitFixtures, startYoloThread } from './workspace-helpers';

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });
/** As Back and Forward do: a press on a row would close a menu by itself. Home stays below a thread, with the same rows. */
async function go(page: Page, id: string, reply?: string) {
  await page.evaluate((to) => (location.hash = `#task=${to}`), id);
  // With a wide panel the sidebar folds to a rail. The open thread still has its own reply.
  if (reply) await expect(conversation(page).getByText(reply, { exact: true })).toBeVisible();
  else await expect(page.locator(`button[data-key="${id}"][aria-current="true"]`)).toBeAttached();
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
  const step = stepCalled(page, /^Ran\s*echo a-word-of-the-tool/);
  await openStep(step);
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

test('a menu that was open is closed', async ({ page, project, model }) => {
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

test('a request has what was picked and typed for it', async ({ page, project, model }) => {
  const requestedSchema = {
    properties: {
      size: {
        type: 'string',
        title: 'Which size?',
        oneOf: ['Small', 'Large'].map((title) => ({ const: title, title })),
      },
      note: { type: 'string', title: 'What else?' },
    },
  };
  const ask = { id: 'call_form', name: 'ask_user', arguments: { message: 'Two things are open.', requestedSchema } };
  model.toolRound('ask for a size', [ask], 'It is noted.');
  await startThread(page, project, 'ask for a size');
  const form = request(page, /^Question/);
  await form.getByRole('radio', { name: 'Large' }).check();
  await form.getByRole('textbox', { name: 'What else?' }).fill('With a red edge.');
  const first = threadId(page);
  const other = await another(page, project, model);
  await expect(form).toHaveCount(0);

  await go(page, first);
  await expect(form.getByRole('radio', { name: 'Large' })).toBeChecked();
  await expect(form.getByRole('textbox', { name: 'What else?' })).toHaveValue('With a red edge.');
  // Its first field has the focus, as the message field has it otherwise.
  await expect(form.getByRole('textbox', { name: 'What else?' })).toBeFocused();
  // Kept in the page too, and not only for the first way back.
  await form.getByRole('textbox', { name: 'What else?' }).fill('With a blue edge.');
  await go(page, other);
  await go(page, first);
  await expect(form.getByRole('textbox', { name: 'What else?' })).toHaveValue('With a blue edge.');
  await expect(form.getByRole('radio', { name: 'Large' })).toBeChecked();
  await form.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('It is noted.')).toBeVisible();
});

test('a request that was answered in another window is gone, and the next one is there', async ({
  page,
  project,
  model,
  context,
}) => {
  const ask = (id: string, question: string) => ({
    id,
    name: 'ask_user',
    arguments: askArgs(question, ['Yes', 'No']),
  });
  chain(
    model,
    'ask two times',
    [
      [ask('call_one', 'The first one is ready. Is it right?')],
      [ask('call_two', 'The second one is ready. Is that one right?')],
    ],
    'Both are right.',
  );
  await startThread(page, project, 'ask two times');
  const one = request(page, 'Question: Is it right?');
  const two = request(page, 'Question: Is that one right?');
  await one.getByRole('textbox').fill('Not yet');
  const first = threadId(page);
  const other = await another(page, project, model);

  const second = await context.newPage();
  await second.goto(page.url());
  await go(second, first);
  const answer = async (form: (page: Page) => Locator) => {
    // A choice that came where the pointer pressed last takes no click for a moment (lib/pressGuard): the pointer moves
    // away first, as the hand of a person who comes back to this window does.
    await second.mouse.move(0, 0);
    await form(second).getByRole('button', { name: 'Yes' }).click();
    await expect(form(second)).toHaveCount(0);
  };
  await answer((at) => request(at, 'Question: Is it right?'));
  await expect(request(second, 'Question: Is that one right?')).toBeVisible();

  await go(page, first);
  await expect(two).toBeVisible();
  await expect(one).toHaveCount(0);
  // Its field is empty: what was typed was for the one before.
  await expect(two.getByRole('textbox')).toHaveValue('');
  await expect(two.getByRole('textbox')).toBeFocused();

  await go(page, other);
  await answer((at) => request(at, 'Question: Is that one right?'));
  await expect(conversation(second).getByText('Both are right.')).toBeVisible();
  await go(page, first);
  await expect(two).toHaveCount(0);
  await expect(conversation(page).getByText('Both are right.')).toBeVisible();
  await expect(box(page)).toHaveValue('');
  await expect(box(page)).toBeFocused();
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
  await go(page, first, 'It is added.');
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
