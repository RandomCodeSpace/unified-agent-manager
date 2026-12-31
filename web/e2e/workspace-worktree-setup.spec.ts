// A new worktree is ready to build (worktree_setup.go): the files .worktreeinclude names are copied, the Project's setup
// command runs once before the first message, a failed one is told, Stop ends it, and settling cleans up after it.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { conversation, expect, lastUserText, test, threadState, type Project, liveLine } from './harness';
import { openSettings } from './settings-helpers';
import { git, startWorktreeThread, worktrees } from './workspace-helpers';

/** Commits a .gitignore and a .worktreeinclude, and leaves an ignored .env in the Project's folder. */
function shareEnv(dir: string) {
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n*.local\n.worktrees/\n');
  fs.writeFileSync(path.join(dir, '.worktreeinclude'), '.env\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'share .env');
  fs.writeFileSync(path.join(dir, '.env'), 'KEY=1\n');
}

/** Sets the Project's setup command in Settings, as the owner does. */
async function setCommand(page: Page, project: Project, command: string) {
  await openSettings(page, 'Projects and worktrees');
  await page.getByText('Setup command of each project').click();
  const card = page.getByRole('list', { name: 'Setup commands' });
  await card.getByRole('button', { name: `Set the setup command of ${project.name}` }).click();
  await card.getByRole('textbox', { name: `Setup command of ${project.name}` }).fill(command);
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText(command, { exact: true })).toBeVisible();
}

test('the first message waits, visibly, for the setup of its worktree, which has the shared .env and its own ports', async ({
  page,
  project,
  workdir,
  model,
}) => {
  shareEnv(workdir);
  model.reply('Build it', 'Built.');
  await setCommand(page, project, 'cp .env ready.local && echo $UAM_PORT_BASE >> ready.local && sleep 6');
  const worktree = await startWorktreeThread(page, project, 'Build it', true);
  const line = liveLine(page);
  await expect(line).toContainText('Setting up the worktree');
  await expect(line).toContainText(/\ds$/);
  await expect(page.getByText('Sent after the setup', { exact: true })).toBeVisible();
  await expect(page.getByTitle('Build it', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Stop/ })).toBeVisible();
  await expect(threadState(page, 'Starting')).toBeVisible();
  expect(model.served().map((s) => s.fixture)).not.toContain('reply Build it');
  // The waiting message is the service's: a reload shows it still waiting.
  await page.reload();
  await expect(line).toContainText('Setting up the worktree');

  await expect(conversation(page).getByText('Built.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByText(/\d+ waiting/)).toHaveCount(0);
  // It ran once, after the copy, with the ports the agent was told.
  const ready = fs.readFileSync(path.join(worktree.path, 'ready.local'), 'utf8');
  const base = Number(/^KEY=1\n(\d+)\n$/.exec(ready)?.[1]);
  expect(base % 10).toBe(0);
  const served = model.served().find((s) => s.fixture === 'reply Build it')!.request;
  expect(JSON.stringify(served.messages)).toContain(`Use ports ${base}-${base + 9} for servers you start.`);

  // Nothing here is the owner's or the agent's work, so settling removes the worktree, its .env too.
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Settle\b/ }).click();
  await expect.poll(() => worktrees(workdir).length).toBe(0);
  expect(fs.readFileSync(path.join(workdir, '.env'), 'utf8')).toBe('KEY=1\n');
});

test('a failed setup does not hold the message: the agent and the owner get the command, its exit code and its output', async ({
  page,
  uam,
  project,
  model,
}) => {
  await uam.api('PATCH', `/api/projects/${project.id}`, { setup_command: 'echo no lockfile here; exit 3' });
  model.reply('Go on', 'Went on without it.');
  await startWorktreeThread(page, project, 'Go on', true);
  const chat = conversation(page);
  await expect(chat.getByText('Went on without it.')).toBeVisible();
  await expect(chat.getByText('exit 3', { exact: true })).toHaveCount(1);
  await expect(chat.getByText('the worktree setup failed, and the agent was told')).toBeVisible();
  await chat.getByRole('button', { name: /the worktree setup failed, and the agent was told/ }).click();
  await expect(chat.locator('pre').filter({ hasText: 'no lockfile here' })).toBeVisible();
  const served = model.served().find((s) => s.fixture === 'reply Go on')!.request;
  const told = JSON.stringify(served.messages);
  expect(told).toContain('setup command `echo no lockfile here; exit 3` failed (exit 3).');
  expect(lastUserText(served)).toContain('Go on');
});

test('Stop ends the setup and keeps the message; Resume sends it without a second run', async ({
  page,
  uam,
  project,
  model,
}) => {
  await uam.api('PATCH', `/api/projects/${project.id}`, { setup_command: 'echo run >> runs.txt; sleep 90' });
  model.reply('keep these words', 'Kept.');
  const worktree = await startWorktreeThread(page, project, 'keep these words', true);
  await expect(liveLine(page)).toContainText('Setting up the worktree');
  await page.getByRole('button', { name: /^Stop/ }).click();
  await expect(threadState(page, 'Stopped')).toBeVisible();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await expect(page.getByTitle('keep these words', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(conversation(page).getByText('Kept.')).toBeVisible();
  expect(fs.readFileSync(path.join(worktree.path, 'runs.txt'), 'utf8')).toBe('run\n');
});
