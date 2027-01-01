// Helpers for the workspace specs (changes, rewind, worktrees, git, terminal).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type ElementHandle, type Locator, type Page } from '@playwright/test';
import { pickMode } from './composer-helpers';
import {
  conversation,
  freshPointer,
  newThread,
  openHome,
  openPlaces,
  openTurnMenu,
  panel,
  placeButton,
  send,
  type Model,
  type Project,
} from './harness';

/** Starts a Thread in Yolo mode, so a shell round asks for no permission, and returns its URL. */
export async function startYoloThread(page: Page, project: Project, prompt: string) {
  await openHome(page);
  await newThread(page, project);
  await pickMode(page, 'Allow all');
  await send(page, prompt);
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  return page.url();
}

/**
 * Starts a Thread in a new worktree of `project` with `prompt` (in Yolo mode with `yolo`), and returns the
 * worktree git made: the newest one, when `project` already has some.
 */
export async function startWorktreeThread(page: Page, project: Project, prompt: string, yolo = false) {
  const before = worktrees(project.dir).map((w) => w.path);
  await openHome(page);
  await newThread(page, project);
  await pickNewWorktree(page);
  if (yolo) await pickMode(page, 'Allow all');
  await send(page, prompt);
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  await expect.poll(() => worktrees(project.dir).length).toBe(before.length + 1);
  return worktrees(project.dir).find((w) => !before.includes(w.path))!;
}

/** Puts a new Thread in a new worktree with a new branch, unless it has that place: from origin's branch, or from the folder's without an origin. */
export async function pickNewWorktree(page: Page) {
  if (/^Place: New worktree from /.test((await placeButton(page).getAttribute('aria-label'))!)) return;
  const menu = await openPlaces(page);
  await menu
    .getByRole('option', { name: /^New worktree with a new branch, from / })
    .first()
    .click();
  await expect(menu).toBeHidden();
}

/** Runs git in `dir` and returns its trimmed output. */
export const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=uam e2e', '-c', 'user.email=e2e@example.invalid', ...args], {
    cwd: dir,
    stdio: 'pipe',
  })
    .toString('utf8')
    .trim();

/** Writes these files and commits them, so an agent's edits of them are changes. */
export const commitFixtures = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  git(dir, 'add', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', 'fixtures');
};

/**
 * Approves `count` permission requests in the order they show (Safe mode asks
 * for create, edit and bash). The next request comes to the place of the
 * answered one, with new buttons, so each click is one of its own.
 */
export async function allowEach(page: Page, count: number) {
  const allow = page.getByRole('button', { name: 'Allow once' }).first();
  for (let i = 0; i < count; i++) {
    let button: ElementHandle | null = null;
    await freshPointer(page);
    // The form can be drawn again just after it shows, which detaches the button held here; the click has not happened then.
    await expect(async () => {
      await expect(allow).toBeVisible();
      button = await allow.elementHandle();
      // The next card can come under the pointer of the click before, which does not count for it.
      await freshPointer(page);
      await button!.click({ timeout: 2000 });
    }).toPass();
    await button!.waitForElementState('hidden');
  }
}

/** Opens Changes from the Thread's menu, which offers it also while the Thread has no changed file. */
export async function openChanges(page: Page) {
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Changes( \d+ files?)?$/ }).click();
}

/** The open Changes panel once its content has stopped sliding in: a press on a moving control can be released beside it. */
export async function changesPanel(page: Page) {
  const changes = panel(page, 'Changes');
  await expect.poll(() => changes.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  return changes;
}

/** The button of the owner's terminal in the head of a Thread, whose name says when a command runs. */
export const terminalButton = (page: Page) => page.getByRole('button', { name: /^Terminal(, a command runs)?$/ });

/** Opens the owner's terminal from the head of the Thread and waits for its command line. */
export async function openTerminal(page: Page) {
  // In another Thread the button stands where the last one was pressed.
  await freshPointer(page);
  await terminalButton(page).click();
  const terminal = panel(page, 'Terminal');
  await expect(commandLine(terminal)).toBeFocused();
  return terminal;
}
export const commandLine = (terminal: Locator) => terminal.getByRole('textbox', { name: 'Command' });
/** What a screen reader hears of the last command: Running, Exit N, Stopped or Failed. */
export const commandStatus = (terminal: Locator) => terminal.getByRole('status');
/** The commands in the log, each with its result and what it printed. */
export const commandRuns = (terminal: Locator) =>
  terminal.getByRole('group', { name: 'Your terminal' }).getByRole('group');

/** Types `command` and Enter into the command line. */
export async function typeCommand(terminal: Locator, command: string) {
  await commandLine(terminal).fill(command);
  await commandLine(terminal).press('Enter');
}

/** The box that scrolls the lines of all changed files. */
export const changedLines = (panel: Locator) => panel.getByRole('group', { name: 'Changed lines' });

/** Shows the list of the changed files: beside the lines, or in their place after a press on "3 files". */
export async function changeList(panel: Locator) {
  const list = panel.getByRole('list', { name: 'Changed files' });
  const button = panel.getByRole('button', { name: /^[\d,]+ files?$/ });
  // Wait for the panel to show one of them before reading which: isVisible does not wait.
  await expect(list.or(button).first()).toBeVisible();
  if (!(await list.isVisible())) await button.click();
  await expect(list).toBeVisible();
  return list;
}

/** A changed file's row in the list of the Changes panel. */
export const changeRow = (panel: Locator, name: string) =>
  panel.getByRole('list', { name: 'Changed files' }).getByTitle(name, { exact: true });

/** Goes to one changed file by the list of the Changes panel, and returns it: its head, its lines and what stands at them. */
export async function changedFile(panel: Locator, name: string) {
  // Once the lines are read, the list beside them can give way to its button.
  await expect(async () => {
    await changeList(panel);
    await changeRow(panel, name).click({ timeout: 2_000 });
  }).toPass();
  const file = panel.getByRole('group', { name, exact: true });
  await expect(file).toBeInViewport();
  return file;
}

/** The lines of a file that say `text`, of one kind. */
export const diffLine = (file: Locator, kind: 'added' | 'removed' | 'context', text: string | RegExp) =>
  file
    .locator(kind === 'context' ? '.nd-listing-line:not([data-nd-kind])' : `.nd-listing-line[data-nd-kind=${kind}]`)
    .filter({ hasText: text });

/** Picks an item of the menu at the head of a changed file. */
export async function fileAction(page: Page, file: Locator, name: string, item: string) {
  await file.getByRole('button', { name: `Actions for ${name}` }).click();
  // An item that changes lines says how many.
  await page.getByRole('menuitem', { name: new RegExp(`^${item}( \\+\\d+ −\\d+)?$`) }).click();
}

/** Reads the list of changes again, from the panel's menu. */
export async function readAgain(page: Page, panel: Locator) {
  await panel.getByRole('button', { name: 'More for Changes' }).click();
  await page.getByRole('menuitem', { name: 'Read again' }).click();
}

/** The worktrees git lists for `repo` besides the repository itself. */
export function worktrees(repo: string): { path: string; branch: string }[] {
  return git(repo, 'worktree', 'list', '--porcelain')
    .split('\n\n')
    .slice(1)
    .filter(Boolean)
    .map((block) => ({
      path: /^worktree (.*)$/m.exec(block)?.[1] ?? '',
      branch: /^branch refs\/heads\/(.*)$/m.exec(block)?.[1] ?? '',
    }));
}

type ToolCall = { id: string; name: string; arguments: Record<string, unknown> };

/**
 * Answers `prompt` with one round of tool calls per entry of `rounds`, each
 * round sent after the result of the previous round's last call, then `final`.
 * The follow-ups are registered first: the prompt stays the last user message.
 */
export function chain(model: Model, prompt: string, rounds: ToolCall[][], final: string) {
  const calls = (round: ToolCall[]) => ({
    toolCalls: round.map((c) => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) })),
  });
  model.on({ toolCallId: rounds[rounds.length - 1].at(-1)!.id }, { content: final }, {}, `final of ${prompt}`);
  for (let i = rounds.length - 1; i > 0; i--)
    model.on({ toolCallId: rounds[i - 1].at(-1)!.id }, calls(rounds[i]), {}, `round ${i + 1} of ${prompt}`);
  model.on({ userMessage: prompt }, calls(rounds[0]), {}, `round 1 of ${prompt}`);
}

/** A bash call with the description the CLI requires. */
export const bash = (id: string, command: string): ToolCall => ({
  id,
  name: 'bash',
  arguments: { command, description: `Run ${id}` },
});

/** Commits `files` from an agent shell; the service's HOME has no git identity. */
export const commit = (message: string, ...files: string[]) =>
  `git add ${files.join(' ')} && git -c user.name=agent -c user.email=agent@example.invalid commit -q -m '${message}'`;

/**
 * Waits until uam has read the native captures of the `index`th turn with
 * changes: the menu of that turn then opens the list of its files. uam reads
 * them once the CLI is idle, retrying for a while; a prompt sent before that
 * leaves them unknown for good, and a rewind sent before then can find the CLI busy.
 */
export async function capturedTurn(page: Page, index: number) {
  const line = conversation(page)
    .locator('.nd-talk-turn')
    .filter({ has: page.locator('[data-do="files"]') })
    .nth(index);
  const reader = page.getByRole('dialog', { name: 'This turn’s changes', exact: true });
  await expect(async () => {
    try {
      await openTurnMenu(line);
      await page.getByRole('menuitem', { name: "This turn's changes", exact: true }).press('Enter', { timeout: 1000 });
      await expect(reader.getByRole('listitem').first()).toBeVisible({ timeout: 2000 });
    } finally {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu').or(reader)).toHaveCount(0);
    }
  }).toPass({ timeout: 45_000 });
}
