import assert from 'node:assert/strict';
import test from 'node:test';
import { choiceAnswer, decisionAnswer, rowRequest } from '../src/lib/ask.ts';

const options = [
  { id: 'deny', label: 'Deny', reject: true },
  { id: 'session', label: 'Allow all go commands in this session', hint: 'Allows every go command.' },
  { id: 'once', label: 'Allow once', allow_once: true },
];
const row = (ask, extra = {}) =>
  rowRequest({
    ask: ask && { id: 'r1', kind: 'permission', title: 'Run shell command', options, ...ask },
    workdir: '/work/project',
    capabilities: { permissions: true, questions: true },
    ...extra,
  } as never);
const says = (r) => r?.buttons.map((b) => `${b.option.label}: ${b.variant}`);

test('a harmless command is allowed from the list, as in the thread', () => {
  const r = row({ detail: 'go test ./...' });
  assert.deepEqual([r?.id, r?.risk, r?.review], ['r1', '', false]);
  assert.deepEqual(says(r), [
    'Deny: secondary',
    'Allow all go commands in this session: warning',
    'Allow once: primary',
  ]);
  assert.deepEqual(decisionAnswer(r!.buttons[2].option), { decision: 'once' });
});

test('a risky command has no blue button', () => {
  assert.equal(says(row({ detail: 'rm -r /work/project/a' }))?.at(-1), 'Allow once: secondary');
  assert.equal(says(row({ detail: 'ls', warned: true }))?.at(-1), 'Allow once: secondary');
  for (const detail of ['git clean -fdx', 'git -C . reset --hard', 'git nuke', '$TOOL a', 'echo "a'])
    assert.equal(says(row({ detail }))?.at(-1), 'Allow once: secondary', detail);
  assert.equal(
    row({ title: 'Fetch URL', detail: 'https://example.com', unsandboxed: true })?.risk,
    'Runs outside the sandbox',
  );
});

test('nobody allows a text that is cut: only Deny and a way to the thread stay', () => {
  const r = row({ detail: 'go test …', cut: true });
  assert.equal(r?.review, true);
  assert.deepEqual(says(r), ['Deny: secondary']);
  assert.equal(row({ detail: 'ls', options: undefined })?.review, true);
});

test('a question gives its choices as the answer needs them', () => {
  const ask = { kind: 'question', title: 'Which one?', options: undefined };
  const r = row({ ...ask, choices: ['Blue (Recommended) — as now', 'Red'], multiple: true });
  assert.equal(r?.review, false);
  assert.deepEqual(
    [r?.choices[0].label, r?.choices[0].consequence, r?.choices[0].recommended],
    ['Blue', 'as now', true],
  );
  assert.deepEqual(choiceAnswer([r!.choices[0].choice]), { answers: [['Blue (Recommended) — as now']] });
  assert.equal(row({ ...ask, custom: true })?.review, false);
  for (const left of [{ choices: ['1'], more_choices: 2 }, { fields: 2 }, {}, { choices: ['1'], cut: true }])
    assert.equal(row({ ...ask, ...left })?.review, true);
});

test('an older service, or an agent that takes no answers from here, offers nothing', () => {
  assert.equal(row(undefined), null);
  assert.equal(row({ id: undefined }), null);
  const r = row({ detail: 'ls' }, { capabilities: { permissions: false, questions: false } });
  assert.deepEqual([r?.review, r?.buttons], [true, []]);
});
