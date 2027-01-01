import assert from 'node:assert/strict';
import test from 'node:test';
import { answerFromComposer, choiceParts } from '../src/lib/answer.ts';
import { askedRow } from '../src/lib/askWords.ts';
import { ROW_TEXT } from '../src/lib/rowReason.ts';

const options = [
  { id: 'deny', label: 'Deny', reject: true },
  { id: 'session', label: 'Allow all go commands in this session', hint: 'Allows every go command.' },
  { id: 'once', label: 'Allow once', allow_once: true },
];
const list = (ask, extra = {}, fits = ROW_TEXT) =>
  askedRow(
    {
      ask: ask && { id: 'r1', kind: 'permission', title: 'Run shell command', options, ...ask },
      workdir: '/work/project',
      capabilities: { permissions: true, questions: true },
      ...extra,
    } as never,
    fits,
  );
const row = (ask, extra = {}) => list(ask, extra)?.request ?? null;

test('a harmless command is allowed from the list, as in the thread', () => {
  const { request: r, buttons } = list({ detail: 'go test ./...' })!;
  assert.deepEqual([r?.id, r?.risk, r?.review], ['r1', '', false]);
  const { no, wider, yes } = r!.buttons!;
  assert.deepEqual(
    [...no, ...wider, yes].map((b) => [b.words, b.primary, b.scope]),
    [
      ['Deny', false, undefined],
      ['Allow all go commands in this session', false, 'Allows every go command.'],
      ['Allow once', true, undefined],
    ],
  );
  assert.deepEqual(buttons, [
    { value: 'answer:deny', label: 'Deny', primary: undefined },
    { value: 'answer:once', label: 'Allow once', primary: true },
  ]);
});

test('a risky command has no blue button', () => {
  const secondary = (ask) =>
    assert.deepEqual(
      list(ask)?.buttons.at(-1),
      { value: 'answer:once', label: 'Allow once', primary: undefined },
      ask.detail,
    );
  secondary({ detail: 'ls', warned: true });
  for (const detail of ['chmod +x a', 'mv a b', 'echo a > b']) secondary({ detail });
  // What cannot be taken back, or what the text does not tell, is not one press away in a list.
  for (const detail of [
    'rm -r /work/project/a',
    'git clean -fdx',
    'git -C . reset --hard',
    'git nuke',
    '$TOOL a',
    'echo "a',
  ])
    assert.deepEqual(
      list({ detail })?.buttons.map((button) => button.label),
      ['Review'],
      detail,
    );
  assert.equal(
    row({ title: 'Fetch URL', detail: 'https://example.com', unsandboxed: true })?.risk,
    'Runs outside the sandbox',
  );
  secondary({ title: 'Write file', detail: '/etc/hosts' });
  assert.equal(row({ title: 'Write file', detail: '/etc/hosts' })?.risk, 'Outside the project');
  assert.equal(list({ detail: 'go test ./...' }, { stage: 'settled' }), null);
});

test('nobody allows a text that the row does not show whole: only the way to the thread stays', () => {
  const offers = (detail: string, more = {}, fits?: number) => {
    const { request, buttons } = list({ detail, ...more }, {}, fits)!;
    assert.equal(request!.review, !request!.buttons, detail);
    if (!request!.buttons) {
      assert.deepEqual(buttons, [{ value: 'open-request', label: 'Review' }], detail);
      return 0;
    }
    const { no, wider, yes } = request!.buttons;
    return no.length + wider.length + Number(!!yes);
  };
  const line = `echo ${'a'.repeat(115)}`;
  assert.deepEqual([offers('go test ./...'), offers(`${line}\n`)], [3, 3]);
  assert.equal(offers('go test …', { cut: true }), 0);
  assert.equal(offers('echo a\nmake'), 0);
  assert.equal(offers('echo a\rmake'), 0);
  assert.equal(offers(`${line}a`), 0);
  assert.equal(offers(line, {}, 40), 0, 'a narrow row shows less');
  assert.equal(offers(`echo ${'字'.repeat(60)}`), 0, 'a wide letter takes two places');
  assert.equal(offers(`echo ${'字'.repeat(40)}`), 3);
  assert.equal(offers('echo a\u200bb'), 0, 'a sign that draws nothing');
  assert.deepEqual(
    askedRow(
      {
        ask: { id: 'r1', kind: 'permission', title: 'Run shell command', options, detail: 'go test ./...' },
        workdir: '/work/project',
        capabilities: { permissions: true, questions: true },
      } as never,
      ROW_TEXT,
      true,
    )!.buttons,
    [{ value: 'open-request', label: 'Review' }],
    'a row in a card has no line for it',
  );
  assert.equal(offers('ls', { options: undefined }), 0);
  assert.equal(offers('', { title: `Run MCP tool ${'a'.repeat(120)}` }), 0);
});

test('a question gives its choices as the answer needs them', () => {
  const ask = { kind: 'question', title: 'Which one?', options: undefined };
  const choices = ['Blue (Recommended) — as now', 'Red'];
  const r = row({ ...ask, choices, multiple: true });
  assert.equal(r?.review, false);
  const { label, consequence, recommended } = choiceParts(choices[0]);
  assert.deepEqual([label, consequence, recommended], ['Blue', 'as now', true]);
  assert.deepEqual(answerFromComposer({}, '', [choices[0]]), [['Blue (Recommended) — as now']]);
  assert.equal(row({ ...ask, custom: true })?.review, false);
  for (const left of [
    { choices: ['1'], more_choices: 2 },
    { fields: 2 },
    {},
    { choices: ['1'], cut: true },
    { choices: ['1'], title: 'a'.repeat(121) },
  ]) {
    const all = list({ ...ask, ...left });
    assert.equal(all?.request?.review, true);
    assert.deepEqual(all?.buttons, [{ value: 'open-request', label: 'Answer' }]);
  }
});

test('an older service, or an agent that takes no answers from here, offers nothing', () => {
  assert.equal(row(undefined), null);
  assert.equal(row({ id: undefined }), null);
  const r = row({ detail: 'ls' }, { capabilities: { permissions: false, questions: false } });
  assert.deepEqual([r?.review, r?.buttons], [true, undefined]);
});
