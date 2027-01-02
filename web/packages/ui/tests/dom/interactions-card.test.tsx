// A permission on the message field: what it would do, which button allows what, and what a stray key or press does not.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { Interaction } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { ProjectFolders } from '../../src/components/project/ProjectFolders';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { answers, ask, askForm, describedBy, openAsk } from './ask';
import { composer, off, openTask, readIt, said, wide } from './render';

// Each test gets a thread of its own: a spy that stays gives the next one what an earlier one answered.
afterEach(() => vi.restoreAllMocks());

const PATH = '/tmp/uam-fixture-probe.txt';
// The adapter's write detail: the path, a blank line, then the CLI's git patch as it sends it.
const PATCH = `diff --git a${PATH} b${PATH}\ncreate file mode 100644\nindex 0000000..0000000\n--- a/dev/null\n+++ b${PATH}\n@@ -1,0 +1,1 @@\n+hi\n`;
const once = { id: 'approve_once', label: 'Allow once', allow_once: true };
const sessionWide = {
  id: 'approve_session',
  label: 'Allow all reading of files in this session',
  hint: 'Allows every file read without asking until this Copilot session ends.',
};
const deny = { id: 'reject', label: 'Deny', reject: true };
const write: Interaction = {
  id: 'w',
  kind: 'permission',
  title: 'Write file',
  detail: `${PATH}\n\n${PATCH}`,
  state: 'pending',
  time: '2026-11-04T00:00:00Z',
  options: [once, deny],
};
const read: Interaction = { ...write, id: 'r', title: 'Read file', detail: 'reports/queue-tests.txt' };
const shell = (detail: string, more: Partial<Interaction> = {}): Interaction => ({
  ...write,
  id: 's',
  title: 'Run shell command',
  detail,
  ...more,
});
/** The text of a block of code, without the numbers of its lines. */
const codeOf = (block: Element) => {
  const copy = block.cloneNode(true) as Element;
  for (const number of copy.querySelectorAll('.nd-line-number')) number.remove();
  return copy.textContent;
};
/** The lines of the view that marks some of them. */
const lines = (place: Element) =>
  [...place.querySelectorAll('.nd-listing-line .nd-listing-text')].map((line) => line.textContent);
const commandText = () => codeOf(ask().getByRole('group', { name: 'Command' }));
const button = (name: string) => ask().getByRole('button', { name });
/** The words of the head of the field. */
const head = () => askForm().querySelector('.nd-live')!.textContent;

test('a write request shows its change as a diff: no git headers, and the path once', async () => {
  await openAsk(write);
  const table = await ask().findByRole('group', { name: /^Changes of/ });
  expect(table.textContent).toContain('hi');
  const change = ask().getByRole('region', { name: 'Proposed change' });
  // The parts of a path that is cut to its place are for the eye alone.
  for (const cut of change.querySelectorAll('[aria-hidden="true"]')) cut.remove();
  const text = change.textContent;
  for (const header of ['diff --git', 'index 0000000', '--- a/', '+++ b/', 'create file mode'])
    expect(text).not.toContain(header);
  expect(text.split(PATH).length - 1).toBe(1);
});

test('a write with no text hunk still names its path once, without headers', async () => {
  await openAsk({ ...write, detail: `${PATH}\n\ndiff --git a${PATH} b${PATH}\nnew file mode 100644\n` });
  const text = askForm().querySelector('[data-request]')!.textContent;
  expect(text).not.toContain('diff --git');
  expect(text.split(PATH).length - 1).toBe(1);
});

test('the head says the kind of request and what it would do, and names the form for a screen reader', async () => {
  await openAsk(shell('go test ./...'));
  expect(head()).toContain('Permission');
  expect(head()).toContain('Run a shell command');
  expect(ask().queryByText('Needs answer')).toBeNull();
  expect(askForm().getAttribute('aria-label')).toBe('Permission: Run a shell command');
  expect(commandText()).toBe('go test ./...');
});

test('a command breaks only at its spaces, so no line break splits a flag', async () => {
  const command = 'chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*';
  await openAsk(shell(command));
  expect(commandText()).toBe(command);
  // Each word is unbreakable, so the line can wrap only at its spaces.
  const words = [...askForm().querySelectorAll('pre .nd-code-word')].map((s) => s.textContent);
  expect(words).toEqual(command.split(' ').filter((word) => /\W/.test(word)));
});

test('paths in the Thread folder read relative to it, and a path outside it stays whole', async () => {
  const { unmount } = await openAsk(write, (thread) => (thread.workdir = '/tmp'));
  await ask().findByRole('group', { name: /^Changes of/ });
  const change = () => ask().getByRole('region', { name: 'Proposed change' }).textContent;
  expect(change()).toContain('uam-fixture-probe.txt');
  expect(change()).not.toContain(PATH);
  expect(head()).not.toContain('outside the project');
  unmount();
  const inside = await openAsk({ ...read, detail: '/tmp/notes/a.txt' }, (thread) => (thread.workdir = '/tmp'));
  expect(ask().getByText('notes/a.txt')).toBeTruthy();
  inside.unmount();
  await openAsk({ ...read, detail: '/etc/hosts' }, (thread) => (thread.workdir = '/tmp'));
  expect(ask().getByText('/etc/hosts')).toBeTruthy();
  expect(head()).toContain('Read a file outside the project');
});

test('a long command names what is dangerous in it with its lines, and a press on a line shows it', async () => {
  const command = ['set -eu', 'cd "$HOME"', 'rm -f ~/.zcompdump*', 'chmod 0644 ~/.zshrc', 'echo done'].join('\n');
  wide();
  const { user } = await openAsk(shell(command));
  expect(ask().getByText('5 lines, outside the project')).toBeTruthy();
  const reasons = ask()
    .getAllByRole('listitem')
    .map((li) => li.textContent);
  expect(reasons[0]).toContain('Deletes files');
  expect(reasons[0]).toContain('rm -f ~/.zcompdump*');
  expect(reasons[1]).toContain('Changes file permissions');
  // Its numbered lines come a moment later.
  await waitFor(() => expect(lines(askForm())).toEqual(command.split('\n')));
  await user.click(button('Changes file permissions: show line 4'));
  await waitFor(() =>
    expect(askForm().querySelector('.nd-listing-line[aria-current]')?.textContent).toContain('chmod 0644 ~/.zshrc'),
  );
  // A line is no answer. The marked line says to a screen reader why it is marked.
  expect(ask().getAllByText('Deletes files')).toHaveLength(2);
  // The right column has all of it, with the same lines marked.
  await user.click(button('Read it in the right column'));
  const reader = await screen.findByRole('region', { name: 'The command that waits' });
  await waitFor(() => expect(lines(reader)).toEqual(command.split('\n')));
  // The message field still asks.
  expect(button('Allow once')).toBeTruthy();
});

test('a short command has its dangers in one line, and one with none has no such line', async () => {
  const { unmount } = await openAsk(shell('chmod 0644 a.txt && rm -f b.txt'));
  expect(ask().getByText('Deletes files · Changes file permissions')).toBeTruthy();
  expect(ask().queryByRole('button', { name: 'Read it in the right column' })).toBeNull();
  unmount();
  await openAsk(shell('go test ./...'));
  expect(ask().queryByText(/Deletes files|Changes file permissions/)).toBeNull();
});

test('a command says the warning of Copilot and that it runs outside the sandbox', async () => {
  await openAsk(
    shell(
      'make release\n\nWarning: it publishes a package\n\nRequests to run outside the sandbox. It needs the network',
    ),
  );
  expect(commandText()).toBe('make release');
  expect(ask().getByText('Copilot warns: it publishes a package')).toBeTruthy();
  expect(ask().getByText(/^Runs outside the sandbox/)).toBeTruthy();
  expect(answers().at(-1)).toEqual({ name: 'Allow once', weight: 'neutral' });
});

test('an approval of UAM shows its words literally, the command folded, and nothing picked', async () => {
  const question = { text: 'Delete [branch](https://example.test)?', choices: ['Allow once'], custom: false };
  const asked: Interaction = {
    id: 'uam-approval-1',
    kind: 'question',
    title: 'Owner approval',
    state: 'pending',
    time: '2026-11-04T00:00:00Z',
    detail: 'git branch -D -- topic\n[commit](https://example.test)',
    questions: [question],
  };
  await openAsk(asked);
  expect(head()).toContain('The agent asks');
  expect(head()).toContain(question.text);
  expect(ask().queryByRole('link')).toBeNull();
  expect(ask().queryByRole('radio')).toBeNull();
  // Work can be lost, so the yes is not blue. Its place is the one of a permission's yes.
  expect(answers()).toEqual([
    { name: 'Decline', weight: 'neutral' },
    { name: 'Allow once', weight: 'neutral' },
  ]);
  const summary = ask().getByText('View command and affected work');
  expect(summary.closest('details')!.open).toBe(false);
  // A request that has just come takes no press for half a second.
  await waitFor(() => {
    fireEvent.click(summary);
    expect(summary.closest('details')!.open).toBe(true);
  });
  expect(summary.closest('details')!.querySelector('pre')!.textContent).toBe(asked.detail);
  // No Answer: the press on the button is the only way to agree.
  expect(ask().queryByRole('button', { name: /^Answer/ })).toBeNull();
});

test('a yes or no of UAM has its answers beside each other in the foot, each once, and sends the one that is pressed', async () => {
  const asks = (id: string, title: string, text: string, choices: string[]): Interaction => ({
    id,
    kind: 'question',
    title,
    state: 'pending',
    time: '2026-11-04T00:00:00Z',
    questions: [{ text, choices, custom: false }],
  });
  const budget = asks(
    'uam-approval-2',
    'Raise the budget',
    "Raise this thread's total budget from 90 to 180 credits? Previous spending still counts.\nAgent's reason: *More* tests.",
    ['Raise to 180 credits'],
  );
  const first = await openAsk(budget);
  expect(head()).toContain("Raise this thread's total budget from 90 to 180 credits?");
  // The head has the question, so the body has only what follows. The words of the agent are no Markdown.
  expect(ask().getByText('Previous spending still counts.')).toBeTruthy();
  expect(ask().getByText("Agent's reason: *More* tests.")).toBeTruthy();
  expect(answers()).toEqual([
    { name: 'Decline', weight: 'neutral' },
    { name: 'Raise to 180 credits', weight: 'primary' },
  ]);
  // As for each other question, the model and the permissions wait.
  expect(ask().queryByRole('button', { name: /^Model/ })).toBeNull();
  // A request that has just come takes no press for half a second.
  await waitFor(() => {
    const yes = ask().queryByRole('button', { name: 'Raise to 180 credits' });
    if (yes) fireEvent.click(yes);
    expect(first.sent()).toContainEqual({ answers: [['Raise to 180 credits']] });
  });
  first.unmount();
  const names = async (ix: Interaction) => {
    const { unmount } = await openAsk(ix);
    const all = answers().map((a) => a.name);
    unmount();
    return all;
  };
  // Its own Cancel is the no: there is no Decline beside it.
  expect(
    await names(asks('uam-confirm-1', 'Add a project', 'Add /srv/a as project "a"?', ['Add project', 'Cancel'])),
  ).toEqual(['Cancel', 'Add project']);
  const start = 'Start a new thread in project "a"? Its first message: go';
  expect(
    await names(asks('uam-confirm-2', 'Start a new thread', start, ['Use subagents instead', 'Start thread'])),
  ).toEqual(['Decline', 'Use subagents instead', 'Start thread']);
  expect(await names(asks('uam-confirm-3', 'Start a new thread', start, ['Decline', 'Start thread']))).toEqual([
    'Decline',
    'Start thread',
  ]);
});

const question = (text: string, choices: string[]): Interaction => ({
  id: 'q',
  kind: 'question',
  title: 'Question from Copilot',
  state: 'pending',
  time: '2026-11-04T00:00:00Z',
  questions: [{ text, choices, custom: false }],
});

test('the question has the weight of a title, and what it explains reads as text', async () => {
  const strong = async (text: string) => {
    const { unmount } = await openAsk(question(text, ['Yes', 'No']));
    const titles = [...askForm().querySelector('[data-request]')!.querySelectorAll('[data-strong]')]
      // The words of a choice button have a weight of their own.
      .filter((el) => !el.closest('.nd-offer'))
      .map((el) => el.textContent);
    // All of it names the choices.
    const names = document.getElementById(
      ask().getByRole('group', { name: /arm64/ }).getAttribute('aria-labelledby')!,
    )!;
    expect(names.textContent).toContain('arm64');
    expect(head()).toContain(text.slice(0, 12));
    unmount();
    return titles;
  };
  // The head has room for a short one.
  expect(await strong('Ship arm64 too?')).toEqual([]);
  expect(await strong('Which platforms?\n\nNotes:\n\n- arm64 has no tester')).toEqual(['Which platforms?']);
  // Many lines in one paragraph would be a wall of heavy text.
  expect(await strong(`${'Each platform is a job of four minutes. '.repeat(8)}Ship arm64 too?`)).toEqual([]);
});

test('a choice is named by its words alone, its inline code shows as code, and the options scroll', async () => {
  await openAsk(question('Delete `a.txt`?', ['Delete only `w1-probe.txt`', 'Keep it']));
  // The button keeps the choice's words as its name.
  const row = ask().getByRole('button', { name: said('Delete only `w1-probe.txt`') });
  expect(row.hasAttribute('aria-describedby')).toBe(false);
  expect(ask().queryByText(/again to answer/)).toBeNull();
  expect(row.querySelector('code')?.textContent).toBe('w1-probe.txt');
  expect(row.textContent).not.toContain('`');
  // The box of the field that scrolls has them.
  expect(askForm().querySelector('.nd-composer-above')!.contains(row)).toBe(true);
});

test('No stands first, then the wider yes, and Allow once last as the primary, whatever the order of the provider', async () => {
  // Older requests may still list the session grant first.
  for (const options of [
    [once, sessionWide, deny],
    [sessionWide, once, deny],
  ]) {
    const { unmount } = await openAsk({ ...read, options });
    expect(answers()).toEqual([
      { name: 'Deny', weight: 'neutral' },
      { name: 'Allow in this session', weight: 'neutral' },
      { name: 'Allow once', weight: 'primary' },
    ]);
    unmount();
  }
});

test('a wider grant says beside the buttons what it reaches, and that belongs to its button alone', async () => {
  await openAsk({ ...read, options: [once, sessionWide, deny] });
  expect(describedBy(button('Allow in this session'))).toBe('In this session: every file read');
  expect(describedBy(button('Allow once'))).toBeUndefined();
  expect(describedBy(button('Deny'))).toBeUndefined();
});

test('two wider grants are told apart: each scope has the words of its button', async () => {
  const here = { id: 'approve_location', label: 'Always allow here', hint: 'Saved for this project.' };
  await openAsk({ ...read, options: [once, sessionWide, here, deny] });
  expect(answers().map((b) => b.name)).toEqual(['Deny', 'Allow in this session', 'Always allow here', 'Allow once']);
  expect(describedBy(button('Always allow here'))).toBe(
    'Allow in this session: every file read\nAlways allow here: Saved for this project.',
  );
});

test('a scope that is too long for the foot stands above the text field, whole', async () => {
  const names = Array.from({ length: 24 }, (_, i) => `tool-${i}`).join(' or ');
  const hint = `Allows every ${names} command without asking until this Copilot session ends.`;
  await openAsk(shell('tool-0', { options: [once, { id: 'approve_session', label: 'Allow them', hint }, deny] }));
  const scope = `In this session: every ${names} command`;
  expect(describedBy(button('Allow in this session'))).toBe(scope);
  expect(askForm().querySelector('[data-request]')!.textContent).toContain(scope);
});

test('without a wider grant there is no scope note; Deny is neutral, not red', async () => {
  await openAsk(read);
  expect(ask().queryByText(/In this session/)).toBeNull();
  expect(answers()).toEqual([
    { name: 'Deny', weight: 'neutral' },
    { name: 'Allow once', weight: 'primary' },
  ]);
  expect(button('Deny').dataset.tone).toBeUndefined();
});

test('a risky request has no blue button', async () => {
  await openAsk(shell('rm -rf /', { options: [once, sessionWide, deny] }));
  expect(answers()).toEqual([
    { name: 'Deny', weight: 'neutral' },
    { name: 'Allow in this session', weight: 'neutral' },
    { name: 'Allow once', weight: 'neutral' },
  ]);
  expect(describedBy(button('Allow in this session'))).toContain('every file read');
});

test('a request for paths outside of the project never has the blue button, and a risky command in it says its risks', async () => {
  const paths = { ...read, title: 'Access paths outside the workspace', detail: '/home/user/x\n/home/user/y' };
  const plain = await openAsk(paths);
  expect(answers().at(-1)).toEqual({ name: 'Allow once', weight: 'neutral' });
  expect(ask().getByRole('group', { name: 'Details' }).textContent).toContain('/home/user/y');
  plain.unmount();
  const safe = await openAsk({ ...paths, detail: '/home/user/x\n\ntouch notes.txt' });
  expect(answers().at(-1)).toEqual({ name: 'Allow once', weight: 'neutral' });
  safe.unmount();
  await openAsk({ ...paths, detail: `${paths.detail}\n\nchmod 0644 ~/x && rm -f ~/y` });
  expect(ask().getByText('Deletes files · Changes file permissions')).toBeTruthy();
  expect(answers().at(-1)).toEqual({ name: 'Allow once', weight: 'neutral' });
});

test('a new permission request blocks stray Enter and Space, also when it takes the place of an answered one, and takes no press for a moment', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  const { mock } = await openAsk({ ...read, id: 'first' });
  const allow = () => button('Allow once');
  clock.mockReturnValue(ARRIVAL_GUARD_MS + 1);
  expect(fireEvent.keyDown(allow(), { key: 'Enter' })).toBe(true);

  const before = allow();
  mock.broadcast('interaction', { session_id: 't18', interaction: { ...read, id: 'first', state: 'expired' } });
  mock.broadcast('interaction', { session_id: 't18', interaction: { ...read, id: 'second' } });
  // New buttons, so that no press on the old one counts for them.
  await waitFor(() => expect(askForm().querySelector('[data-request]') && allow() !== before).toBe(true));
  for (const key of ['Enter', ' ']) {
    expect(fireEvent.keyDown(allow(), { key })).toBe(false);
    expect(fireEvent.keyUp(allow(), { key })).toBe(false);
  }
  expect(fireEvent.keyDown(allow(), { key: 'Tab' })).toBe(true);
  expect(askForm().hasAttribute('data-arrived')).toBe(true);
  await waitFor(() => expect(askForm().hasAttribute('data-arrived')).toBe(false), { timeout: 2 * ARRIVAL_GUARD_MS });
  clock.mockReturnValue(2 * ARRIVAL_GUARD_MS + 2);
  expect(fireEvent.keyDown(allow(), { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyUp(allow(), { key: ' ' })).toBe(true);
  // A key that is still down was for something else, at any time.
  expect(fireEvent.keyDown(allow(), { key: 'Enter', repeat: true })).toBe(false);
});

test('a double click on Allow once sends one decision', async () => {
  const { user, sent } = await openAsk(read);
  await user.dblClick(button('Allow once'));
  await waitFor(() => expect(askForm().querySelector('[data-request]')).toBeNull());
  expect(sent()).toEqual([{ decision: 'approve_once' }]);
});

test('Tab goes from the text field to No, to the wider yes and to yes', async () => {
  const { user } = await openAsk({ ...read, options: [once, sessionWide, deny] });
  const words = () => (document.activeElement as HTMLElement).firstChild?.textContent;
  button('Deny').focus();
  expect(words()).toBe('Deny');
  await user.tab();
  expect(words()).toContain('Allow in this session');
  await user.tab();
  expect(words()).toBe('Allow once');
});

test('of several requests one is open and the others have one line each; an answer opens the next at the same place', async () => {
  const { user, sent } = await openAsk([
    shell('python3 -m http.server', { id: 'one' }),
    shell('xvfb-run chromium', { id: 'two' }),
    { ...read, id: 'three' },
  ]);
  const rows = () =>
    within(ask().getByRole('list', { name: 'Other requests' }))
      .getAllByRole('button')
      .map((row) => row.textContent);
  expect(commandText()).toBe('python3 -m http.server');
  expect(head()).toContain('1 of 3');
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toContain('xvfb-run chromium');
  // A press opens another one, and the first stays in the list.
  await user.click(within(ask().getByRole('list', { name: 'Other requests' })).getAllByRole('button')[1]);
  expect(head()).toContain('3 of 3');
  expect(ask().getByText('reports/queue-tests.txt')).toBeTruthy();
  expect(rows()[0]).toContain('python3 -m http.server');
  await user.click(button('Allow once'));
  await waitFor(() => expect(head()).toContain('1 of 2'));
  expect(commandText()).toBe('python3 -m http.server');
  await user.click(button('Deny'));
  await waitFor(() => expect(commandText()).toBe('xvfb-run chromium'));
  expect(ask().queryByRole('list', { name: 'Other requests' })).toBeNull();
  expect(sent()).toEqual([{ decision: 'approve_once' }, { decision: 'reject' }]);
});

test('after an answer the focus goes to the message field, and to the form of the next request', async () => {
  const { user } = await openAsk([
    { ...read, id: 'one' },
    { ...question('Which one?', ['Red', 'Blue']), id: 'two' },
  ]);
  await user.click(button('Allow once'));
  await waitFor(() => expect(ask().queryByRole('button', { name: 'Red' })).toBeTruthy());
  await waitFor(() => expect(askForm().contains(document.activeElement)).toBe(true));
  expect(document.activeElement?.tagName).not.toBe('BUTTON');
  await readIt();
  await user.click(button('Red'));
  await waitFor(() => expect(document.activeElement).toBe(composer()));
});

test('a form without a text field takes the focus of the empty message field in whose place it comes', async () => {
  const { mock } = await openAsk({ ...read, id: 'one' });
  composer().focus();
  const several = question('Which one?', ['Red', 'Blue']);
  several.questions!.push({ text: 'Which size?', choices: ['Small', 'Large'], custom: false });
  mock.broadcast('interaction', { session_id: 't18', interaction: { ...read, id: 'one', state: 'expired' } });
  mock.broadcast('interaction', { session_id: 't18', interaction: { ...several, id: 'two' } });
  await waitFor(() => expect(document.activeElement).toBe(ask().getByRole('radio', { name: 'Red' })));
});

test('while a permission waits, a typed message goes to the agent at once and does not answer it', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  const { user, mock } = await openAsk(read);
  expect(composer().placeholder).toBe('Guide this turn…');
  await user.type(composer(), 'Look at the tests first{Enter}');
  await waitFor(() => expect(mock.received).toHaveLength(1));
  expect(mock.received[0].route).not.toBe('answer');
  expect(button('Allow once')).toBeTruthy();
});

test('typing /btw makes the field the form of a question aside, from the space after it on', async () => {
  const { user } = await openTask('t3');
  await user.type(composer(), '/');
  await screen.findByRole('listbox', { name: 'Commands' });
  const form = () => screen.queryByRole('form', { name: 'Ask aside: never sent to the agent' });
  await user.type(composer(), 'btw');
  // Alone it opens the asides of the thread.
  expect(form()).toBeNull();
  await user.type(composer(), ' ');
  expect(form()).toBeTruthy();
  await user.clear(composer());
  expect(form()).toBeNull();
});

test('while an answer is on its way the choices say they are disabled, so they stop looking pressable', async () => {
  const { user } = await openAsk(question('Which one?', ['Red', 'Blue']));
  const rows = () => ['Red', 'Blue'].map((name) => off(button(name)));
  expect(rows()).toEqual([false, false]);
  const real = window.fetch;
  window.fetch = () => new Promise(() => {});
  onTestFinished(() => {
    window.fetch = real;
  });
  await user.click(button('Red'));
  await waitFor(() => expect(rows()).toEqual([true, true]));
});

test('folder grants have a distinct scope and leave a pending path request unanswered', async () => {
  const { user, unmount } = await openAsk(
    { ...read, path_access: 'shell', options: [{ ...once, allow_once: false }, deny] },
    (thread) => (thread.capabilities.directory_grants = true),
  );
  expect(ask().queryByText('Manage folder access')).toBeNull();
  unmount();
  void user;
  const real = window.fetch;
  const changes: unknown[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const page = await openAsk(
    { ...read, path_access: 'shell' },
    (thread) => (thread.capabilities.directory_grants = true),
  );
  const mocked = window.fetch;
  window.fetch = async (input, init) => {
    if (!String(input).includes('/directories')) return mocked(input, init);
    if (!init?.method || init.method === 'GET')
      return json({ directories: [], project_id: 'p', project_directories: ['/existing'] });
    changes.push([String(input).replace(/^.*\/api\//, ''), init.method, JSON.parse(String(init.body ?? '{}'))]);
    return json({ directories: changes.length === 1 ? ['/shared'] : [] });
  };
  onTestFinished(() => {
    window.fetch = real;
  });
  await page.user.click(button('Manage folder access'));
  const input = await screen.findByRole('textbox', { name: 'Additional folder' });
  expect(screen.getByText(/Answer the current request separately/)).toBeTruthy();
  fireEvent.change(input, { target: { value: '/shared' } });
  fireEvent.click(screen.getByText('Allow for this thread'));
  await screen.findByText('/shared');
  fireEvent.click(screen.getByRole('button', { name: 'Revoke project access to /existing' }));
  await screen.findByText(/Grant removed/);
  expect(changes).toHaveLength(2);
  expect(page.sent()).toEqual([]);
  expect(button('Allow once')).toBeTruthy();
});

test('a project folder selected by browsing survives a failed grant and reports deferred access on retry', async () => {
  const api = {
    directoryAccess: vi.fn().mockResolvedValue({ directories: [] }),
    listDirs: vi.fn().mockResolvedValue({ path: '/shared', parent: '/', entries: [] }),
    changeDirectory: vi
      .fn()
      .mockRejectedValueOnce(new Error('Thread busy'))
      .mockResolvedValueOnce({ directories: ['/shared'], deferred: 1 }),
  };
  render(
    <ApiContext value={api as never}>
      <ProjectFolders
        project={{ id: 'p', name: 'p', dir: '/p', created_at: '', badge: { text: 'P', color: 'blue' } }}
        onTyped={vi.fn()}
      />
    </ApiContext>,
  );
  const input = await screen.findByRole('textbox', { name: 'Path of one more folder' });
  await waitFor(() => expect(input).toHaveProperty('disabled', false));
  fireEvent.click(screen.getByText('Browse'));
  const use = await screen.findByRole('button', { name: 'Use this folder' });
  await waitFor(() => expect(use).toHaveProperty('disabled', false));
  fireEvent.click(use);
  expect((input as HTMLInputElement).value).toBe('/shared');
  fireEvent.click(screen.getByRole('button', { name: 'Allow for all threads' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Thread busy');
  expect((input as HTMLInputElement).value).toBe('/shared');
  fireEvent.click(screen.getByRole('button', { name: 'Allow for all threads' }));
  await screen.findByText(/Reopen affected threads/);
  expect(api.changeDirectory).toHaveBeenCalledWith('projects', 'p', 'grant', '/shared');
  expect(screen.getByRole('button', { name: 'Revoke access to /shared' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
