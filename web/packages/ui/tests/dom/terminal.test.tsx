import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError, api } from '../../src/api';
import { commandText } from '../../src/components/panel/OwnTerminal';
import { composer, openFromMenu, openTask, tabLabel, wide, type User } from './render';
import { closeSettings, toPage } from './settings-page';

const DIR = '/home/user/projects/unified-agent-manager';

afterEach(() => void vi.restoreAllMocks());

const toggle = () => screen.getByRole('button', { name: /^Terminal(,|$)/ });
const front = () => tabLabel(screen.getByRole('tab', { selected: true }));
/** What the tab Terminal shows of the owner's own one. */
const terminal = () => within(document.querySelector<HTMLElement>('[role="tabpanel"], [role="dialog"]')!);
const field = () => terminal().getByRole<HTMLInputElement>('textbox', { name: 'Command' });
const said = () => terminal().getByRole('status').textContent;
/** The last commands in the log, which are drawn at its end, with how each ended and what it printed. */
const log = () =>
  within(terminal().getByRole('group', { name: 'Your terminal' }))
    .queryAllByRole('group')
    .map((entry) => ({
      command: entry.querySelector('.nd-log-command')!.textContent,
      result: entry.querySelector('.nd-log-result')!.textContent,
      printed: [...entry.querySelectorAll('pre')].map((pre) => pre.textContent).join('\n'),
    }));
const printed = () => log().at(-1)?.printed;
/** The folder where the next command runs. */
const folder = () => terminal().getByText(/^in /);

/** Opens the terminal from the Thread's header. */
async function openTerminal(id = 't3') {
  wide();
  const rendered = await openTask(id);
  await rendered.user.click(toggle());
  await waitFor(() => expect(field()).toBeTruthy());
  return rendered;
}
/** Types `command` and Enter, and waits until a screen reader hears how it stands. */
async function run(user: User, command: string, status: string) {
  await user.type(field(), `${command}{Enter}`);
  await waitFor(() => expect(said()).toBe(status));
}
async function goTo(id: string, title: string) {
  window.location.hash = `#task=${id}`;
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
}

test('a command runs in the folder of the project: its output shows as one text, then its exit and time', async () => {
  const { user } = await openTerminal();
  expect(front()).toBe('Terminal');
  expect(document.activeElement).toBe(field());
  expect(folder().textContent).toBe('in unified-agent-manager');
  expect(folder().title).toBe(DIR);
  expect(said()).toBe('');
  expect(terminal().getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled).toBe(true);
  await run(user, 'pwd; echo oops >&2; exit 3', 'Exit 3');
  expect(log()).toEqual([
    {
      command: 'pwd; echo oops >&2; exit 3',
      result: expect.stringMatching(/exit 3, \d+ms$/),
      printed: `${DIR}\noops`,
    },
  ]);
  expect(field().value).toBe('');
  expect(composer().value).toBe('');
  await run(user, 'nope', 'Exit 127');
  expect(printed()).toBe('mock: command not found: nope');
  await run(user, 'true', 'Exit 0');
  expect(log().at(-1)).toMatchObject({ result: expect.stringMatching(/^\D*\d+ms$/), printed: '' });
});

test('the folder a command ends in is where the next one runs, and a failed cd keeps it', async () => {
  const { user } = await openTerminal();
  await run(user, 'cd docs', 'Exit 0');
  expect(folder().textContent).toBe('in unified-agent-manager/docs');
  await run(user, 'pwd', 'Exit 0');
  expect(printed()).toBe(`${DIR}/docs`);
  await run(user, 'cd missing', 'Exit 1');
  expect(folder().title).toBe(`${DIR}/docs`);
  await run(user, 'cd .. && pwd', 'Exit 0');
  expect(printed()).toBe(DIR);
  // Outside of the first folder it is the complete path.
  await run(user, 'cd /tmp', 'Exit 0');
  expect(folder().textContent).toBe('in /tmp');
});

test("a worktree thread's commands run in its worktree", async () => {
  const { user } = await openTerminal('t15');
  expect(folder().textContent).toBe('in uam-remove-unused-exports');
  await run(user, 'pwd', 'Exit 0');
  expect(printed()).toBe('/home/user/.uam/worktrees/unified-agent-manager/uam-remove-unused-exports');
});

test('↑ and ↓ step through the commands run and back to what was being typed, also after another tab', async () => {
  const { user } = await openTerminal();
  await run(user, 'pwd', 'Exit 0');
  await run(user, 'echo two', 'Exit 0');
  await user.type(field(), 'dra{ArrowUp}');
  expect(field().value).toBe('echo two');
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(field().value).toBe('pwd');
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(field().value).toBe('dra');
  await user.click(toggle());
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
  await goTo('t4', 'Bump GitHub Actions pins');
  await user.click(toggle());
  await waitFor(() => expect(field().value).toBe('dra'));
  expect(log().map(({ command }) => command)).toEqual(['pwd', 'echo two']);
});

test('a Stop reply belongs to the command that was running when it was pressed', async () => {
  const stop = Promise.withResolvers<void>();
  vi.spyOn(api, 'cancelCommand').mockReturnValueOnce(stop.promise);
  const commands = vi.spyOn(api, 'runCommand').mockImplementation(() => new Promise(() => {}));
  const { user } = await openTerminal();
  await run(user, 'first', 'Running');
  await user.click(terminal().getByRole('button', { name: 'Stop command' }));
  const [, first, event] = commands.mock.calls[0];
  act(() => event({ type: 'done', run_id: first.runId, exit_code: 0, canceled: false, cwd: DIR, duration_ms: 10 }));
  await run(user, 'second', 'Running');
  await act(async () => stop.reject(new ApiError(500, 'No reply')));
  expect(commands.mock.calls[1][3]?.aborted).toBe(false);
  expect(said()).toBe('Running');
});

test('Stop and Ctrl+C cancel the running command; Ctrl+C with a selection is left to copy', async () => {
  const cancel = vi.spyOn(api, 'cancelCommand');
  const { user } = await openTerminal();
  await run(user, 'sleep 30', 'Running');
  // Enter starts nothing while a command runs.
  await user.type(field(), 'pwd{Enter}');
  expect(field().value).toBe('pwd');
  await user.click(terminal().getByRole('button', { name: 'Stop command' }));
  await waitFor(() => expect(said()).toBe('Stopped'));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(log()[0].result).toMatch(/stopped, \d+/);

  await user.clear(field());
  await run(user, 'sleep 30', 'Running');
  await user.type(field(), 'abc');
  field().setSelectionRange(0, 3);
  await user.keyboard('{Control>}c{/Control}');
  expect(cancel).toHaveBeenCalledTimes(1);
  field().setSelectionRange(3, 3);
  await user.keyboard('{Control>}c{/Control}');
  await waitFor(() => expect(said()).toBe('Stopped'));
  expect(cancel).toHaveBeenCalledTimes(2);
  // Idle, Ctrl+C is the browser's.
  await user.keyboard('{Control>}c{/Control}');
  expect(cancel).toHaveBeenCalledTimes(2);
});

test('Clear and Ctrl+L empty the log; a running command stays', async () => {
  const { user } = await openTerminal();
  await run(user, 'pwd', 'Exit 0');
  await user.click(terminal().getByRole('button', { name: 'Clear' }));
  expect(log()).toEqual([]);
  expect(said()).toBe('');
  await run(user, 'pwd', 'Exit 0');
  await run(user, 'echo kept; sleep 30', 'Running');
  await waitFor(() => expect(printed()).toBe('kept'));
  await user.click(field());
  await user.keyboard('{Control>}l{/Control}');
  await waitFor(() => expect(log()).toMatchObject([{ command: 'echo kept; sleep 30', printed: '' }]));
  expect(said()).toBe('Running');
});

test('a refused command says why in the log, and the next starts from the first folder again', async () => {
  const { user } = await openTerminal();
  await run(user, 'cd docs', 'Exit 0');
  const refuse = vi.spyOn(api, 'runCommand').mockRejectedValueOnce(new ApiError(409, 'the directory no longer exists'));
  await run(user, 'pwd', 'Failed');
  expect(log().at(-1)).toMatchObject({
    result: expect.stringMatching(/failed$/),
    printed: 'the directory no longer exists',
  });
  expect(folder().title).toBe(DIR);
  await run(user, 'pwd', 'Exit 0');
  expect(printed()).toBe(DIR);
  expect(refuse.mock.calls.map(([, body]) => body.cwd)).toEqual([`${DIR}/docs`, undefined]);
});

test('threads in one project share what is typed in their terminal', async () => {
  const { user } = await openTerminal();
  await user.type(field(), 'first');
  await goTo('t4', 'Bump GitHub Actions pins');
  await user.click(toggle());
  await waitFor(() => expect(field().value).toBe('first'));
  await user.clear(field());
  await user.type(field(), 'second');
  await goTo('t3', 'Doctor: add terminal line');
  await waitFor(() => expect(field().value).toBe('second'));
});

test('the terminal names the standard error of a successful command for a screen reader', async () => {
  const { user } = await openTerminal();
  const command = 'echo start; echo warning >&2; echo end';
  await run(user, command, 'Exit 0');
  expect(printed()).toBe('start\nwarning\nend');
  const errors = terminal().getByRole('note', { name: `Standard error from ${command}` });
  expect(errors.textContent?.trim()).toBe('warning');
  await user.click(terminal().getByRole('button', { name: 'Clear' }));
  expect(errors.isConnected).toBe(false);
});

test('a running command goes on behind another tab, without the panel, in Settings and in another thread', async () => {
  const cancel = vi.spyOn(api, 'cancelCommand');
  const { user } = await openTerminal();
  await run(user, 'echo one; sleep 1; echo two; sleep 30', 'Running');
  await user.click(screen.getByRole('tab', { name: 'Files' }));
  expect(screen.getByRole('tab', { name: 'Terminal a command runs' })).toBeTruthy();
  // Closed, its button says so.
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  expect(screen.getByRole('button', { name: 'Terminal, a command runs' }).getAttribute('aria-pressed')).toBe('false');
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await screen.findByRole('navigation', { name: 'Settings pages' });
  await closeSettings(user);
  // The terminal of another project is another one.
  await goTo('t6', 'Tidy zsh startup');
  await user.click(await screen.findByRole('button', { name: 'Terminal' }));
  await waitFor(() => expect(folder().title).toBe('/home/user/dotfiles'));
  expect(log()).toEqual([]);
  await run(user, 'pwd', 'Exit 0');
  // Another thread of the same project has the same one.
  await goTo('t4', 'Bump GitHub Actions pins');
  await user.click(await screen.findByRole('button', { name: 'Terminal, a command runs' }));
  await waitFor(() => expect(printed()).toBe('one\ntwo'), { timeout: 3000 });
  expect(said()).toBe('Running');
  expect(cancel).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

test('the button in the header opens the terminal and closes it, with the focus back at the button', async () => {
  const { user } = await openTerminal();
  expect(toggle().getAttribute('aria-pressed')).toBe('true');
  await user.click(toggle());
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  expect(document.activeElement).toBe(toggle());
  await user.click(toggle());
  await waitFor(() => expect(document.activeElement).toBe(field()));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(toggle()));
  // From another tab it is the terminal that comes to the front.
  await openFromMenu(user, /^Changes/);
  await user.click(toggle());
  expect(front()).toBe('Terminal');
});

test('Add to message puts the command and its output after the draft, on a narrow window over the thread too', async () => {
  const { user } = await openTerminal();
  await user.type(composer(), 'Look:');
  await run(user, 'echo hi; false', 'Exit 1');
  await user.click(terminal().getByRole('button', { name: 'Add to message' }));
  const added = 'Look:\n\nThis command ended with exit 1:\n\n```\n$ echo hi; false\nhi\n```\n\n';
  await waitFor(() => expect(composer().value).toBe(added));
  expect(document.activeElement).toBe(composer());
  expect(front()).toBe('Terminal');
  // Over the page the panel gives the message its place.
  act(() => {
    window.dispatchEvent(new Event('resize'));
    wide(800);
    window.dispatchEvent(new Event('resize'));
  });
  await screen.findByRole('dialog', { name: 'Terminal' });
  await user.click(terminal().getByRole('button', { name: 'Add to message' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(composer().value.match(/\$ echo hi/g)).toHaveLength(2);
});

test('a settled thread has the terminal, and nothing to add to', async () => {
  const { user } = await openTerminal('t11');
  await run(user, 'pwd', 'Exit 0');
  expect(terminal().queryByRole('button', { name: 'Add to message' })).toBeNull();
});

/** Whether the request of each command was dropped, which ends it. */
function requests() {
  const signals: (AbortSignal | undefined)[] = [];
  const real = api.runCommand.bind(api);
  vi.spyOn(api, 'runCommand').mockImplementation((...of) => {
    signals.push(of[3]);
    return real(...of);
  });
  return () => signals.map((signal) => !!signal?.aborted);
}

test('the command in the folder of a removed project ends', async () => {
  const dropped = requests();
  const { user, mock } = await openTerminal();
  await run(user, 'sleep 30', 'Running');
  await goTo('t6', 'Tidy zsh startup');
  expect(dropped()).toEqual([false]);
  act(() => mock.broadcast('project_removed', { project_id: 'p1' }));
  await waitFor(() => expect(dropped()).toEqual([true]));
});

test('a sign-out ends the command, and the next sign-in finds an empty terminal', async () => {
  const dropped = requests();
  vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
  vi.spyOn(api, 'logout').mockResolvedValue(undefined);
  vi.spyOn(api, 'login').mockResolvedValue(undefined);
  const { user } = await openTerminal();
  await run(user, 'sleep 30', 'Running');
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await toPage(user, 'Access');
  await user.click(await screen.findByRole('button', { name: 'Log out' }));
  await user.type(await screen.findByLabelText('Access token', { selector: 'input' }), 'token{Enter}');
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sign in to UAM' })).toBeNull());
  expect(dropped()).toEqual([true]);
  if (!screen.queryByRole('button', { name: 'Terminal' })) await goTo('t3', 'Doctor: add terminal line');
  if (!screen.queryByRole('tablist')) await user.click(await screen.findByRole('button', { name: 'Terminal' }));
  await waitFor(() => expect(field()).toBeTruthy());
  expect(log()).toEqual([]);
});

test.each(['', '\n'])('Add to message keeps the tail of one long line ending in %j', (end) => {
  const text = commandText({ command: 'read', output: 'x'.repeat(9000) + 'last' + end });
  expect(text.split('\n')[3]).toBe('x'.repeat(7996 - end.length) + 'last');
});

test('the text for a message has a longer fence than the output, and only the end of a long one', () => {
  expect(
    commandText({ command: 'cat a.md', output: '```js\n1\n```\n', done: { code: 0, canceled: false, ms: 1 } }),
  ).toBe('````\n$ cat a.md\n```js\n1\n```\n````');
  const long = commandText({ command: 'seq', output: `${'x'.repeat(99)}\n`.repeat(200) });
  expect(long).toMatch(/^```\n\$ seq\n\(only the end of the output\)\nx/);
  expect(long.length).toBeLessThan(8100);
});
