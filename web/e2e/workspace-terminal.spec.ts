// The web terminal (docs/guide/approvals-and-safety.md, "Terminal"): a command line docked under the
// Thread. Each command is a shell of its own on the service, and what it prints streams into the log.
import fs from 'node:fs';
import path from 'node:path';
import { type Locator, type Page } from '@playwright/test';
import {
  switchTarget,
  conversation,
  expect,
  startThread,
  test,
  threadState,
  type Project,
  type Model,
} from './harness';
import { readSettings } from './settings-helpers';
import { startWorktreeThread } from './workspace-helpers';

/** Opens a finished Thread in `project` to hang the terminal on. */
async function openThread(page: Page, project: Project, model: Model, prompt: string) {
  model.reply(prompt, `Reply to ${prompt}.`);
  await startThread(page, project, prompt);
  await expect(conversation(page).getByText(`Reply to ${prompt}.`)).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
}

/** Opens the terminal from the header and waits for its command line. */
async function openTerminal(page: Page) {
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const dock = page.getByRole('region', { name: 'Terminal', exact: true });
  await expect(commandLine(dock)).toBeFocused();
  return dock;
}

const commandLine = (dock: Locator) => dock.getByRole('textbox', { name: 'Command' });
/** The header's word for the last command: Running, Exit N, Canceled or Failed. */
const status = (dock: Locator) => dock.getByRole('status');
const log = (dock: Locator) => dock.getByRole('log');

/** Types `command` and Enter into the command line. */
async function type(dock: Locator, command: string) {
  await commandLine(dock).fill(command);
  await commandLine(dock).press('Enter');
}

/** Runs `command` to its end, which the header reports with its exit code. */
async function run(dock: Locator, command: string, code = 0) {
  await type(dock, command);
  await expect(status(dock)).toHaveText(`Exit ${code}`);
}

/** Prints its own PID as `job:<pid>`, then sleeps as that process. */
const JOB = "sh -c 'echo job:$$; exec sleep 300'";

/** Starts JOB and returns the PID it printed: the newest in the log, which keeps the earlier jobs' lines. */
async function startJob(dock: Locator) {
  const pids = async () => [...(await log(dock).innerText()).matchAll(/job:(\d+)/g)].map((m) => Number(m[1]));
  const before = (await pids()).length;
  await type(dock, JOB);
  await expect.poll(async () => (await pids()).length).toBe(before + 1);
  await expect(status(dock)).toHaveText('Running');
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

test('the Terminal setting gates the header button, and turning it off ends the running command', async ({
  page,
  uam,
  project,
  model,
}) => {
  try {
    await openThread(page, project, model, 'gate the terminal');
    const button = page.getByRole('button', { name: 'Terminal', exact: true });
    await expect(button).toHaveCount(0);

    const toggle = async (on: boolean) => {
      await page.goto('/#settings');
      await page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Features' })
        .click();
      const terminal = page.getByRole('switch', { name: 'Terminal' });
      if ((await terminal.isChecked()) !== on) await switchTarget(terminal).click();
      await expect(terminal).toBeChecked({ checked: on });
      // The switch turns before the service has the setting, and a command sent until then is refused.
      await expect.poll(() => readSettings(uam)).toMatchObject({ terminal: on });
      await page.goBack();
      await expect(threadState(page, 'Finished')).toBeVisible();
    };
    await toggle(true);
    await expect(button).toBeVisible();
    const dock = await openTerminal(page);
    const pid = await startJob(dock);
    expect(alive(pid)).toBe(true);

    await toggle(false);
    await expect.poll(() => alive(pid)).toBe(false);
    await expect(button).toHaveCount(0);
    await expect(dock).toHaveCount(0);
    expect(await uam.api('GET', '/api/settings')).toMatchObject({ terminal: false });
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('a command runs in a real shell in the Project folder: its output streams as it prints, stderr apart, with its exit code and time', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    await openThread(page, project, model, 'type in the terminal');
    const dock = await openTerminal(page);
    await expect(dock.getByTitle(workdir, { exact: true })).toBeVisible();
    await type(dock, 'echo first-$((6*7)); sleep 2; echo second');
    await expect(log(dock)).toContainText('first-42');
    await expect(status(dock)).toHaveText('Running');
    await expect(log(dock)).not.toContainText(/second\s*$/);
    await expect(status(dock)).toHaveText('Exit 0');
    await expect(log(dock)).toContainText(/first-42\s+second/);
    await expect(log(dock).getByText(/^Exit 0 · \d\.\ds$/)).toBeVisible();

    await run(dock, 'pwd > pwd.txt; echo oops >&2; exit 3', 3);
    expect(fs.readFileSync(path.join(workdir, 'pwd.txt'), 'utf8').trim()).toBe(workdir);
    await expect(log(dock).locator('pre .text-error')).toHaveText('oops');
    await expect(log(dock).getByText(/^Exit 3 · (\d+ms|\d+\.\ds)$/)).toBeVisible();
    await expect(commandLine(dock)).toHaveValue('');
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('cd carries to the next command, and the header names the folder', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    const sub = path.join(workdir, 'sub dir');
    fs.mkdirSync(sub);
    await openThread(page, project, model, 'change folder in the terminal');
    const dock = await openTerminal(page);
    await run(dock, "cd 'sub dir'");
    await expect(dock.getByTitle(sub, { exact: true })).toBeVisible();
    await run(dock, 'pwd > where.txt');
    expect(fs.readFileSync(path.join(sub, 'where.txt'), 'utf8').trim()).toBe(sub);
    // A failed cd keeps the folder; an exit code does not undo a cd before it.
    await type(dock, 'cd nowhere');
    await expect(status(dock)).toHaveText(/^Exit [1-9]\d*$/);
    await expect(dock.getByTitle(sub, { exact: true })).toBeVisible();
    await run(dock, 'cd ..; exit 4', 4);
    await expect(dock.getByTitle(workdir, { exact: true })).toBeVisible();
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('Stop and Ctrl+C end the command and what it started; Close asks first only while one runs; a reload ends it', async ({
  page,
  uam,
  project,
  model,
}) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    await openThread(page, project, model, 'end the command');
    let dock = await openTerminal(page);
    let pid = await startJob(dock);
    await dock.getByRole('button', { name: 'Stop command' }).click();
    await expect(status(dock)).toHaveText('Canceled');
    await expect.poll(() => alive(pid)).toBe(false);

    pid = await startJob(dock);
    await commandLine(dock).press('Control+c');
    await expect(status(dock)).toHaveText('Canceled');
    await expect.poll(() => alive(pid)).toBe(false);

    pid = await startJob(dock);
    await dock.getByRole('button', { name: 'Close terminal' }).click();
    const close = page.getByRole('alertdialog', { name: 'Close the terminal?' });
    await close.getByRole('button', { name: 'Cancel' }).click();
    await expect(close).toBeHidden();
    await expect(status(dock)).toHaveText('Running');
    expect(alive(pid)).toBe(true);
    await dock.getByRole('button', { name: 'Close terminal' }).click();
    await close.getByRole('button', { name: 'Close terminal' }).click();
    await expect(dock).toHaveCount(0);
    await expect.poll(() => alive(pid)).toBe(false);

    dock = await openTerminal(page);
    pid = await startJob(dock);
    await page.reload();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect.poll(() => alive(pid)).toBe(false);

    dock = await openTerminal(page);
    await run(dock, 'true');
    await dock.getByRole('button', { name: 'Close terminal' }).click();
    await expect(dock).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('a terminal opened from a worktree Thread runs in the worktree', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    model.reply('a worktree to open a shell in', 'Ready in the worktree.');
    const tree = await startWorktreeThread(page, project, 'a worktree to open a shell in');
    await expect(conversation(page).getByText('Ready in the worktree.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const dock = await openTerminal(page);
    await expect(dock.getByTitle(tree.path, { exact: true })).toBeVisible();
    await run(dock, '(pwd; git branch --show-current) > shell-pwd.txt; cat shell-pwd.txt');
    expect(fs.readFileSync(path.join(tree.path, 'shell-pwd.txt'), 'utf8').trim()).toBe(`${tree.path}\n${tree.branch}`);
    expect(fs.existsSync(path.join(workdir, 'shell-pwd.txt'))).toBe(false);
    await expect(log(dock)).toContainText(tree.branch);
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('the dock resizes by its top edge and by keyboard', async ({ page, uam, project, model }) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    await openThread(page, project, model, 'resize the terminal');
    const dock = await openTerminal(page);
    const handle = dock.getByRole('separator', { name: 'Terminal' });
    const height = Number(await handle.getAttribute('aria-valuenow'));
    expect((await dock.boundingBox())!.height).toBe(height);
    await handle.focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
    await expect(handle).toHaveAttribute('aria-valuenow', String(height + 64));
    await expect.poll(async () => (await dock.boundingBox())!.height).toBe(height + 64);

    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 120, { steps: 4 });
    await page.mouse.up();
    await expect(handle).toHaveAttribute('aria-valuenow', String(height + 64 - 120));
    await expect.poll(async () => (await dock.boundingBox())!.height).toBe(height + 64 - 120);
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('keys in the terminal stay with it: ↑ and ↓ step through history, Ctrl+L and Clear empty the log, Esc and Alt+N do nothing else', async ({
  page,
  uam,
  project,
  model,
}) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    await openThread(page, project, model, 'keys in the terminal');
    const url = page.url();
    const dock = await openTerminal(page);
    await run(dock, 'echo one');
    await run(dock, 'echo two');
    await commandLine(dock).fill('dra');
    await commandLine(dock).press('ArrowUp');
    await expect(commandLine(dock)).toHaveValue('echo two');
    await commandLine(dock).press('ArrowUp');
    await expect(commandLine(dock)).toHaveValue('echo one');
    await commandLine(dock).press('ArrowDown');
    await commandLine(dock).press('ArrowDown');
    await expect(commandLine(dock)).toHaveValue('dra');

    await commandLine(dock).press('Escape');
    await commandLine(dock).press('Alt+n');
    await expect(page).toHaveURL(url);
    await expect(page.getByRole('dialog', { name: 'New thread' })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    await expect(dock).toBeVisible();

    await expect(log(dock).locator('pre')).toHaveCount(2);
    await commandLine(dock).press('Control+l');
    await expect(log(dock).locator('pre')).toHaveCount(0);
    await expect(dock.getByRole('button', { name: 'Clear' })).toBeDisabled();
    await commandLine(dock).fill('');
    await run(dock, 'echo three');
    await dock.getByRole('button', { name: 'Clear' }).click();
    await expect(log(dock)).not.toContainText('three');
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});

test('at most eight commands run at once; the ninth says so and runs once one ends', async ({
  page,
  uam,
  project,
  model,
}) => {
  await uam.api('PATCH', '/api/settings', { terminal: true });
  try {
    await openThread(page, project, model, 'eight commands');
    // Held from here, not from eight pages: over HTTP/1.1 a browser opens six connections to a host.
    const route = `/api/projects/${project.id}/terminal`;
    for (let i = 0; i < 8; i++)
      void uam.api('POST', `${route}/run`, { command: 'sleep 300', run_id: `held-${i}` }).catch(() => {});
    const dock = await openTerminal(page);
    await expect(async () => {
      await type(dock, 'true');
      await expect(status(dock)).toHaveText('Failed', { timeout: 2000 });
    }).toPass();
    await expect(log(dock).getByRole('alert').last()).toHaveText('too many commands running');

    await uam.api('POST', `${route}/cancel`, { run_id: 'held-0' });
    await expect(async () => {
      await type(dock, 'true');
      await expect(status(dock)).toHaveText('Exit 0', { timeout: 2000 });
    }).toPass();
  } finally {
    await uam.api('PATCH', '/api/settings', { terminal: false });
  }
});
