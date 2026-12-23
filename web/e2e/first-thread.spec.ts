import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  newThread,
  openHome,
  openNewThread,
  send,
  startThread,
  test,
  threadState,
} from './harness';

const projectLogo =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>';

test('a Project picked before the provider list has loaded opens its draft once it has', async ({ page, project }) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/meta', async (route) => {
    await held;
    await route.continue();
  });
  await openHome(page);
  const palette = await openNewThread(page);
  await palette.getByRole('option', { name: new RegExp(`^${project.name} `) }).click();
  await expect(palette).toBeHidden();
  const draft = page.getByText(`New thread in ${project.name}`, { exact: true });
  await expect(draft).toHaveCount(0);
  answer();
  await expect(draft).toBeVisible();
  await expect(page.getByText(/^Could not start a thread/)).toHaveCount(0);
});

test('a Project added with the folder picker gets its first Thread on the first Send', async ({
  page,
  workdir,
  model,
}) => {
  const name = path.basename(workdir);
  fs.writeFileSync(path.join(workdir, 'logo.svg'), projectLogo);
  const suggestions: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/icon')) suggestions.push(r.url());
  });
  model
    .reply('first message here', 'First reply from the mock.')
    .title('first message here', 'Mock title for the first thread');

  await openHome(page);
  const palette = await openNewThread(page);
  await palette.getByRole('button', { name: 'Add project', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a project folder' });
  await picker.getByRole('textbox', { name: 'Folder path' }).fill(path.dirname(workdir));
  await picker.getByRole('button', { name: 'Open folder path' }).click();
  await picker
    .getByRole('listbox', { name: 'Folders' })
    .getByRole('option', { name: `${name} git` })
    .click();
  await picker.getByRole('button', { name: 'Continue' }).click();
  const review = page.getByRole('dialog', { name: 'Add a project' });
  await expect(review.getByRole('heading', { name: `Ready to add ${name}?` })).toBeVisible();
  await review.getByRole('button', { name: 'Add project' }).click();
  await expect(review).toBeHidden();

  await newThread(page, { id: '', name, dir: workdir });
  const rows = page.getByRole('list', { name: 'Unsettled threads', exact: true }).getByRole('listitem');
  await expect(page).not.toHaveURL(/#task=/);

  await send(page, 'first message here');
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  await expect(conversation(page).getByText('first message here')).toBeVisible();
  await expect(conversation(page).getByText('First reply from the mock.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const row = rows.filter({ hasText: 'Mock title for the first thread' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(name);
  await expect(row.locator('[data-project-icon="project"] img')).toHaveJSProperty('naturalWidth', 24);
  expect(suggestions).toEqual([]);
  await expect(page.getByRole('heading', { level: 1, name: 'Mock title for the first thread' })).toBeVisible();
});

test("Suggest a title, in the name's field, asks the model again from the conversation and replaces a typed name, kept after a reload", async ({
  page,
  project,
  model,
}) => {
  // The regenerated request carries the reply, so its script goes first; the first title has only the message.
  model
    .title('The widget now spins.', 'Spinning widget fix')
    .reply('make the widget spin', 'The widget now spins.')
    .title('make the widget spin', 'Widget spin request');
  const heading = (name: string) => page.getByRole('heading', { level: 1, name });
  const menu = async () => {
    await page.getByRole('main').getByRole('button', { name: 'Thread actions' }).click();
    return page.getByRole('menu');
  };

  await startThread(page, project, 'make the widget spin');
  await expect(conversation(page).getByText('The widget now spins.')).toBeVisible();
  await expect(heading('Widget spin request')).toBeVisible();
  await (await menu()).getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('main').getByRole('textbox', { name: 'Thread name' }).fill('My own name');
  await page.keyboard.press('Enter');
  await expect(heading('My own name')).toBeVisible();

  const badge = page
    .getByRole('list', { name: 'Unsettled threads', exact: true })
    .getByRole('listitem')
    .filter({ hasText: project.name })
    .locator('[data-project-icon]');
  await expect(badge).toBeVisible();
  await expect(badge.locator('img')).toHaveCount(0);
  fs.mkdirSync(path.join(project.dir, 'public'));
  fs.writeFileSync(path.join(project.dir, 'public/favicon.svg'), projectLogo);
  // The name half typed is not saved on the way.
  await (await menu()).getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('main').getByRole('textbox', { name: 'Thread name' }).fill('Half ty');
  const named: string[] = [];
  page.on('request', (r) => r.method() === 'PATCH' && named.push(r.postData() ?? ''));
  await page.getByRole('main').getByRole('button', { name: 'Suggest a title' }).click();
  await expect(heading('Spinning widget fix')).toBeVisible();
  expect(named).toEqual([]);
  await expect(badge.locator('img')).toHaveJSProperty('naturalWidth', 24);
  await page.reload();
  await expect(heading('Spinning widget fix')).toBeVisible();
  await expect(badge.locator('img')).toHaveJSProperty('naturalWidth', 24);
});
