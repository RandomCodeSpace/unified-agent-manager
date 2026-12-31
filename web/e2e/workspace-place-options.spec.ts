// What cannot work is not offered (docs/guide/git-and-gitlab.md, "Branches and worktrees").
import fs from 'node:fs';
import path from 'node:path';
import { type Locator } from '@playwright/test';
import {
  conversation,
  editProject,
  expect,
  newThread,
  openHome,
  openPlaces,
  placeButton,
  send,
  test,
  threadState,
  type Project,
} from './harness';
import { openSettings } from './settings-helpers';
import { allowEach, bash, git, startWorktreeThread, worktrees } from './workspace-helpers';

/** The branches of the places whose name starts with `kind`. */
const branches = (menu: Locator, kind: string) =>
  menu
    .getByRole('option', { name: new RegExp(`^${kind}`) })
    .evaluateAll((els) => els.map((e) => e.querySelector('[title]')?.textContent ?? '').sort());

test('a repository without a commit offers no place to choose; one without a remote offers no place from it and no Detect from git remote', async ({
  page,
  uam,
  project,
}) => {
  const empty = path.join(uam.home, 'projects', `empty-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(empty, { recursive: true });
  git(empty, 'init', '-q', '-b', 'main');
  const bare = (await uam.api('POST', '/api/projects', { dir: empty })) as Project;

  await openHome(page);
  await newThread(page, bare);
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(placeButton(page)).toHaveCount(0);
  await expect(page.locator('[data-place=""]')).toHaveText('Project folder on main');

  // The fixture repository has a commit and no remote: a worktree can be made, origin's copy cannot.
  await newThread(page, project);
  const menu = await openPlaces(page);
  expect(await branches(menu, 'New worktree with a new branch')).toEqual(['main']);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  const edit = await editProject(page, project.name);
  await expect(edit.getByRole('textbox', { name: 'Branch link' })).toBeVisible();
  await expect(edit.getByRole('button', { name: 'Detect from git remote' })).toHaveCount(0);
});

test('each place lists only the branches it can use: none checked out in another worktree, no remote branch a local one stands in for', async ({
  page,
  uam,
  project,
  workdir,
}) => {
  const other = `${workdir}-other`;
  git(workdir, 'branch', 'free');
  git(workdir, 'branch', 'busy');
  git(workdir, 'worktree', 'add', '-q', other, 'busy');
  // origin has free, which the local free does not track, and fresh, which has no local branch.
  git(workdir, 'remote', 'add', 'origin', `${workdir}-origin.git`);
  git(workdir, 'update-ref', 'refs/remotes/origin/free', 'free');
  git(workdir, 'update-ref', 'refs/remotes/origin/fresh', 'main');
  try {
    // The Project's frame is read again at most every two seconds: wait for the one that knows the origin.
    await expect
      .poll(async () => {
        const list = (await uam.api('GET', '/api/projects')) as { projects: (Project & { unavailable?: string[] })[] };
        return list.projects.find((p) => p.id === project.id)?.unavailable ?? [];
      })
      .not.toContain('worktree_remote');
    await openHome(page);
    await newThread(page, project);
    let menu = await openPlaces(page);
    expect(await branches(menu, 'Switch the folder to')).toEqual(['free', 'origin/fresh']);
    // With an origin and a named branch, origin's copy is on offer.
    expect(await branches(menu, 'New worktree with a new branch')).toEqual(['main', 'origin/main']);
    await menu.getByRole('option', { name: /^New worktree with a new branch, from main / }).click();
    await expect(menu).toBeHidden();
    menu = await openPlaces(page);
    // The folder's own branch cannot be checked out again either.
    expect(await branches(menu, 'New worktree on a branch that exists')).toEqual(['free', 'origin/fresh']);
  } finally {
    git(workdir, 'worktree', 'remove', '--force', other);
  }
});

test('with changed files the folder offers only a new branch, and a worktree from a remote that cannot be reached says what to do', async ({
  page,
  uam,
  project,
  workdir,
}) => {
  git(workdir, 'branch', 'other');
  fs.writeFileSync(path.join(workdir, 'README.md'), '# changed\n');
  // An origin that is not there: nothing local knows, so its copy stays on offer.
  git(workdir, 'remote', 'add', 'origin', `${workdir}-gone.git`);
  await expect
    .poll(async () => {
      const list = (await uam.api('GET', '/api/projects')) as { projects: (Project & { unavailable?: string[] })[] };
      return list.projects.find((p) => p.id === project.id)?.unavailable ?? [];
    })
    .not.toContain('worktree_remote');
  await openHome(page);
  await newThread(page, project);

  // An existing branch cannot be switched to over changed files, so none is listed; a new branch takes them along.
  const menu = await openPlaces(page);
  await expect(menu).toContainText('1 file not committed. Commit it to switch to another branch.');
  await expect(menu.getByRole('option', { name: /^Switch the folder to/ })).toHaveCount(0);
  await expect(menu.getByRole('option', { name: /^Project folder/ })).toHaveText([
    /^As it is/,
    /^New branch, from main/,
  ]);
  await menu.getByRole('option', { name: /^New worktree with a new branch, from origin\/main/ }).click();
  await expect(menu).toBeHidden();
  await send(page, 'start from the remote');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not fetch origin/main' })).toContainText(
    "Could not fetch origin/main, so no worktree was made. Choose a new worktree from the branch of the project's folder, or fix what git reports and send again:",
  );
  // Nothing was made, and the message is still there to send again.
  expect(worktrees(workdir)).toEqual([]);
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('start from the remote');
});

test('Settings shows no Remove for a worktree whose Thread is working or that git has locked, and no "not pushed" without a remote; deleting the Thread takes its merged branch', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  model.toolRound('wait for me', [bash('call_wait', 'echo w > w.txt')], 'Wrote it.');
  const tree = await startWorktreeThread(page, project, 'wait for me');
  const id = /#task=([0-9a-f-]{36})$/.exec(page.url())![1];
  const thread = page.url();
  // Safe mode asks before the shell runs: the Thread is working.
  await expect(conversation(page).getByRole('button', { name: 'Allow once' }).first()).toBeVisible();

  await openSettings(page, 'Projects & worktrees');
  const row = page
    .getByRole('list', { name: 'Worktrees and branches' })
    .getByRole('listitem')
    .filter({ hasText: tree.branch });
  const remove = row.getByRole('button', { name: `Remove worktree ${tree.branch}` });
  await expect(row).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expect(row).not.toContainText('not pushed');

  await page.goto(thread);
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Wrote it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  git(tree.path, 'worktree', 'lock', tree.path);
  await openSettings(page, 'Projects & worktrees');
  await expect(row).toContainText('1 not committed');
  await expect(remove).toHaveCount(0);
  git(tree.path, 'worktree', 'unlock', tree.path);
  await page.reload();
  await openSettings(page, 'Projects & worktrees');
  await expect(remove).toBeVisible();

  // Nothing was committed on the branch, so git takes it as merged: it goes with the Thread.
  fs.rmSync(path.join(tree.path, 'w.txt'));
  await uam.api('POST', `/api/sessions/${id}/archive`, {});
  await uam.api('DELETE', `/api/sessions/${id}`);
  await expect.poll(() => worktrees(workdir)).toEqual([]);
  await expect.poll(() => git(workdir, 'branch', '--list', tree.branch)).toBe('');
  expect(git(workdir, 'branch', '--show-current')).toBe('main');
});
