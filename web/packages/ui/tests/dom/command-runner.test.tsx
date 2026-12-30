import { screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ApiError, api } from '../../src/api';
import { composer, openTask, type User } from './render';

const DIR = '/home/user/projects/unified-agent-manager';

/** Opens the terminal dock from the Thread header. */
async function openDock(id = 't3') {
  const rendered = await openTask(id);
  await rendered.user.click(screen.getByRole('button', { name: 'Terminal' }));
  const region = await screen.findByRole('region', { name: 'Terminal' });
  const dock = within(region);
  return {
    ...rendered,
    region,
    dock,
    input: dock.getByRole<HTMLInputElement>('textbox', { name: 'Command' }),
    log: dock.getByRole('log'),
  };
}

type Dock = Awaited<ReturnType<typeof openDock>>;

/** Types `command` and Enter, and waits until the header says how it stands. */
async function run({ user, dock, input }: Pick<Dock, 'user' | 'dock' | 'input'>, command: string, status: string) {
  await user.type(input, `${command}{Enter}`);
  await waitFor(() => expect(dock.getByRole('status').textContent).toBe(status));
}

/** The folder the header shows: where the next command runs. */
const folder = (region: HTMLElement) => region.querySelector('[title^="/"]')!.textContent;

/** What each command in the log printed. */
const printed = (log: HTMLElement) => [...log.querySelectorAll('pre')].map((pre) => pre.textContent);

async function show(user: User, id: string, title: string) {
  history.pushState(null, '', `/#task=${id}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
  return user;
}

test('a command runs in the Project folder: its output streams apart, and its exit and time show', async () => {
  const d = await openDock();
  expect(document.activeElement).toBe(d.input);
  expect(d.dock.getByText(DIR).title).toBe(DIR);
  expect(d.dock.getByRole('status').textContent).toBe('');
  expect(d.dock.getByRole<HTMLButtonElement>('button', { name: 'Run' }).disabled).toBe(true);
  expect(d.dock.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled).toBe(true);
  await run(d, 'pwd; echo oops >&2; exit 3', 'Exit 3');
  expect(printed(d.log)).toEqual([`${DIR}\noops\n`]);
  expect(d.log.querySelector('pre .text-error')!.textContent).toBe('oops\n');
  expect(within(d.log).getByText('pwd; echo oops >&2; exit 3')).toBeTruthy();
  expect(
    within(d.log)
      .getByText(/^Exit 3 · \d+ms$/)
      .getAttribute('data-variant'),
  ).toBe('plain');
  expect(d.input.value).toBe('');
  expect(composer().value).toBe('');
  await run(d, 'nope', 'Exit 127');
  expect(printed(d.log)[1]).toBe('mock: command not found: nope\n');
  await run(d, 'true', 'Exit 0');
  expect(printed(d.log)).toHaveLength(2);
});

test('the folder a command ends in is where the next one runs, and a failed cd keeps it', async () => {
  const d = await openDock();
  await run(d, 'cd docs', 'Exit 0');
  expect(folder(d.region)).toBe(`${DIR}/docs`);
  await run(d, 'pwd', 'Exit 0');
  expect(printed(d.log)).toEqual([`${DIR}/docs\n`]);
  await run(d, 'cd missing', 'Exit 1');
  expect(folder(d.region)).toBe(`${DIR}/docs`);
  await run(d, 'cd .. && pwd', 'Exit 0');
  expect(printed(d.log).at(-1)).toBe(`${DIR}\n`);
});

test("a worktree Thread's commands run in its worktree", async () => {
  const d = await openDock('t15');
  await run(d, 'pwd', 'Exit 0');
  expect(printed(d.log)).toEqual(['/home/user/.uam/worktrees/unified-agent-manager/uam-remove-unused-exports\n']);
});

test("a narrow header cuts the folder from its start, so the worktree's own name stays in view", async () => {
  const d = await openDock('t15');
  await run(d, 'pwd', 'Exit 0');
  const path = d.dock.getByText('/home/user/.uam/worktrees/unified-agent-manager/uam-remove-unused-exports', {
    ignore: 'pre, pre *',
  });
  // Right to left puts the cut and its ellipsis at the start; the path inside reads left to right.
  expect(path.tagName).toBe('BDI');
  const line = path.parentElement!;
  expect(line.getAttribute('dir')).toBe('rtl');
  expect(line.className).toMatch(/\btruncate\b/);
  expect(line.className).toMatch(/\btext-left\b/);
});

test('↑ and ↓ step through the commands run and back to what was being typed', async () => {
  const d = await openDock();
  await run(d, 'pwd', 'Exit 0');
  await run(d, 'echo two', 'Exit 0');
  await d.user.type(d.input, 'dra{ArrowUp}');
  expect(d.input.value).toBe('echo two');
  await d.user.keyboard('{ArrowUp}');
  expect(d.input.value).toBe('pwd');
  await d.user.keyboard('{ArrowUp}');
  expect(d.input.value).toBe('pwd');
  await d.user.keyboard('{ArrowDown}{ArrowDown}');
  expect(d.input.value).toBe('dra');
});

test('Stop and Ctrl+C cancel the running command; Ctrl+C with a selection is left to copy', async () => {
  const cancel = vi.spyOn(api, 'cancelCommand');
  try {
    const d = await openDock();
    await run(d, 'sleep 30', 'Running');
    expect(d.dock.queryByRole('button', { name: 'Run' })).toBeNull();
    // Enter starts nothing while a command runs.
    await d.user.type(d.input, 'pwd{Enter}');
    expect(d.input.value).toBe('pwd');
    await d.user.click(d.dock.getByRole('button', { name: 'Stop command' }));
    await waitFor(() => expect(d.dock.getByRole('status').textContent).toBe('Canceled'));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(within(d.log).getByText(/^Canceled · /)).toBeTruthy();

    await d.user.clear(d.input);
    await run(d, 'sleep 30', 'Running');
    await d.user.type(d.input, 'abc');
    d.input.setSelectionRange(0, 3);
    await d.user.keyboard('{Control>}c{/Control}');
    expect(cancel).toHaveBeenCalledTimes(1);
    d.input.setSelectionRange(3, 3);
    await d.user.keyboard('{Control>}c{/Control}');
    await waitFor(() => expect(d.dock.getByRole('status').textContent).toBe('Canceled'));
    expect(cancel).toHaveBeenCalledTimes(2);
    // Idle, Ctrl+C is the browser's.
    await d.user.keyboard('{Control>}c{/Control}');
    expect(cancel).toHaveBeenCalledTimes(2);
  } finally {
    cancel.mockRestore();
  }
});

test('Clear and Ctrl+L empty the log; a running command stays', async () => {
  const d = await openDock();
  await run(d, 'pwd', 'Exit 0');
  await d.user.click(d.dock.getByRole('button', { name: 'Clear' }));
  expect(printed(d.log)).toEqual([]);
  expect(d.dock.getByRole('status').textContent).toBe('');
  expect(within(d.log).getByText(/Each command runs in a shell of its own/)).toBeTruthy();
  await run(d, 'pwd', 'Exit 0');
  await run(d, 'echo kept; sleep 30', 'Running');
  expect(printed(d.log)).toHaveLength(2);
  await d.user.keyboard('{Control>}l{/Control}');
  expect(printed(d.log)).toEqual([]);
  expect(d.dock.getByRole('status').textContent).toBe('Running');
  expect(within(d.log).getByText('echo kept; sleep 30')).toBeTruthy();
});

test('a refused command says why in the log, and the next starts from the Project folder again', async () => {
  const d = await openDock();
  await run(d, 'cd docs', 'Exit 0');
  const refuse = vi.spyOn(api, 'runCommand').mockRejectedValueOnce(new ApiError(409, 'the directory no longer exists'));
  try {
    await run(d, 'pwd', 'Failed');
    expect(within(d.log).getByRole('alert').textContent).toBe('the directory no longer exists');
    expect(folder(d.region)).toBe(DIR);
    await run(d, 'pwd', 'Exit 0');
    expect(printed(d.log)).toEqual([`${DIR}\n`]);
    expect(refuse.mock.calls.map(([, body]) => body.cwd)).toEqual([`${DIR}/docs`, undefined]);
  } finally {
    refuse.mockRestore();
  }
});

test('the header Terminal button closes an idle terminal at once, and confirms while a command runs', async () => {
  const d = await openDock();
  const toggle = screen.getByRole('button', { name: 'Terminal' });
  await run(d, 'pwd', 'Exit 0');
  await d.user.click(toggle);
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull());
  expect(screen.queryByRole('alertdialog')).toBeNull();

  await d.user.click(toggle);
  const dock = within(await screen.findByRole('region', { name: 'Terminal' }));
  await run({ user: d.user, dock, input: dock.getByRole('textbox', { name: 'Command' }) }, 'sleep 30', 'Running');
  await d.user.click(toggle);
  let confirm = within(await screen.findByRole('alertdialog'));
  expect(confirm.getByText('Close the terminal?')).toBeTruthy();
  expect(confirm.getByText('This stops the running command.')).toBeTruthy();
  await d.user.click(confirm.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(dock.getByRole('status').textContent).toBe('Running');

  await d.user.click(dock.getByRole('button', { name: 'Close terminal' }));
  confirm = within(await screen.findByRole('alertdialog'));
  await d.user.click(confirm.getByRole('button', { name: 'Close terminal' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull());
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
});

test("in another Project's Thread, the Terminal button moves an idle terminal at once and a busy one once confirmed", async () => {
  const d = await openDock();
  await run(d, 'pwd', 'Exit 0');
  await show(d.user, 't6', 'Tidy zsh startup');
  expect(screen.getByRole('button', { name: 'Terminal' }).getAttribute('aria-pressed')).toBe('true');
  await d.user.click(screen.getByRole('button', { name: 'Terminal' }));
  await waitFor(() =>
    expect(within(screen.getByRole('region', { name: 'Terminal' })).getByText('/home/user/dotfiles')).toBeTruthy(),
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // The moved terminal starts over: no log, and commands run in the new folder.
  let dock = within(screen.getByRole('region', { name: 'Terminal' }));
  expect(printed(dock.getByRole('log'))).toEqual([]);
  await run({ user: d.user, dock, input: dock.getByRole('textbox', { name: 'Command' }) }, 'pwd; sleep 30', 'Running');
  expect(printed(dock.getByRole('log'))).toEqual(['/home/user/dotfiles\n']);

  await show(d.user, 't3', 'Doctor: add terminal line');
  await d.user.click(screen.getByRole('button', { name: 'Terminal' }));
  const confirm = within(await screen.findByRole('alertdialog'));
  expect(confirm.getByText('Move the terminal?')).toBeTruthy();
  expect(
    confirm.getByText('This stops the running command, then moves the terminal to unified-agent-manager.'),
  ).toBeTruthy();
  await d.user.click(confirm.getByRole('button', { name: 'Move terminal' }));
  await waitFor(() => expect(within(screen.getByRole('region', { name: 'Terminal' })).getByText(DIR)).toBeTruthy());
  dock = within(screen.getByRole('region', { name: 'Terminal' }));
  expect(dock.getByRole('status').textContent).toBe('');
});

test('closing hands the header and focus back at once, and a Terminal press then opens a new dock', async () => {
  const d = await openDock();
  const toggle = screen.getByRole('button', { name: 'Terminal' });
  await d.user.click(d.dock.getByRole('button', { name: 'Close terminal' }));
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect(document.activeElement).toBe(toggle);
  // Nothing of it stays to be pressed.
  expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
  await d.user.click(toggle);
  const next = await screen.findByRole('region', { name: 'Terminal' });
  expect(next).not.toBe(d.region);
  expect(d.region.isConnected).toBe(false);
  expect(next.closest('[inert]')).toBeNull();
  expect(next.querySelector('[inert]')).toBeNull();
});

/** happy-dom lays nothing out: the dock takes the height it was given (else 320px) in a column of this height. */
function layOut(region: HTMLElement, column: number) {
  region.getBoundingClientRect = () =>
    new DOMRect(0, 0, 800, parseFloat(region.style.getPropertyValue('--nd-size')) || 320);
  Object.defineProperty(region.parentElement, 'clientHeight', { configurable: true, value: column });
  // Its computed padding is "" there, where a browser says "0px".
  region.parentElement!.style.padding = '0px';
}

test('the dock keeps its height across Threads and resizes from the keyboard', async () => {
  const d = await openDock();
  layOut(d.region, 768);
  const handle = d.dock.getByRole('separator', { name: 'Terminal' });
  handle.focus();
  await d.user.keyboard('{ArrowUp}{ArrowUp}');
  await waitFor(() => expect(localStorage.getItem('uam:bottom')).toBe('352'));
  expect(d.region.style.getPropertyValue('--nd-size')).toBe('352px');
  await show(d.user, 't4', 'Bump GitHub Actions pins');
  expect(screen.getByRole('region', { name: 'Terminal' })).toBe(d.region);
  expect(d.region.style.getPropertyValue('--nd-size')).toBe('352px');
  // A double click goes back to the height of the style sheet.
  await d.user.dblClick(d.dock.getByRole('separator', { name: 'Terminal' }));
  await waitFor(() => expect(d.region.style.getPropertyValue('--nd-size')).toBe(''));
  expect(localStorage.getItem('uam:bottom')).toBeNull();
});

test('in a short window the dock does not grow past what is left for the Thread above it', async () => {
  const d = await openDock();
  layOut(d.region, 500);
  const handle = d.dock.getByRole('separator', { name: 'Terminal' });
  handle.focus();
  await d.user.keyboard('{End}');
  expect(d.region.style.getPropertyValue('--nd-size')).toBe('340px');
  await d.user.keyboard('{ArrowUp}');
  expect(d.region.style.getPropertyValue('--nd-size')).toBe('340px');
  await d.user.keyboard('{Enter}');
  expect(d.region.style.getPropertyValue('--nd-size')).toBe('');
});

test('a drag on the dock edge hands focus back, and typing on the edge never reaches the composer', async () => {
  const d = await openDock();
  const handle = d.dock.getByRole('separator', { name: 'Terminal' });
  await d.user.pointer([
    { keys: '[MouseLeft>]', target: handle, coords: { clientY: 400 } },
    { target: handle, coords: { clientY: 340 } },
    { keys: '[/MouseLeft]', target: handle, coords: { clientY: 340 } },
  ]);
  expect(document.activeElement).toBe(d.input);
  handle.focus();
  await d.user.keyboard('zz');
  expect(composer().value).toBe('');
  expect(d.input.value).toBe('');
  expect(document.activeElement).toBe(handle);
});

test('the dock shows with the Thread only: Settings hides it and its command keeps running', async () => {
  const d = await openDock();
  await run(d, 'sleep 30', 'Running');
  await d.user.click(screen.getByRole('button', { name: 'Settings' }));
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings'));
  expect(d.region.isConnected).toBe(true);
  expect(d.region.hidden).toBe(true);
  await d.user.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(d.region.hidden).toBe(false));
  expect(d.dock.getByRole('status').textContent).toBe('Running');
});

test('turning Settings → Terminal off takes the dock and its command with it', async () => {
  const d = await openDock();
  await run(d, 'sleep 30', 'Running');
  d.mock.broadcast('settings', { settings: { send_default: 'steer', terminal: false } });
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull());
  expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
});

test('after Log out, signing in again in the same page brings back no dock for the old terminal', async () => {
  const spies = [
    vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true }),
    vi.spyOn(api, 'logout').mockResolvedValue(undefined),
    vi.spyOn(api, 'login').mockResolvedValue(undefined),
  ];
  try {
    const d = await openDock();
    await run(d, 'sleep 30', 'Running');
    await d.user.click(screen.getByRole('button', { name: 'Settings' }));
    await d.user.click(
      within(await screen.findByRole('navigation', { name: 'Settings sections' })).getByRole('button', {
        name: 'UAM and access',
        exact: true,
      }),
    );
    await d.user.click(await screen.findByRole('button', { name: 'Log out' }));
    await d.user.type(await screen.findByLabelText('Access token'), 'token{Enter}');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sign in to UAM' })).toBeNull());
    expect(document.querySelector('section[aria-label="Terminal"]')).toBeNull();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
