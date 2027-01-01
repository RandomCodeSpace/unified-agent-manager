// The owner's terminal (docs/guide/approvals-and-safety.md, "Terminal"): a command line in the tab Terminal of the panel.
// Each command is a shell of its own on the service, and what it prints streams into the log.
import fs from 'node:fs';
import path from 'node:path';
import { type Locator, type Page } from '@playwright/test';
import {
  closePanel,
  conversation,
  expect,
  newThread,
  panel,
  panelTab,
  send,
  startThread,
  test,
  threadState,
  type Project,
  type Model,
} from './harness';
import {
  commandLine,
  commandRuns,
  commandStatus,
  openTerminal,
  startWorktreeThread,
  terminalButton,
  typeCommand,
} from './workspace-helpers';

/** Opens a finished Thread in `project` whose terminal is used. */
async function openThread(page: Page, project: Project, model: Model, prompt: string) {
  model.reply(prompt, `Reply to ${prompt}.`);
  await startThread(page, project, prompt);
  await expect(conversation(page).getByText(`Reply to ${prompt}.`)).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
}

const log = (terminal: Locator) => terminal.getByRole('group', { name: 'Your terminal' });
/** How the last command ended, at the end of its line. A long output repeats the line at the top, for the eye only. */
const result = (terminal: Locator) =>
  commandRuns(terminal).last().locator('.nd-log-head:not([aria-hidden])').locator('.nd-log-result');
/** What the last command printed. */
const printed = (terminal: Locator) => commandRuns(terminal).last().locator('pre');

/** Runs `command` to its end, which a screen reader hears with its exit code. */
async function run(terminal: Locator, command: string, code = 0) {
  await typeCommand(terminal, command);
  await expect(commandStatus(terminal)).toHaveText(`Exit ${code}`);
}

/** Prints its own PID as `job:<pid>`, then sleeps as that process. */
const JOB = "sh -c 'echo job:$$; exec sleep 300'";

/** Starts JOB and returns the PID it printed: the newest in the log, which keeps the earlier jobs' lines. */
async function startJob(terminal: Locator) {
  const pids = async () => [...(await log(terminal).innerText()).matchAll(/job:(\d+)/g)].map((m) => Number(m[1]));
  const before = (await pids()).length;
  await typeCommand(terminal, JOB);
  await expect.poll(async () => (await pids()).length).toBe(before + 1);
  await expect(commandStatus(terminal)).toHaveText('Running');
  return (await pids()).at(-1)!;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a command runs in a real shell in the Project folder: its output streams as it prints, with what it says on stderr, its exit code and its time', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await openThread(page, project, model, 'type in the terminal');
  const terminal = await openTerminal(page);
  await expect(terminal.getByTitle(workdir, { exact: true })).toHaveText(`in ${path.basename(workdir)}`);
  await typeCommand(terminal, 'echo first-$((6*7)); sleep 2; echo second');
  await expect(printed(terminal)).toHaveText(/^first-42\s*$/);
  await expect(commandStatus(terminal)).toHaveText('Running');
  await expect(result(terminal)).toHaveAttribute('data-nd-state', 'running');
  await expect(commandStatus(terminal)).toHaveText('Exit 0');
  await expect(printed(terminal)).toHaveText(/^first-42\nsecond\s*$/);
  await expect(result(terminal)).toHaveText(/^\D*\d\.\ds$/);
  await expect(result(terminal)).toHaveAttribute('data-nd-state', 'done');

  await run(terminal, 'pwd > pwd.txt; echo oops >&2; exit 3', 3);
  expect(fs.readFileSync(path.join(workdir, 'pwd.txt'), 'utf8').trim()).toBe(workdir);
  await expect(printed(terminal)).toHaveText(/^oops\s*$/);
  // The line of the command says that it failed.
  await expect(result(terminal)).toHaveText(/exit 3, (\d+ms|\d+\.\ds)$/);
  await expect(result(terminal)).toHaveAttribute('data-nd-state', 'failed');
  await expect(commandRuns(terminal)).toHaveCount(2);
  await expect(commandLine(terminal)).toHaveValue('');
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

test('cd carries to the next command, and the line above the log names the folder', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const sub = path.join(workdir, 'sub dir');
  fs.mkdirSync(sub);
  await openThread(page, project, model, 'change folder in the terminal');
  const terminal = await openTerminal(page);
  await run(terminal, "cd 'sub dir'");
  await expect(terminal.getByTitle(sub, { exact: true })).toHaveText(`in ${path.basename(workdir)}/sub dir`);
  await run(terminal, 'pwd > where.txt');
  expect(fs.readFileSync(path.join(sub, 'where.txt'), 'utf8').trim()).toBe(sub);
  // A failed cd keeps the folder; an exit code does not undo a cd before it.
  await typeCommand(terminal, 'cd nowhere');
  await expect(commandStatus(terminal)).toHaveText(/^Exit [1-9]\d*$/);
  await expect(terminal.getByTitle(sub, { exact: true })).toBeVisible();
  await run(terminal, 'cd ..; exit 4', 4);
  await expect(terminal.getByTitle(workdir, { exact: true })).toBeVisible();
});

test('Stop and Ctrl+C end the command and what it started, and so does a reload', async ({ page, project, model }) => {
  await openThread(page, project, model, 'end the command');
  let terminal = await openTerminal(page);
  let pid = await startJob(terminal);
  await terminal.getByRole('button', { name: 'Stop command' }).click();
  await expect(commandStatus(terminal)).toHaveText('Stopped');
  await expect.poll(() => alive(pid)).toBe(false);

  pid = await startJob(terminal);
  await commandLine(terminal).press('Control+c');
  await expect(commandStatus(terminal)).toHaveText('Stopped');
  await expect.poll(() => alive(pid)).toBe(false);

  pid = await startJob(terminal);
  await page.reload();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect.poll(() => alive(pid)).toBe(false);
  await expect(terminalButton(page)).toHaveAccessibleName('Terminal');

  terminal = await openTerminal(page);
  await expect(commandRuns(terminal)).toHaveCount(0);
  await run(terminal, 'true');
});

test('a command goes on behind another tab, without the panel and in another thread; the button of the terminal says so', async ({
  page,
  project,
  model,
  workdir,
}) => {
  await openThread(page, project, model, 'leave the command alone');
  const first = new URL(page.url()).hash;
  const button = terminalButton(page);
  const color = () => button.evaluate((el) => getComputedStyle(el).color);
  const quiet = await color();
  let terminal = await openTerminal(page);
  const pid = await startJob(terminal);
  await expect(button).toHaveAccessibleName('Terminal, a command runs');

  await panelTab(page, 'Files').click();
  await expect(terminal).toBeHidden();
  await expect(panelTab(page, 'Terminal').getByRole('img', { name: 'a command runs' })).toBeVisible();
  // Closing the panel asks nothing.
  await closePanel(page);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(button).toHaveAccessibleName('Terminal, a command runs');
  // It has the color of what works, which it had not before.
  await expect(button).toHaveAttribute('data-tone', 'work');
  await expect.poll(color).not.toBe(quiet);
  expect(alive(pid)).toBe(true);

  // Another thread in this folder has the same terminal. One with a worktree has its own.
  model.reply('beside it', 'Beside it.');
  await newThread(page, project);
  await send(page, 'beside it');
  await expect(conversation(page).getByText('Beside it.')).toBeVisible();
  await expect(button).toHaveAccessibleName('Terminal, a command runs');
  terminal = await openTerminal(page);
  await expect(printed(terminal)).toHaveText(`job:${pid}\n`);
  await expect(terminal.getByTitle(workdir, { exact: true })).toBeVisible();
  await expect(commandStatus(terminal)).toHaveText('Running');
  expect(alive(pid)).toBe(true);
  await page.evaluate((hash) => (location.hash = hash), first);
  await expect(conversation(page).getByText('Reply to leave the command alone.')).toBeVisible();
  terminal = await openTerminal(page);
  await terminal.getByRole('button', { name: 'Stop command' }).click();
  await expect(commandStatus(terminal)).toHaveText('Stopped');
  await expect.poll(() => alive(pid)).toBe(false);
  await expect(button).toHaveAccessibleName('Terminal');
  await closePanel(page);
  await expect.poll(color).toBe(quiet);
});

test('a terminal opened from a worktree Thread runs in the worktree', async ({ page, project, model, workdir }) => {
  model.reply('a worktree to open a shell in', 'Ready in the worktree.');
  const tree = await startWorktreeThread(page, project, 'a worktree to open a shell in');
  await expect(conversation(page).getByText('Ready in the worktree.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const terminal = await openTerminal(page);
  await expect(terminal.getByTitle(tree.path, { exact: true })).toBeVisible();
  await run(terminal, '(pwd; git branch --show-current) > shell-pwd.txt; cat shell-pwd.txt');
  expect(fs.readFileSync(path.join(tree.path, 'shell-pwd.txt'), 'utf8').trim()).toBe(`${tree.path}\n${tree.branch}`);
  expect(fs.existsSync(path.join(workdir, 'shell-pwd.txt'))).toBe(false);
  await expect(log(terminal)).toContainText(tree.branch);
});

test('the terminal takes the full width and comes back with Esc, with what was typed and printed in it', async ({
  page,
  project,
  model,
}) => {
  await openThread(page, project, model, 'widen the terminal');
  const terminal = await openTerminal(page);
  await run(terminal, 'echo wide');
  await commandLine(terminal).fill('not run yet');
  const width = async () => Math.round((await terminal.boundingBox())!.width);
  const beside = await width();
  await terminal.getByRole('button', { name: 'Full width' }).click();
  await expect.poll(width).toBeGreaterThan(beside + 200);
  // It covers the conversation, which takes no focus then.
  const covered = () => conversation(page).evaluate((el) => !!el.closest('[inert]'));
  await expect.poll(covered).toBe(true);
  await commandLine(terminal).press('Escape');
  await expect.poll(width).toBe(beside);
  await expect.poll(covered).toBe(false);
  await expect(printed(terminal)).toHaveText('wide\n');
  await expect(commandLine(terminal)).toHaveValue('not run yet');
});

test('keys in the terminal stay with it: ↑ and ↓ step through history, Ctrl+L and Clear empty the log, Alt+N does nothing else, and Esc closes only the panel', async ({
  page,
  project,
  model,
}) => {
  await openThread(page, project, model, 'keys in the terminal');
  const url = page.url();
  const terminal = await openTerminal(page);
  await run(terminal, 'echo one');
  await run(terminal, 'echo two');
  await commandLine(terminal).fill('dra');
  await commandLine(terminal).press('ArrowUp');
  await expect(commandLine(terminal)).toHaveValue('echo two');
  await commandLine(terminal).press('ArrowUp');
  await expect(commandLine(terminal)).toHaveValue('echo one');
  await commandLine(terminal).press('ArrowDown');
  await commandLine(terminal).press('ArrowDown');
  await expect(commandLine(terminal)).toHaveValue('dra');

  await commandLine(terminal).press('Alt+n');
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('heading', { level: 1, name: 'New thread', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  await expect(terminal).toBeVisible();
  // Closed and opened again it has the line that was typed, and the log.
  await commandLine(terminal).press('Escape');
  await expect(panel(page, 'Terminal')).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(terminalButton(page)).toBeFocused();
  await openTerminal(page);
  await expect(commandLine(terminal)).toHaveValue('dra');

  await expect(commandRuns(terminal)).toHaveCount(2);
  await commandLine(terminal).press('Control+l');
  await expect(commandRuns(terminal)).toHaveCount(0);
  await expect(terminal.getByRole('button', { name: 'Clear' })).toBeDisabled();
  await run(terminal, 'echo three');
  await expect(printed(terminal)).toHaveText('three\n');
  await terminal.getByRole('button', { name: 'Clear' }).click();
  await expect(commandRuns(terminal)).toHaveCount(0);
});

test('at most eight commands run at once; the ninth says so and runs once one ends', async ({
  page,
  uam,
  project,
  model,
}) => {
  await openThread(page, project, model, 'eight commands');
  // Held from here, not from eight pages: over HTTP/1.1 a browser opens six connections to a host.
  const route = `/api/projects/${project.id}/terminal`;
  for (let i = 0; i < 8; i++)
    void uam.api('POST', `${route}/run`, { command: 'sleep 300', run_id: `held-${i}` }).catch(() => {});
  const terminal = await openTerminal(page);
  await expect(async () => {
    await typeCommand(terminal, 'true');
    await expect(commandStatus(terminal)).toHaveText('Failed', { timeout: 2000 });
  }).toPass();
  await expect(printed(terminal)).toHaveText('too many commands running');

  await uam.api('POST', `${route}/cancel`, { run_id: 'held-0' });
  await expect(async () => {
    await typeCommand(terminal, 'true');
    await expect(commandStatus(terminal)).toHaveText('Exit 0', { timeout: 2000 });
  }).toPass();
});
