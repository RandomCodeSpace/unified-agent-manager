// The work column at the right of the conversation (docs/guide/conversation.md, "Work column").
import path from 'node:path';
import type { Page } from '@playwright/test';
import { script } from './activity-helpers';
import {
  conversation,
  expect,
  newThread,
  send,
  startThread,
  test,
  threadState,
  type Model,
  type Project,
} from './harness';
import { offsetOf, yolo } from './transcript-helpers';

test('the work column comes with the first change; its header button closes it for this browser, and the count line brings it back', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  model.reply('only talk', 'Nothing to change.');
  model.toolRound(
    'write the notes',
    [
      { id: 'call_a', name: 'create', arguments: { path: path.join(workdir, 'a.txt'), file_text: 'a\n' } },
      { id: 'call_b', name: 'create', arguments: { path: path.join(workdir, 'b.txt'), file_text: 'b\nb\n' } },
    ],
    'Wrote both notes.',
  );
  const column = page.getByRole('complementary', { name: 'Work' });
  const count = page.getByRole('button', { name: '2 files, +3. Show them' });
  const toggle = page.getByRole('button', { name: 'Work column' });
  const conv = conversation(page);
  const widthOf = async () => Math.round((await conv.boundingBox())!.width);

  // Words alone: the conversation has the whole pane, and nothing offers an empty column.
  await startThread(page, project, 'only talk');
  await yolo(page, uam.api);
  await expect(conv.getByText('Nothing to change.')).toBeVisible();
  await expect(column).toHaveCount(0);
  const whole = await widthOf();

  await send(page, 'write the notes');
  await expect(conv.getByText('Wrote both notes.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const changes = column.getByRole('region', { name: 'Changes' });
  const files = changes.getByRole('listitem');
  await expect(files).toHaveCount(2);
  for (const [index, name] of ['a.txt', 'b.txt'].entries()) {
    const row = files.nth(index).getByRole('button');
    await expect(row).toHaveAccessibleName(`${name} +${index + 1}`);
    await expect(row.getByText(`+${index + 1}`, { exact: true })).toBeVisible();
  }
  await expect(count).toHaveCount(0);
  await expect.poll(widthOf).toBeLessThan(whole);

  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(column).toBeHidden();
  await expect(count).toBeVisible();
  await expect.poll(widthOf).toBe(whole);
  // The browser keeps the choice.
  await page.reload();
  await expect(count).toBeVisible();
  await expect(column).toBeHidden();

  await count.click();
  await expect(changes).toBeVisible();
  await expect(count).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // A file opens its change in the column's place; closing it brings the column back.
  await changes.getByRole('button', { name: /^b\.txt/ }).click();
  const panel = page.getByRole('complementary', { name: 'Changes', exact: true });
  await expect(panel.getByRole('region', { name: 'b.txt', exact: true })).toBeVisible();
  await expect(conv.getByText('Wrote both notes.')).toBeVisible();
  await page.getByRole('button', { name: 'Close changes' }).click();
  await expect(panel).toHaveCount(0);
  await expect(changes).toBeVisible();

  // On a narrow window the column is a sheet, which gives way to what a row opens.
  await page.setViewportSize({ width: 390, height: 844 });
  await count.click();
  const sheet = page.getByRole('dialog', { name: 'Work' });
  await sheet.getByRole('button', { name: /^b\.txt/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Changes', exact: true })).toBeVisible();
});

const sql = (id: string, query: string) => [{ id, name: 'sql', arguments: { description: 'Update todos', query } }];

/** A Thread whose first turn wrote a list of four rows, one blocked, and whose second finished one of them. */
async function twoLists(page: Page, project: Project, model: Model) {
  const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');
  script(model, { userMessage: 'plan the site' }, [
    sql(
      'call_plan',
      "INSERT INTO todos (id, title, description, status) VALUES ('a','Read the brief','','done'),('b','Build the index page','','in_progress'),('c','Build the about page','','pending'),('d','Publish the site','No token on this machine','blocked');",
    ),
    `Planned.\n\n${long}`,
  ]);
  script(model, { userMessage: 'finish the index' }, [
    sql('call_index', "UPDATE todos SET status='done' WHERE id='b';"),
    `Index finished.\n\n${long}`,
  ]);
  await startThread(page, project, 'plan the site');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'finish the index');
  await expect(conversation(page).getByText('Index finished.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
}
const turnRow = (page: Page, prompt: string) =>
  page.getByRole('button', { name: new RegExp(`^(Turn at .*, “${prompt}”|“${prompt}”, turn at .*): `) });

test('an earlier turn unfolds its todos in the column, one at a time and for as long as the page lives; its title goes to the turn', async ({
  page,
  project,
  model,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  model.reply('something else', 'Another thread.');
  await twoLists(page, project, model);
  const url = page.url();
  const todos = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Todos' });
  const kept = todos.getByRole('list', { name: 'Todos as this turn left them' });
  await todos.getByRole('button', { name: /^Earlier turns/ }).click();
  await expect(turnRow(page, 'plan the site')).toHaveText('“plan the site” 1 of 4');
  await turnRow(page, 'plan the site').click();
  await expect(kept.getByRole('listitem')).toHaveText([
    /^1 done/,
    /^\s*Read the brief/,
    /^\s*Publish the site\s+No token on this machine/,
    /^\s*Build the index page\s+Not finished when the turn ended/,
    /^\s*Build the about page/,
  ]);
  for (const [title, state] of [
    ['Read the brief', 'Done'],
    ['Publish the site', 'Waiting'],
    ['Build the index page', 'Not started'],
    ['Build the about page', 'Not started'],
  ])
    await expect(
      kept.getByRole('listitem').filter({ hasText: title }).getByRole('img', { name: state, exact: true }),
    ).toHaveCount(1);
  await expect(todos.getByText('Changed in this turn')).toHaveCount(0);

  // The second turn changed one row of the four.
  await turnRow(page, 'finish the index').click();
  await expect(turnRow(page, 'plan the site')).toHaveAttribute('aria-expanded', 'false');
  await expect(kept.getByRole('listitem')).toHaveText([/^1 done/, /^\s*Build the index page/]);
  await expect(todos.getByText('Changed in this turn')).toBeVisible();

  // Another Thread and back: the turn is still unfolded.
  await turnRow(page, 'plan the site').click();
  await startThreadBeside(page, project);
  await page.evaluate((to) => {
    window.location.hash = to;
  }, new URL(url).hash);
  await expect(kept.getByRole('listitem')).toHaveCount(5);

  // Its title brings the turn into view: its reply starts just under the top.
  await expect(conversation(page).getByText('Planned.')).not.toBeInViewport();
  await todos.getByRole('button', { name: 'Go to the turn “plan the site”' }).click();
  await expect.poll(async () => Math.round((await offsetOf(page, 'Planned.')) ?? -1)).toBe(16);
});

/** Starts another Thread without a reload of the page. */
async function startThreadBeside(page: Page, project: Project) {
  await newThread(page, project);
  await send(page, 'something else');
  await expect(conversation(page).getByText('Another thread.')).toBeVisible();
}

test("a turn's details link to its todos: the closed column opens with the turn unfolded, on a phone the sheet does", async ({
  page,
  project,
  model,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await twoLists(page, project, model);
  const column = page.getByRole('complementary', { name: 'Work' });
  const link = page.getByRole('button', { name: 'Todos 1 of 4 done in this turn. Show them' });
  await page.getByRole('button', { name: 'Work column' }).click();
  await expect(column).toBeHidden();
  const details = conversation(page)
    .getByRole('button', { name: /this turn's details$/ })
    .first();
  await details.click();
  await expect(link).toHaveText('Todos 1 of 4');
  await link.click();
  await expect(turnRow(page, 'plan the site')).toHaveAttribute('aria-expanded', 'true');
  await expect(turnRow(page, 'plan the site')).toBeFocused();
  await expect(column.getByText('No token on this machine')).toHaveCount(2);

  // The last turn's link unfolds what that turn changed.
  await conversation(page)
    .getByRole('button', { name: /this turn's details$/ })
    .last()
    .click();
  await page.getByRole('button', { name: 'Todos 1 of 1 done in this turn. Show them' }).click();
  await expect(turnRow(page, 'finish the index')).toBeFocused();
  await expect(turnRow(page, 'plan the site')).toHaveAttribute('aria-expanded', 'false');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(column).toHaveCount(0);
  await link.click();
  const sheet = page.getByRole('dialog', { name: 'Work' });
  await expect(turnRow(page, 'plan the site')).toBeFocused();
  await expect(turnRow(page, 'plan the site')).toBeInViewport({ ratio: 1 });
  // The turn's title leads to the conversation: the sheet makes way.
  await sheet.getByRole('button', { name: 'Go to the turn “plan the site”' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(conversation(page).getByText('Planned.')).toBeInViewport();
});
