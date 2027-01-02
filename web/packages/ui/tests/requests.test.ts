// What the form of a waiting request says: its kind and title, what a permission reaches, and which button allows what.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  confirmChoices,
  confirmText,
  hostKey,
  permissionButtons,
  permissionFacts,
  requestHead,
  shapeOf,
  usesMessageField,
} from '../src/lib/requests.ts';
import type { Interaction, Question } from '../src/api';

const ask = (more: Partial<Interaction>): Interaction =>
  ({ id: 'r1', kind: 'question', title: 'Question from Copilot', state: 'pending', time: '', ...more }) as Interaction;
const asks = (...questions: Partial<Question>[]) => ask({ questions: questions as Question[] });
const permission = (title: string, detail = '', more: Partial<Interaction> = {}) =>
  ask({ kind: 'permission', title, detail, ...more });
const session = (what: string) => `Allows ${what} without asking until this Copilot session ends.`;

test('each kind of request has its own form', () => {
  const shapes: [string, Interaction][] = [
    ['permission', permission('Run shell command')],
    ['plan', ask({ kind: 'plan_review' })],
    ['secret', ask({ secret: { input: 'secret' } } as Partial<Interaction>)],
    ['browser', ask({ id: 'uam-browser-1' })],
    ['computer', ask({ id: 'uam-computer-1', options: [{ id: 'once', label: 'Run once' }] })],
    ['confirm', ask({ id: 'uam-approval-1' })],
    ['confirm', ask({ id: 'uam-confirm-1' })],
    ['link', ask({ elicitation: { mode: 'url', source: 'release-mcp' } } as Partial<Interaction>)],
    ['fields', ask({ elicitation: { mode: 'form', source: 'release-mcp' } } as Partial<Interaction>)],
    ['fields', ask({ options: [{ id: 'save', label: 'Save' }] })],
    ['several', asks({ text: 'One?' }, { text: 'Two?' })],
    ['choice', asks({ text: 'One?' })],
  ];
  for (const [shape, ix] of shapes) assert.equal(shapeOf(ix), shape);
});

test('only an answer in words, or feedback on a plan, is typed in the message field', () => {
  assert.equal(usesMessageField(asks({ text: 'Which?', custom: true })), true);
  assert.equal(usesMessageField(asks({ text: 'Which?', choices: ['A'] })), false);
  assert.equal(usesMessageField(asks({ text: 'One?', custom: true }, { text: 'Two?', custom: true })), false);
  assert.equal(usesMessageField(ask({ kind: 'plan_review' })), true);
  assert.equal(usesMessageField(permission('Read file')), false);
});

test('a permission says what it does and that it goes outside the project', () => {
  const roots = ['/home/user/app'];
  const read = (ix: Interaction) => {
    const facts = permissionFacts(ix, roots);
    return { facts, title: requestHead(ix, { outside: facts.outside }).title };
  };
  const inside = read(permission('Write file', '/home/user/app/src/a.ts\n\ndiff --git a/a b/a\n'));
  assert.equal(inside.title, 'Write a file');
  assert.equal(inside.facts.write?.path, 'src/a.ts', 'a path in the folder reads relative to it');
  assert.equal(inside.facts.risky, false);

  const away = read(permission('Write file', '/etc/hosts\n\n\ndiff --git a/etc/hosts b/etc/hosts\n'));
  assert.equal(away.title, 'Write a file outside the project');
  assert.equal(away.facts.write?.path, '/etc/hosts');
  assert.equal(away.facts.risky, true);

  const pathWrite = read({
    ...permission('Write a file outside the project', '/home/user/.config/zsh/aliases.zsh'),
    path_access: 'write',
  });
  assert.equal(pathWrite.facts.outside, true);
  assert.equal(pathWrite.facts.risky, true);

  const readAway = read(permission('Read file', '/etc/hosts'));
  assert.equal(readAway.title, 'Read a file outside the project');
  assert.equal(readAway.facts.risky, true);
  assert.equal(read(permission('Read file', 'notes.md')).title, 'Read a file');

  const address = 'https://example.com/a';
  assert.equal(read(permission('Fetch URL', address)).facts.risky, false);
  const outside = `${address}\n\nRequests to run outside the sandbox. It needs the net.`;
  assert.equal(read(permission('Fetch URL', outside)).facts.risky, true);

  const clean = read(permission('Run shell command', 'rm -rf dist'));
  assert.equal(clean.title, 'Run a shell command');
  assert.equal(clean.facts.risky, true);

  const paths = read(permission('Access paths outside the workspace', '/etc/hosts\n\ncat /etc/hosts'));
  assert.equal(paths.facts.text, '/etc/hosts');
  assert.equal(paths.facts.shell?.command, 'cat /etc/hosts');
  assert.equal(paths.facts.outside, true);
  assert.equal(paths.facts.risky, true);

  assert.equal(read(permission('Use a tool of a new server', 'x')).title, 'Use a tool of a new server');
});

test('the head names who asks', () => {
  assert.deepEqual(requestHead(permission('Run shell command'), { agent: 'Reviewer' }), {
    kind: 'Permission from Reviewer',
    title: 'Run a shell command',
  });
  assert.equal(requestHead(asks({ text: 'Which **one**?' }), {}).kind, 'Question');
  assert.deepEqual(
    requestHead(
      ask({
        title: 'Form from release-mcp',
        detail: 'Name the release\nIt is public.',
        elicitation: { mode: 'form', source: 'release-mcp' },
      } as Partial<Interaction>),
      {},
    ),
    { kind: 'Form from release-mcp', title: 'Name the release' },
  );
  const git = { secret: { input: 'secret', program: 'git' }, questions: [{ text: 'Password for x:' }] };
  assert.deepEqual(requestHead(ask(git as Partial<Interaction>), {}), { kind: 'git asks', title: 'Password for x:' });
});

test('a question is its own title while it is short, else its header or its first line', () => {
  const title = (question: Partial<Question>) => requestHead(asks(question), {}).title;
  assert.equal(title({ text: 'Which **one**?', header: 'Pick' }), 'Which one?');
  const long = `Which one should it be, ${'and why, '.repeat(12)}in the end?`;
  assert.equal(title({ text: long, header: 'Pick' }), 'Pick');
  assert.equal(title({ text: 'First line.\n\nMore of it.' }), 'First line.');
  const two = ask({ title: 'Release', questions: [{ text: 'One?' }, { text: 'Two?' }] as Question[] });
  assert.equal(requestHead(two, {}).title, 'Release');
});

test('each button of a permission has its place and says its own scope', () => {
  const options = [
    { id: 'approve_session', label: 'Allow all rm commands in this session', hint: session('every rm command') },
    { id: 'approve_once', label: 'Allow once', allow_once: true },
    { id: 'approve_project', label: 'Always allow here', hint: 'Saved for this project.' },
    { id: 'reject', label: 'Deny', reject: true },
  ];
  const { no, wider, yes } = permissionButtons(options, false);
  assert.deepEqual(
    no.map((b) => [b.words, b.scope, b.primary]),
    [['Deny', undefined, false]],
  );
  assert.deepEqual(
    wider.map((b) => [b.words, b.scope, b.primary]),
    [
      ['Allow in this session', 'In this session: every rm command', false],
      ['Always allow here', 'Saved for this project.', false],
    ],
  );
  assert.deepEqual([yes?.words, yes?.scope, yes?.primary], ['Allow once', undefined, true]);
  assert.equal(permissionButtons(options, true).yes?.primary, false, 'a risky one has no blue button');
});

test('an option that counts for longer is never the yes at the place of Send', () => {
  const { yes, wider } = permissionButtons([{ id: 'always', label: 'Always allow' }], false);
  assert.equal(yes, undefined);
  assert.deepEqual(
    wider.map((b) => [b.words, b.primary]),
    [['Always allow', false]],
  );
});

test("ssh's question about an unknown server reads as the server and its key", () => {
  const text =
    "The authenticity of host 'build.example.org' can't be established.\n" +
    'ED25519 key fingerprint is SHA256:abc.\nThis key is not known by any other names.\n' +
    'Are you sure you want to continue connecting (yes/no)?';
  assert.deepEqual(hostKey(text), {
    server: 'build.example.org',
    kind: 'ED25519',
    key: 'SHA256:abc',
    more: 'This key is not known by any other names.',
  });
  assert.equal(hostKey('Password:'), null);
});

test('an approval of UAM has names and paths, never Markdown', () => {
  const text = 'Delete [branch](https://example.test)?';
  const approval = { ...asks({ text, choices: ['Allow once'] }), id: 'uam-approval-1', title: 'Delete a branch' };
  assert.deepEqual(requestHead(approval, {}), { kind: 'The agent asks', title: text });
  assert.deepEqual(requestHead(approval, { agent: 'a subagent' }), { kind: 'A subagent asks', title: text });
  // The head has no room for a long one: it says what it is about, and the body has the question.
  const long = { ...approval, questions: [{ text: `Delete ${'x'.repeat(80)}?`, custom: false }] };
  assert.equal(requestHead(long, {}).title, 'Delete a branch');
});

test('what UAM asks has the question, what follows from it, and the words of the agent', () => {
  assert.deepEqual(
    confirmText("Raise it from 90 to 180 credits? Other limits stay.\nAgent's reason: Is it enough? No."),
    ['Raise it from 90 to 180 credits?', 'Other limits stay.', "Agent's reason: Is it enough? No."],
  );
  assert.deepEqual(confirmText('Start a new thread in "a?b", on Mock? It runs here. Its first message: go'), [
    'Start a new thread in "a?b", on Mock?',
    'It runs here.',
    'Its first message: go',
  ]);
  assert.deepEqual(confirmText('No question mark'), ['No question mark']);
});

test('what UAM asks has one yes, and a no of its own needs no second one', () => {
  const of = (choices: string[], detail?: string) =>
    confirmChoices({ ...asks({ text: 'Do it?', choices }), id: 'uam-confirm-1', detail });
  assert.deepEqual(of(['Add project', 'Cancel']), { yes: 'Add project', no: ['Cancel'], declines: true, risky: false });
  assert.deepEqual(of(['Use subagents instead', 'Start thread']), {
    yes: 'Start thread',
    no: ['Use subagents instead'],
    declines: false,
    risky: false,
  });
  assert.deepEqual(of(['Decline', 'Start thread']).declines, true);
  assert.equal(of(['Delete routine', 'Cancel']).risky, true);
  assert.equal(of(['Allow once'], 'git branch -D -- topic').risky, true);
});
