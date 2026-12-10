// What cannot work is not offered (docs/guide/git-and-gitlab.md, "Branches and worktrees").
import fs from 'node:fs';
import path from 'node:path';
import { type Page } from '@playwright/test';
import { conversation, expect, newThread, openHome, send, test, threadState, type Project } from './harness';
import { openSettings } from './settings-helpers';
import { allowEach, bash, git, startWorktreeThread, worktrees } from './workspace-helpers';

const place = (page: Page) => page.getByRole('radiogroup', { name: 'Where this Thread runs' });
const branchButton = (page: Page) => page.getByRole('button', { name: /^Branch / });
const toggle = (page: Page) => page.getByRole('button', { name: /^(Local|Remote): / });

/** Opens the branch menu and returns its rows' branch names, "New branch from …" first. */
async function branchRows(page: Page, menu: 'Switch the branch' | 'Worktree branch') {
  await branchButton(page).click();
  const dialog = page.getByRole('dialog', { name: menu });
  await expect(dialog.getByRole('option').first()).toHaveText(/^New branch/);
  const rows = await dialog
    .getByRole('option')
    .evaluateAll((els) => els.map((e) => e.firstElementChild?.nextElementSibling?.textContent ?? ''));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  return rows;
}

test('a repository without a commit offers no place to choose; one without a remote offers no Local/Remote and no Detect from git remote', async ({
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
  await expect(place(page)).toHaveCount(0);
  await expect(branchButton(page)).toHaveCount(0);
  await expect(page.locator('[data-place]')).toHaveText('main');

  // The fixture repository has a commit and no remote: a worktree can be made, origin's copy cannot.
  await newThread(page, project);
  await place(page).getByRole('radio', { name: 'New worktree' }).click();
  await expect(branchButton(page)).toHaveAccessibleName('Branch New branch from main');
  await expect(toggle(page)).toHaveCount(0);

  await page.getByRole('button', { name: /^Project filter: / }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: `Edit ${project.name}`, exact: true })
    .click();
  const edit = page.getByRole('dialog', { name: /Edit project/ });
  await expect(edit.getByRole('textbox', { name: 'Branch link' })).toBeVisible();
  await expect(edit.getByRole('button', { name: 'Detect from git remote' })).toHaveCount(0);
});

test('each branch menu lists only the branches it can use: none checked out in another worktree, no remote branch a local one stands in for', async ({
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
    expect((await branchRows(page, 'Switch the branch')).slice(1).sort()).toEqual(['free', 'main', 'origin/fresh']);
    await place(page).getByRole('radio', { name: 'New worktree' }).click();
    // The folder's own branch cannot be checked out again either.
    expect((await branchRows(page, 'Worktree branch')).slice(1).sort()).toEqual(['free', 'origin/fresh']);
    // With an origin and a named branch, origin's copy is on offer.
    await expect(toggle(page)).toBeVisible();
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
  await branchButton(page).click();
  const menu = page.getByRole('dialog', { name: 'Switch the branch' });
  await expect(menu).toContainText('1 file not committed. Commit it to switch to another branch.');
  await expect(menu.getByRole('option')).toHaveText([/^New branch from main/]);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await place(page).getByRole('radio', { name: 'New worktree' }).click();
  await toggle(page).click();
  await expect(toggle(page)).toHaveAccessibleName(/^Remote: /);
  await send(page, 'start from the remote');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not fetch origin/main' })).toContainText(
    'Could not fetch origin/main, so no worktree was made. Pick Local to start from main as it is here, or fix what git reports and send again:',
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
  const row = page.getByRole('list', { name: 'Worktrees' }).getByRole('listitem').filter({ hasText: tree.branch });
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
