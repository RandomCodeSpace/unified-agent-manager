// The work column at the right of the conversation (docs/guide/conversation.md, "Work column").
import path from 'node:path';
import type { Page } from '@playwright/test';
import { script } from './activity-helpers';
import {
  conversation,
  expect,
  newThread,
  pageTodo,
  send,
  startThread,
  test,
  threadState,
  todosPage,
  type Model,
  type Project,
  closePanel,
} from './harness';
import { bring, offsetOf, yolo } from './transcript-helpers';

test('in a window with no place for the work column, its button in the header opens the work over the page', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  model.reply('only talk', 'Nothing to change.');
  model.toolRound(
    'write one note',
    [{ id: 'call_a', name: 'create', arguments: { path: path.join(workdir, 'a.txt'), file_text: 'a\n' } }],
    'Wrote the note.',
  );
  await startThread(page, project, 'only talk');
  await yolo(page, uam.api);
  await send(page, 'write one note');
  await expect(conversation(page).getByText('Wrote the note.')).toBeVisible();
  for (const width of [1000, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const toggle = page.getByRole('button', { name: 'Work column' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    const work = page.getByRole('dialog');
    await expect(work.getByRole('region', { name: 'Changes' })).toBeVisible();
    await closePanel(page);
    await expect(work).toHaveCount(0);
  }
});

test('the work column comes with the first change; its header button closes it for this browser, and brings it back', async ({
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
  await expect.poll(widthOf).toBeLessThan(whole);

  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(column).toBeHidden();
  await expect.poll(widthOf).toBe(whole);
  // The browser keeps the choice; also the one to open it, where the press comes before the changes are read.
  let read = () => {};
  const until = new Promise<void>((resolve) => (read = resolve));
  await page.route(/\/changes\?/, async (route) => {
    await until;
    await route.continue();
  });
  await page.reload();
  await expect(conv.getByText('Wrote both notes.')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(column).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  read();
  await expect(changes).toBeVisible();

  // A file opens its change in the column's place; closing it brings the column back.
  await changes.getByRole('button', { name: /^b\.txt/ }).click();
  const panel = page.getByRole('complementary', { name: 'Changes', exact: true });
  await expect(panel.getByRole('group', { name: 'b.txt', exact: true })).toBeVisible();
  await expect(conv.getByText('Wrote both notes.')).toBeVisible();
  await closePanel(page);
  await expect(panel).toHaveCount(0);
  await expect(changes).toBeVisible();

  // In a narrow window the work lies over the right of the conversation, as wide as in a large one; on a phone it is a page.
  const sheet = page.getByRole('dialog', { name: 'Work' });
  const sheetBox = () => page.locator('[data-work] .nd-workspace-panel').boundingBox();
  for (const [width, drawn] of [
    [950, 440],
    [600, 440],
    [390, 390],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await toggle.click();
    await expect.poll(async () => Math.round((await sheetBox())!.width)).toBe(drawn);
    const box = (await sheetBox())!;
    expect(Math.round(box.x + box.width)).toBe(width);
    if (width > 390) await page.keyboard.press('Escape');
  }
  // It gives way to what a row opens.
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
    `Index finished.\n\n${long}\n\nThat is the index.`,
  ]);
  await startThread(page, project, 'plan the site');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'finish the index');
  // The end of the reply: its start can be too far above the view to be in the page.
  await expect(conversation(page).getByText('That is the index.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
}

test('the page Todos stays with its thread, and the title of a message goes to its turn', async ({
  page,
  project,
  model,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  model.reply('something else', 'Another thread.');
  await twoLists(page, project, model);
  const url = page.url();
  const todos = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Todos' });
  await todos.getByRole('button', { name: /^Earlier turns/ }).click();
  // Every row stands once, below the message that added it, as it is now.
  const group = todosPage(page).getByRole('region', { name: '“plan the site”' });
  await expect(group.getByRole('listitem')).toHaveCount(4);
  for (const [title, state] of [
    ['Read the brief', 'Done'],
    ['Build the index page', 'Done'],
    ['Publish the site', 'Waiting'],
    ['Build the about page', 'Not started'],
  ])
    await expect(pageTodo(page, title)).toHaveAccessibleName(new RegExp(`^${state} ${title}\\b`));
  await expect(todosPage(page).getByRole('region', { name: '“finish the index”' })).toHaveCount(0);

  // Another Thread shows its own Work; the title of the message brings its turn into view.
  await startThreadBeside(page, project);
  await expect(todosPage(page)).toHaveCount(0);
  await page.evaluate((to) => {
    window.location.hash = to;
  }, new URL(url).hash);
  await expect(conversation(page).getByText('That is the index.')).toBeAttached();
  if (!(await todosPage(page).isVisible())) await todos.getByRole('button', { name: /^Earlier turns/ }).click();
  await expect(conversation(page).getByText('Planned.')).not.toBeInViewport();
  await todosPage(page)
    .getByRole('button', { name: /^“plan the site”.*Go to the message$/ })
    .click();
  await expect.poll(async () => (await offsetOf(page, 'Planned.')) ?? 1000).toBeLessThan(80);
  expect(await offsetOf(page, 'Planned.')).toBeGreaterThanOrEqual(0);
});

/** Starts another Thread without a reload of the page. */
async function startThreadBeside(page: Page, project: Project) {
  await newThread(page, project);
  await send(page, 'something else');
  await expect(conversation(page).getByText('Another thread.')).toBeVisible();
}

test("a turn's details link to its todos: the hidden column opens with the page Todos and hides again, on a phone the page is a sheet", async ({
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
  // The line of the first turn stands over the second message. Only what is near the view is in the page.
  const second = conversation(page).getByText('finish the index', { exact: true });
  await bring(page, second);
  const details = conversation(page).locator('.nd-talk-open').first();
  await details.click();
  await expect(link).toHaveText('Todos 1 of 4');
  await link.click();
  const group = todosPage(page).getByRole('region', { name: '“plan the site”' });
  await expect(group).toBeInViewport();
  // Escape goes back to what opened it, and the column is hidden again.
  await page.keyboard.press('Escape');
  await expect(column).toBeHidden();
  await expect(link).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(column).toHaveCount(0);
  await link.click();
  await expect(group).toBeInViewport();
  // The title of the message leads to the conversation: the sheet makes way.
  await group.getByRole('button', { name: /^“plan the site”.*Go to the message$/ }).click();
  await expect(todosPage(page)).toHaveCount(0);
  await expect(conversation(page).getByText('Planned.')).toBeInViewport();
});
