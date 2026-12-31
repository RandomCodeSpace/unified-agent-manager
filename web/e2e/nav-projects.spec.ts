import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { editProject, expect, openAddProject, openHome, openSearch, test, type Project, rowName } from './harness';
import { git } from './workspace-helpers';

/** The mock model as the provider lists it. */
const MOCK_MODEL_ID = 'mock/mock-1';

const unsettled = (page: Page) => page.getByRole('list', { name: 'Unsettled threads' });

/** Opens the page that adds a Project, with the folders of `dir`. */
async function addAt(page: Page, dir: string) {
  const add = await openAddProject(page);
  await add.getByRole('textbox', { name: 'Folder path' }).fill(dir);
  await add.getByRole('button', { name: 'Open', exact: true }).click();
  return add;
}

test('a folder past the listing cap shows the first 1,000, and letters in the path field find the rest', async ({
  page,
  workdir,
}) => {
  const many = path.join(workdir, 'many');
  for (let i = 0; i < 1100; i++) fs.mkdirSync(path.join(many, `d${String(i).padStart(4, '0')}`), { recursive: true });
  await openHome(page);
  const add = await addAt(page, many);
  const folders = add.getByRole('listbox', { name: 'Folders' }).getByRole('option');
  await expect(add.getByText('Showing the first 1,000. Type a name to search them all.')).toBeVisible();
  await expect(folders).toHaveCount(1000);
  await expect(folders.filter({ hasText: 'd1099' })).toHaveCount(0);
  const asked = page.waitForRequest(
    (r) => r.url().includes('/api/fs/dirs') && new URL(r.url()).searchParams.get('filter') === 'd1099',
  );
  // The list has the keyboard: its letters go to the path field.
  await expect(add.getByRole('listbox', { name: 'Folders' })).toBeFocused();
  await page.keyboard.type('d1099');
  await asked;
  await expect(folders).toHaveCount(1);
  await expect(folders).toHaveAccessibleName(/^d1099/);
});

test('adding a folder that already has a Project opens that Project; a path that is not there cannot be added', async ({
  page,
  uam,
  project,
}) => {
  await openHome(page);
  const add = await addAt(page, path.dirname(project.dir));
  await add
    .getByRole('listbox', { name: 'Folders' })
    .getByRole('option', { name: `${project.name} is a project` })
    .click();
  await add.getByRole('button', { name: 'Add project' }).click();
  await expect(add).toBeHidden();
  const show = page.getByRole('button', { name: /^Show sidebar/ });
  if (await show.isVisible()) await show.click();
  await expect(page.getByRole('button', { name: `Search threads in ${project.name}`, exact: true })).toHaveText(
    project.name,
  );
  const projects = ((await uam.api('GET', '/api/projects')) as { projects: Project[] }).projects;
  expect(projects.filter((p) => p.dir === project.dir)).toHaveLength(1);

  await addAt(page, path.dirname(project.dir));
  await expect(add.getByRole('button', { name: 'Add project' })).toBeEnabled();
  await add.getByRole('textbox', { name: 'Folder path' }).fill('relative/path');
  await expect(add.getByRole('button', { name: 'Add project' })).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(add.getByText('This folder does not exist')).toBeVisible();
  await expect(add.getByRole('button', { name: 'Add project' })).toBeDisabled();
});

test('the Project filter opens a Project on the web in a new tab; a Project without an origin has no link', async ({
  page,
  context,
  uam,
  workdir,
}) => {
  const plain = `${workdir}-plain`;
  fs.cpSync(uam.templateRepo, plain, { recursive: true });
  git(workdir, 'remote', 'add', 'origin', 'git@github.com:example/site.git');
  const linked = (await uam.api('POST', '/api/projects', { dir: workdir })) as Project;
  const bare = (await uam.api('POST', '/api/projects', { dir: plain })) as Project;
  // The new tab is answered here: the test never reaches the real host.
  await context.route('https://github.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'site' }));
  await openHome(page);
  const { dialog: list } = await openSearch(page);
  await expect(list.getByRole('button', { name: `Edit ${bare.name}`, exact: true })).toBeVisible();
  await expect(list.getByRole('link', { name: `Open ${bare.name} on the web`, exact: true })).toHaveCount(0);
  const link = list.getByRole('link', { name: `Open ${linked.name} on the web`, exact: true });
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  const opened = context.waitForEvent('page');
  // A row's actions come with the pointer over it.
  await list.getByRole('button', { name: new RegExp(`^${linked.name}($| /)`) }).hover();
  await link.click();
  await expect(await opened).toHaveURL('https://github.com/example/site');
});

test('Detect from git remote says the branch link was built from origin only while the field still holds that link', async ({
  page,
  uam,
  workdir,
}) => {
  git(workdir, 'remote', 'add', 'origin', 'git@github.com:example/site.git');
  const linked = (await uam.api('POST', '/api/projects', { dir: workdir })) as Project;
  await openHome(page);
  const edit = await editProject(page, linked.name);
  const field = edit.getByRole('textbox', { name: 'Branch link' });
  await field.fill('');
  await edit.getByRole('button', { name: 'Detect from git remote' }).click();
  await expect(edit.getByText('Saved. Built from the origin remote.')).toBeVisible();
  await expect(field).toHaveValue('https://github.com/example/site/tree/{branch}');
  await field.fill('https://git.example.org/team/site/-/tree/{branch}');
  await expect(edit.getByText(/Built from the origin remote/)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(edit.getByText('Saved', { exact: true })).toBeVisible();
});

test('all of Edit project is in view at 1280x600, and a thread comes back as it was after it', async ({
  page,
  uam,
  project,
}) => {
  const phone = page.viewportSize()!.width < 640;
  if (!phone) await page.setViewportSize({ width: 1280, height: 600 });
  const thread = (await uam.api('POST', '/api/sessions', {
    project_id: project.id,
    provider: 'copilot',
    model: MOCK_MODEL_ID,
    name: 'Stays behind',
  })) as { id: string };
  await page.goto(`/#task=${thread.id}`);
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('not sent yet');
  const edit = await editProject(page, project.name);
  await expect(page).toHaveURL(new RegExp(`#project=${project.id}$`));
  await expect(message).toBeHidden();
  if (!phone) {
    await expect(edit.getByText(/^First archive|not archived/)).toBeInViewport({ ratio: 1 });
    for (const name of ['Close', 'Icon and color', 'Browse', 'Allow'])
      await expect(edit.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    const over = await edit.evaluate((el) =>
      [...el.querySelectorAll('*')].some(
        (one) => /auto|scroll/.test(getComputedStyle(one).overflowY) && one.scrollHeight > one.clientHeight,
      ),
    );
    expect(over).toBe(false);
  }
  await page.goBack();
  await expect(edit).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`#task=${thread.id}$`));
  await expect(message).toHaveValue('not sent yet');
});

test('Browse in Edit project gives a folder to the access of the Project, and Escape closes only the list', async ({
  page,
  uam,
  project,
  workdir,
}) => {
  const shared = path.join(workdir, 'shared');
  fs.mkdirSync(shared);
  await openHome(page);
  const edit = await editProject(page, project.name);
  const browse = edit.getByRole('button', { name: 'Browse' });
  const folders = edit.getByRole('listbox', { name: 'Folders' });
  await browse.click();
  await expect(folders).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(folders).toHaveCount(0);
  await expect(browse).toBeFocused();
  const dir = edit.getByRole('textbox', { name: 'Path of one more folder' });
  await dir.fill(workdir);
  await browse.click();
  await folders.getByRole('option', { name: 'shared' }).click();
  await edit.getByRole('button', { name: 'Use this folder' }).click();
  await expect(dir).toHaveValue(shared);
  await edit.getByRole('button', { name: 'Allow' }).click();
  await expect(edit.getByRole('button', { name: `Revoke access to ${shared}` })).toBeVisible();
  await expect(dir).toHaveValue('');
  const access = (await uam.api('GET', `/api/projects/${project.id}/directories`)) as { directories: string[] };
  expect(access.directories).toEqual([shared]);
});

test('Edit project renames it everywhere, kept after a reload; Remove waits until every Thread is archived', async ({
  page,
  uam,
  project,
}) => {
  const created = (await uam.api('POST', '/api/sessions', {
    project_id: project.id,
    provider: 'copilot',
    model: MOCK_MODEL_ID,
    name: 'Rename target',
  })) as { id: string };
  await openHome(page);
  const row = unsettled(page).getByRole('button', { name: rowName({ title: 'Rename target' }) });
  await expect(row).toHaveAccessibleName(rowName({ project: project.name }));

  const renamed = `${project.name}-renamed`;
  let edit = await editProject(page, project.name);
  const name = edit.getByRole('textbox', { name: 'Name' });
  await name.fill(renamed);
  await page.keyboard.press('Enter');
  await expect(edit.getByRole('heading', { level: 1 })).toHaveText(renamed);
  await edit.getByRole('button', { name: 'Undo' }).click();
  await expect(edit.getByRole('heading', { level: 1 })).toHaveText(project.name);
  // What is written is saved as the page closes.
  await name.fill(renamed);
  await edit.getByRole('button', { name: 'Close' }).click();
  await expect(edit).toBeHidden();
  await expect(row).toHaveAccessibleName(rowName({ project: renamed }));
  await page.reload();
  await expect(row).toHaveAccessibleName(rowName({ project: renamed }));

  edit = await editProject(page, renamed);
  const remove = edit.getByRole('button', { name: 'Remove project' });
  await expect(edit.getByText(/First archive its threads: 1 of 1 is not archived\./)).toBeVisible();
  await expect(remove).toHaveCount(0);

  await uam.api('POST', `/api/sessions/${created.id}/archive`, {});
  await remove.click();
  const question = edit.getByRole('group', { name: `Remove ${renamed} and its one thread from UAM?` });
  await expect(question.getByRole('button', { name: /^Keep it/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(edit).toBeVisible();
  await remove.click();
  await question.getByRole('button', { name: 'Remove project' }).click();
  await expect(edit).toBeHidden();
  await expect(row).toHaveCount(0);
  const projects = ((await uam.api('GET', '/api/projects')) as { projects: Project[] }).projects;
  expect(projects.some((p) => p.id === project.id)).toBe(false);
  expect(fs.readFileSync(path.join(project.dir, 'README.md'), 'utf8')).toBe('# Fixture\n');
});
