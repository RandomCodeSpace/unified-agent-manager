// The owner's Windows computer: the question before a command, its section in the work column, and its page in Settings.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type ComputerCommand, type ComputerStatus } from '../../src/api';
import { askForm, describedBy } from './ask';
import { composer, renderApp, wide } from './render';
import { openSettings, setting, toList, toPage } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const status = (extra: Partial<ComputerStatus> = {}): ComputerStatus => ({
  port: 9223,
  state: 'ready',
  computer: 'WORK-PC',
  user: 'me',
  powershell: '5.1.26100',
  has_key: true,
  rules: [{ text: 'Get-Date *' }],
  ...extra,
});

const command = (extra: Partial<ComputerCommand>): ComputerCommand => ({
  id: extra.command ?? 'c',
  at: new Date().toISOString(),
  thread_id: 't',
  thread: 'Menu page',
  computer: 'WORK-PC',
  command: 'c',
  decided: 'once',
  ended: 'done',
  exit: 0,
  ms: 240,
  ...extra,
});

/** Settings with the switch turned on, and the page open: its part of the connection. */
async function openPage(first?: ComputerStatus) {
  const read = vi.spyOn(api, 'computer');
  if (first) read.mockResolvedValue(first);
  const { user } = await openSettings('Features');
  await user.click(screen.getByRole('switch', { name: 'My computer' }));
  await toPage(user, 'Browser and computer');
  return { user, read, page: within(setting('my-computer-state')) };
}

test('the page shows the computer, and gives the script by Copy and by download', async () => {
  const saved = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  const { user, read, page } = await openPage();
  expect(await page.findByText(/^WORK-PC answers\. Commands run as me, in Windows PowerShell 5\.1.*\.$/)).toBeTruthy();
  expect(page.getByText('WORK-PC answers on port 9223.')).toBeTruthy();
  await user.click(page.getByRole('button', { name: 'Copy the script' }));
  expect(await page.findByRole('button', { name: 'Copied' })).toBeTruthy();
  expect(await navigator.clipboard.readText()).toContain('# UAM on your computer');
  await user.click(page.getByRole('button', { name: 'Download the script' }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

test.each<[ComputerStatus['state'], string]>([
  ['closed', 'Port 9223 does not answer'],
  ['no_answer', 'Port 9223 is open, but the script does not answer'],
  ['other', 'A different program answers on port 9223'],
  ['no_key', 'Your computer answers. UAM needs its key'],
  ['wrong_key', 'Your computer answers, but the key is wrong'],
])('%s has its own words', async (state, text) => {
  const { page } = await openPage(status({ state, computer: '' }));
  expect(await page.findByText(text)).toBeTruthy();
  expect(!!page.queryByRole('button', { name: 'Copy -R 9223:localhost:9223' })).toBe(state === 'closed');
});

test('the key goes in and never comes back, a refused change says why, and Remove asks first', async () => {
  const change = vi.spyOn(api, 'changeComputer').mockRejectedValueOnce(new Error('this is not the key'));
  const { user, page } = await openPage(status({ has_key: false, state: 'no_key' }));
  const field = await page.findByLabelText('Key', { selector: 'input' });
  expect(field.getAttribute('type')).toBe('password');
  await user.type(field, 'abc{Enter}');
  expect(await page.findByText(/this is not the key/)).toBeTruthy();
  change.mockResolvedValue(status());
  const key = within(setting('computer-key'));
  await user.click(key.getByRole('button', { name: 'Save' }));
  expect(await key.findByText('A key is saved.')).toBeTruthy();
  expect(change).toHaveBeenLastCalledWith({ key: 'abc' });
  await user.click(key.getByRole('button', { name: 'Change' }));
  expect((page.getByLabelText('Key', { selector: 'input' }) as HTMLInputElement).value).toBe('');
  await user.click(key.getByRole('button', { name: 'Cancel' }));
  const port = page.getByRole('spinbutton', { name: 'Port' });
  await user.clear(port);
  await user.type(port, '9333{Enter}');
  await waitFor(() => expect(change).toHaveBeenLastCalledWith({ port: 9333 }));
  await user.click(key.getByRole('button', { name: 'Remove…' }));
  const asks = within(await key.findByRole('group', { name: /^The saved key will be lost/ }));
  expect(change).toHaveBeenLastCalledWith({ port: 9333 });
  await user.click(asks.getByRole('button', { name: 'Remove the key' }));
  await waitFor(() => expect(change).toHaveBeenLastCalledWith({ key: '' }));
});

test('commands are added to the list and removed from it, with Undo except for an exact one', async () => {
  const { user, page } = await openPage();
  await page.findByText('WORK-PC answers on port 9223.');
  const rules = within(setting('computer-rules'));
  expect(rules.getByText('Only this text')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Add command' }));
  const form = () => within(rules.getByRole('form', { name: 'Allow a command' }));
  const field = form().getByRole('textbox', { name: 'Command' });
  expect(document.activeElement).toBe(field);
  await user.type(field, '* x{Enter}');
  expect((await form().findByRole('alert')).textContent).toContain('must name the program');
  await user.clear(field);
  await user.type(field, 'npm run *{Enter}');
  await user.click(await rules.findByRole('button', { name: 'Remove npm run *' }));
  await user.click(await rules.findByRole('button', { name: /^Undo/ }));
  expect(await rules.findByRole('button', { name: 'Remove npm run *' })).toBeTruthy();
  await user.click(rules.getByRole('button', { name: 'Remove Remove-Item C:\\Temp\\build\\*' }));
  await waitFor(() => expect(rules.queryByText('Remove-Item C:\\Temp\\build\\*')).toBeNull());
  expect(rules.queryByRole('button', { name: /^Undo/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Add command' }));
  await user.click(form().getByRole('button', { name: 'Cancel' }));
  expect(rules.queryByRole('textbox')).toBeNull();
});

test('What ran says how each command was decided and how it ended', async () => {
  const old = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
  const read = vi.spyOn(api, 'computerHistory').mockResolvedValue({
    commands: [
      command({ command: 'a', ended: undefined }),
      command({ command: 'b', decided: 'rule', rule: 'b *', ms: 12_000, exit: 3 }),
      command({ command: 'c', ended: 'timeout', ms: 20 }),
      command({ command: 'd', ended: 'lost' }),
      command({ command: 'e', ended: 'stopped' }),
      command({ command: 'f', decided: 'refused', ended: undefined, at: old }),
      command({ command: 'g', decided: 'none', ended: undefined }),
      command({ command: 'h', decided: 'waiting', ended: undefined }),
      command({ command: 'i', ended: 'errors' }),
      command({ command: 'j', ended: 'errors', exit: 2 }),
      command({ command: 'k', ended: 'running' }),
    ],
  });
  const { user } = await openPage(status());
  await toList(user, 'What ran');
  const history = within(setting('computer-history'));
  await waitFor(() => expect(history.getAllByRole('row')).toHaveLength(12));
  const ends = history
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('td, th')].slice(-2).map((cell) => cell.textContent));
  expect(ends).toEqual([
    ['you, once', 'runs'],
    ['the list', 'exit 3, 12 s'],
    ['you, once', 'time limit, < 0.1 s'],
    ['you, once', 'end not known'],
    ['you, once', 'stopped, 0.2 s'],
    ['refused', ''],
    ['did not run', ''],
    ['waits for you', ''],
    ['you, once', 'errors, 0.2 s'],
    ['you, once', 'errors, exit 2, 0.2 s'],
    ['you, once', 'can still run'],
  ]);
  // What runs now is said above, with the way to end it.
  expect(within(setting('my-computer-state')).getByText('1 command runs on WORK-PC now')).toBeTruthy();
  read.mockResolvedValue({ commands: [] });
  await user.type(screen.getByRole('searchbox', { name: 'Find a command' }), 'zz');
  expect(await history.findByText('No command has this text.')).toBeTruthy();
  expect(read).toHaveBeenLastCalledWith('zz', expect.anything());
  vi.spyOn(api, 'computerHistoryFile').mockRejectedValue(new Error('offline'));
  await user.click(screen.getByRole('button', { name: 'Download' }));
  expect((await history.findByRole('alert')).textContent?.trim()).toBe('Could not download the history: offline');
});

test('a page that cannot be read says so', async () => {
  vi.spyOn(api, 'computerHistory').mockRejectedValue(new Error('offline'));
  const read = vi.spyOn(api, 'computer').mockRejectedValue(new Error('offline'));
  const { user } = await openSettings('Features');
  await user.click(screen.getByRole('switch', { name: 'My computer' }));
  await user.click(await screen.findByRole('button', { name: 'Connect the computer' }));
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(await screen.findByText('Could not read the state of your computer: offline')).toBeTruthy();
  expect(await screen.findByText('Could not read the history: offline')).toBeTruthy();
});

async function openThread(kind: string) {
  history.replaceState(null, '', `/?computer=${kind}#task=t-computer`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  return renderApp();
}

test.each([
  ['Run once', { answers: [['Run once']] }],
  ['Always allow', { answers: [['Always allow']] }],
  ['Do not run', { reject: true }],
])('the question has the whole command, and %s answers it', async (name, body) => {
  const { user, mock } = await openThread('ask');
  const button = await screen.findByRole('button', { name });
  const card = within(button.closest('form')!);
  expect(card.getAllByText('Run this command on your computer?').length).toBeGreaterThan(0);
  expect(card.getByRole('group', { name: 'Command' }).textContent).toBe(
    "Start-Process ssh -ArgumentList '-N -L 5173:localhost:5173 you@server'",
  );
  // What a rule allows from now on belongs to its own button.
  const always = card.getByRole('button', { name: 'Always allow' });
  expect(describedBy(always)).toBe("Always allow adds Start-Process ssh -ArgumentList '-N -L * you@server'");
  expect(composer()).toBeNull();
  await user.keyboard('{Enter}');
  expect(mock.received).toHaveLength(0);
  await user.click(button);
  await waitFor(() => expect(mock.received).toHaveLength(1));
  expect(mock.received[0]).toMatchObject({ route: 'answer', session: 't-computer', body });
  await waitFor(() => expect(composer()).not.toBeNull());
});

test('a long command is there with all its lines', async () => {
  await openThread('long');
  const command = await screen.findByRole('group', { name: 'Command' });
  expect(command.textContent!.split('\n')).toHaveLength(40);
  expect(screen.getAllByText('Always allow adds this exact command.').length).toBeGreaterThan(0);
});

test('the next question starts at the top, and shows each space of the rule', async () => {
  const { user, mock } = await openThread('long');
  await screen.findByRole('group', { name: 'Command' });
  const area = () => askForm().querySelector('.nd-composer-above')!;
  area().scrollTop = 500;
  act(() =>
    mock.broadcast('interaction', {
      session_id: 't-computer',
      interaction: {
        id: 'uam-computer-2',
        kind: 'question',
        title: 'Command for your computer',
        detail: 'Get-Item  b',
        state: 'pending',
        time: new Date().toISOString(),
        questions: [
          {
            text: 'Run this command on your computer?\n\nAlways allow adds `Get-Item  *`',
            choices: ['Run once', 'Always allow'],
            custom: false,
          },
        ],
      },
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Run once' }));
  await waitFor(() => expect(screen.getByRole('group', { name: 'Command' }).textContent).toBe('Get-Item  b'));
  const rule = document.getElementById(
    screen.getByRole('button', { name: 'Always allow' }).getAttribute('aria-describedby')!,
  )!;
  expect(rule.textContent).toBe('Always allow adds Get-Item  *');
  expect(rule.className).toContain('whitespace-pre-wrap');
  expect(area().scrollTop).toBe(0);
});

test('the work column has the name and the number of commands', async () => {
  wide();
  await openThread('on');
  const section = within(await screen.findByRole('region', { name: 'Your computer' }));
  expect(section.getByText('WORK-PC')).toBeTruthy();
  expect(section.getByText('2 commands in this thread')).toBeTruthy();
});
