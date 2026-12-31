import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  newThread,
  send,
  startThread,
  test,
  threadState,
  type Project,
  rowName,
  freshPointer,
} from './harness';
import { git, startWorktreeThread, worktrees } from './workspace-helpers';
import type { Page } from '@playwright/test';

const unsettled = (page: Page) => page.getByRole('list', { name: 'Unsettled threads' });
/** The sidebar row of the Thread titled `title`: its name is "<project> <state> <title> <time>". */
const row = (page: Page, project: Project, title: string, state?: string) =>
  unsettled(page).getByRole('button', { name: rowName({ title, project: project.name, state }) });
/** The open Thread's compact row under the Settled shelf (pinned below it while the shelf is closed). */
const settledRow = (page: Page, project: Project, title: string) =>
  page
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: new RegExp(`^${project.name}, ${title}`) });
const menu = async (page: Page) => {
  await page.getByRole('main').getByRole('button', { name: 'Thread actions' }).click();
  return page.getByRole('menu');
};

test('the sidebar row follows the turn through a permission request, and Settle and Archive wait for it', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.title('make the held file', 'Held thread');
  model.toolRound(
    'make the held file',
    [{ id: 'call_held', name: 'create', arguments: { path: path.join(workdir, 'held.txt'), file_text: 'held\n' } }],
    'Held file made.',
  );
  await startThread(page, project, 'make the held file');
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await expect(row(page, project, 'Held thread', 'Needs permission')).toBeVisible();

  const items = await menu(page);
  // Two words at Settle's end say what comes first; the whole reason is for a resting pointer and a screen reader.
  for (const name of ['Settle answer first', 'Archive']) {
    const item = items.getByRole('menuitem', { name, exact: true });
    await expect(item).toHaveAttribute('aria-disabled', 'true');
    await expect(item).toHaveAccessibleDescription('To settle or archive this thread, answer what waits for you.');
    await expect(item).toHaveAttribute('title', 'To settle or archive this thread, answer what waits for you.');
  }
  await page.keyboard.press('Escape');
  await expect(items).toBeHidden();
  await expect(page.getByRole('button', { name: 'Settle Held thread' })).toHaveCount(0);

  await conversation(page).getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Held file made.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(row(page, project, 'Held thread', 'Finished')).toBeVisible();
});

test("Settle with the Thread's own unsaved file asks once beside the row; Settle anyway keeps the file", async ({
  page,
  project,
  model,
  workdir,
}) => {
  const file = path.join(workdir, 'notes.txt');
  model.title('write the notes file', 'Notes thread');
  model.toolRound(
    'write the notes file',
    [{ id: 'call_notes', name: 'create', arguments: { path: file, file_text: 'x\n' } }],
    'Notes created.',
  );
  await startThread(page, project, 'write the notes file');
  await conversation(page).getByRole('button', { name: 'Allow once' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const own = row(page, project, 'Notes thread', 'Finished');
  await own.hover();
  await expect(page.getByRole('tooltip')).toContainText('1 file changed');
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toBeHidden();

  const guard = page.getByRole('alertdialog', { name: 'Settle with unsaved work?' });
  const settle = page.getByRole('button', { name: 'Settle Notes thread' });
  // The open popover makes the sidebar inert, so the row is measured first.
  const at = await own.boundingBox();
  await own.hover();
  await settle.click();
  await expect(guard).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(1);
  await expect(guard.getByRole('list', { name: 'Not committed' })).toHaveText('notes.txt');
  await expect(guard.getByRole('button', { name: 'Open Changes' })).toBeVisible();
  const box = await guard.boundingBox();
  expect(box!.y).toBeLessThanOrEqual(at!.y + at!.height + 24);
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(at!.y - 24);

  await guard.getByRole('button', { name: 'Cancel' }).click();
  await expect(guard).toBeHidden();
  await expect(own).toBeVisible();

  await own.hover();
  await settle.click();
  await guard.getByRole('button', { name: 'Settle anyway' }).click();
  await expect(guard).toBeHidden();
  await expect(unsettled(page).getByRole('button', { name: rowName({ title: 'Notes thread' }) })).toHaveCount(0);
  await expect(settledRow(page, project, 'Notes thread')).toBeVisible();
  expect(fs.readFileSync(file, 'utf8')).toBe('x\n');
});

test("Archive counts only the Thread's own files in a shared folder", async ({ page, project, model, workdir }) => {
  fs.writeFileSync(path.join(workdir, 'mine.txt'), 'by hand\n');
  model.title('quiet thread here', 'Quiet thread').reply('quiet thread here', 'Nothing to change.');
  model.title('write the b file', 'Writer thread');
  model.toolRound(
    'write the b file',
    [{ id: 'call_b', name: 'create', arguments: { path: path.join(workdir, 'b.txt'), file_text: 'b\n' } }],
    'B written.',
  );
  const quiet = await startThread(page, project, 'quiet thread here');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await newThread(page, project);
  await send(page, 'write the b file');
  await conversation(page).getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('B written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const writer = page.url();

  await page.goto(quiet);
  await expect(page.getByRole('heading', { level: 1, name: 'Quiet thread' })).toBeVisible();
  await (await menu(page)).getByRole('menuitem', { name: 'Archive' }).click();
  await expect(unsettled(page).getByRole('button', { name: rowName({ title: 'Quiet thread' }) })).toHaveCount(0);

  await page.goto(writer);
  await expect(page.getByRole('heading', { level: 1, name: 'Writer thread' })).toBeVisible();
  await (await menu(page)).getByRole('menuitem', { name: 'Archive' }).click();
  const guard = page.getByRole('alertdialog', { name: 'Archive with unsaved work?' });
  await expect(guard.getByRole('list', { name: 'Not committed' })).toHaveText('b.txt');
  await guard.getByRole('button', { name: 'Archive anyway' }).click();
  await expect(guard).toBeHidden();
  await expect(unsettled(page).getByRole('button', { name: rowName({ title: 'Writer thread' }) })).toHaveCount(0);
  expect(fs.existsSync(path.join(workdir, 'mine.txt')) && fs.existsSync(path.join(workdir, 'b.txt'))).toBe(true);
});

test('a clean Thread settles without asking, and a message reopens it in the same conversation', async ({
  page,
  project,
  model,
}) => {
  model.title('remember the word kumquat', 'Kumquat thread').reply('remember the word kumquat', 'Noted the word.');
  model.reply('which word did I give', 'kumquat it was');
  await startThread(page, project, 'remember the word kumquat');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const own = row(page, project, 'Kumquat thread', 'Finished');
  await own.hover();
  await page.getByRole('button', { name: 'Settle Kumquat thread' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(own).toHaveCount(0);
  await expect(settledRow(page, project, 'Kumquat thread')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible();

  await send(page, 'which word did I give');
  await expect(conversation(page).getByText('kumquat it was')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(own).toBeVisible();
  const second = model.served().find((s) => s.fixture === 'reply which word did I give')!.request;
  expect(
    second.messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes('remember the word kumquat')),
  ).toBe(true);
});

test('a message with a file to a settled Thread without its worktree and branch is refused; once the branch is back, Send goes', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  model.reply('branch the notes', 'On a branch.').reply('read the notes', 'I read them.');
  const tree = await startWorktreeThread(page, project, 'branch the notes');
  await expect(threadState(page, 'Finished')).toBeVisible();
  fs.writeFileSync(path.join(tree.path, 'notes.md'), 'only on the branch\n');
  git(tree.path, 'add', '.');
  git(tree.path, 'commit', '-q', '-m', 'notes');
  const id = page.url().split('#task=')[1];
  await uam.api('POST', `/api/sessions/${id}/settle`, { force: true });
  const reopen = page.getByRole('button', { name: 'Reopen', exact: true });
  await expect(reopen).toBeVisible();
  await expect.poll(() => worktrees(workdir).length).toBe(0);

  // The list reads the branch: the folder is gone, and the Project has no such file.
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.fill('read the notes ');
  await box.pressSequentially('@notes');
  await page.getByRole('option', { name: /notes\.md$/ }).click();
  const tip = git(workdir, 'rev-parse', tree.branch);
  git(workdir, 'branch', '-D', tree.branch);
  await box.press('Enter');
  await expect(page.getByText(/could not restore this thread's worktree: branch .* is gone/i)).toBeVisible();
  await expect(reopen).toBeVisible();
  await expect(box).toHaveValue(/read the notes/);
  expect(worktrees(workdir)).toEqual([]);

  git(workdir, 'branch', tree.branch, tip);
  await box.press('Enter');
  await expect(conversation(page).getByText('I read them.')).toBeVisible();
  await expect(reopen).toHaveCount(0);
  await expect(box).toHaveValue('');
  expect(fs.readFileSync(path.join(tree.path, 'notes.md'), 'utf8')).toBe('only on the branch\n');
});

test('an archived Thread is found in Settings, unarchives as Finished without a turn, and Delete removes it', async ({
  page,
  project,
  model,
}) => {
  model.title('zeta archive prompt', 'Zeta thread').reply('zeta archive prompt', 'Zeta reply.');
  const url = await startThread(page, project, 'zeta archive prompt');
  const id = url.split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  const archive = async () => {
    await (await menu(page)).getByRole('menuitem', { name: 'Archive' }).click();
    await expect(unsettled(page).getByRole('button', { name: rowName({ title: 'Zeta thread' }) })).toHaveCount(0);
  };
  await archive();
  // Count turns only: the background title request can be served after this point.
  const turns = () => model.served().filter((s) => s.fixture.startsWith('reply ')).length;
  const served = turns();

  await page.getByRole('navigation', { name: 'Threads' }).getByRole('button', { name: 'Search threads' }).click();
  const search = page.getByRole('dialog', { name: 'Search threads' });
  await search.getByRole('searchbox', { name: 'Search threads' }).fill('Zeta');
  await expect(search.getByRole('button', { name: /Zeta thread/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();

  const archived = async () => {
    await page.goto('/#settings');
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Archived', exact: true })
      .click();
    return page.getByRole('list', { name: 'Archived threads' });
  };
  let list = await archived();
  await expect(list.getByRole('listitem').filter({ hasText: 'Zeta thread' })).toContainText(project.name);
  await list
    .getByRole('listitem')
    .filter({ hasText: 'Zeta thread' })
    .getByRole('button', { name: /Zeta thread/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`#task=${id}$`));
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  // Its bottom bar unarchives it in one press, as a settled Thread's Reopen.
  await page.getByRole('button', { name: 'Unarchive', exact: true }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  expect(turns()).toBe(served);
  await archive();

  list = await archived();
  await list
    .getByRole('listitem')
    .filter({ hasText: 'Zeta thread' })
    .getByRole('button', { name: 'Actions for Zeta thread' })
    .click();
  await page.getByRole('menuitem', { name: 'Unarchive' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(row(page, project, 'Zeta thread', 'Finished')).toBeVisible();
  expect(turns()).toBe(served);

  await archive();
  list = await archived();
  await list
    .getByRole('listitem')
    .filter({ hasText: 'Zeta thread' })
    .getByRole('button', { name: 'Actions for Zeta thread' })
    .click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const confirm = page.getByRole('alertdialog', { name: /Delete “Zeta thread”\?/ });
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(list.getByRole('listitem').filter({ hasText: 'Zeta thread' })).toHaveCount(0);
  // The row can leave before the DELETE answers, so wait for the service to drop it.
  await expect.poll(async () => (await page.request.get('/api/sessions')).text()).not.toContain(id);
});

test('Rename opens with the generated title, and saving it unchanged leaves it a title, not a name', async ({
  page,
  project,
  model,
  uam,
}) => {
  model.title('name this one later', 'Generated name').reply('name this one later', 'Done.');
  const url = await startThread(page, project, 'name this one later');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Generated name' })).toBeVisible();
  await page.getByRole('button', { name: 'Rename thread' }).click();
  const input = page.getByRole('textbox', { name: 'Thread name' });
  await expect(input).toHaveValue('Generated name');
  await input.press('Enter');
  await expect(input).toBeHidden();
  const id = url.split('#task=')[1];
  expect(await uam.api('GET', `/api/sessions/${id}`)).toMatchObject({ name: '', title: 'Generated name' });
});

test('Archive and Settle with nothing unsaved ask nothing: a line offers Undo, also on a phone, where it waits under the open drawer', async ({
  page,
  project,
  model,
}) => {
  model.title('put me away', 'Away thread').reply('put me away', 'Ready to go.');
  await startThread(page, project, 'put me away');
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The line that offers Undo is a short message at the top of the page: its title says what happened.
  const line = page.getByRole('dialog', { name: /^(Settled|Archived)$/ });
  await (await menu(page)).getByRole('menuitem', { name: 'Archive' }).click();
  await expect(line).toHaveAccessibleName('Archived');
  await expect(line.getByText('Archived', { exact: true })).toBeVisible();
  await expect(line.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  await line.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, project, 'Away thread', 'Finished')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(line).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  const drawer = page.getByRole('dialog', { name: 'Threads' });
  await drawer
    .getByRole('button', { name: rowName({ title: 'Away thread', state: 'Finished' }) })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Settle', exact: true }).click();
  await expect(line).toBeAttached();
  // Longer than the line stays by itself: under the drawer nobody has seen it yet.
  await page.clock.install();
  await page.clock.fastForward('00:20');
  await expect(line).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(line).toBeInViewport();
  const undo = line.getByRole('button', { name: 'Undo' });
  const box = (await undo.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await undo.click();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();

  // Between a phone and 760 px the opened sidebar lies over the page, and part of the line.
  await page.setViewportSize({ width: 700, height: 844 });
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await unsettled(page)
    .getByRole('button', { name: rowName({ title: 'Away thread' }) })
    .hover();
  await page.getByRole('button', { name: 'Settle Away thread' }).click();
  await expect(line).toBeVisible();
  // The pointer is away from the line, so only what covers it can hold it.
  await page.mouse.move(690, 830);
  await page.clock.fastForward('00:20');
  await expect(line).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible();
  // Seen, it goes by itself.
  await page.clock.fastForward('00:06');
  await expect(line).toHaveCount(0);
});

test('an Undo that fails keeps its line for another try; one that cannot pin again brings the Thread back and says so', async ({
  page,
  project,
  model,
}) => {
  model.title('put me back', 'Back thread').reply('put me back', 'Ready to go.');
  await startThread(page, project, 'put me back');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await (await menu(page)).getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Pinned', exact: true })).toBeVisible();
  await (await menu(page)).getByRole('menuitem', { name: 'Archive' }).click();
  const line = page.getByRole('dialog', { name: 'Archived' });
  const refuse = (action: string) =>
    page.route(
      `**/api/sessions/*/${action}`,
      (route) => route.fulfill({ status: 500, json: { error: 'the disk is full' } }),
      { times: 1 },
    );
  await refuse('unarchive');
  await line.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not bring the thread back: the disk is full');
  await expect(line).toBeVisible();

  await refuse('pin');
  await freshPointer(page);
  await line.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('alert')).toContainText('The thread is back. It was not pinned again: the disk is full');
  await expect(row(page, project, 'Back thread', 'Finished')).toBeVisible();
  await expect(line).toHaveCount(0);
});
