import assert from 'node:assert/strict';
import test from 'node:test';
import { messageStart, othersMessages, ownMessages } from '../src/lib/ownMessages.ts';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
const said = (id: string, minute: number, extra = {}) => ({ id, kind: 'user', time: at(minute), text: id, ...extra });
const ids = (messages) => messages.map((m) => m.id);

test('the messages of the user, oldest first, with those the service lists before their page is loaded', () => {
  const outline = [said('a', 1), said('b', 2), { id: 'task', kind: 'tool', time: at(2) }];
  const loaded = [said('b', 2), { id: 'r', kind: 'assistant', time: at(3), text: '' }, said('c', 4)];
  assert.deepEqual(ids(ownMessages(outline, loaded)), ['a', 'b', 'c']);
  // An older page, read from the record, comes before what the service lists; without a list the loaded ones stand.
  assert.deepEqual(ids(ownMessages(outline, [said('old', 0), ...loaded])), ['old', 'a', 'b', 'c']);
  assert.deepEqual(ids(ownMessages(undefined, loaded)), ['b', 'c']);
});

test('what UAM or another thread sent is no message of the user', () => {
  const messages = ownMessages(
    undefined,
    [
      said('peer', 1),
      said('own', 2),
      said('steer', 3, { delivery: 'steer' }),
      said('wake', 4),
      said('pipeline', 5),
      said('resume', 6),
      said('step', 7),
      said('last', 8),
    ],
    othersMessages([
      { user_item_id: 'peer', peer: { from: 't2' } },
      { user_item_id: 'own' },
      { user_item_id: 'wake', woke: [{}] },
      { user_item_id: 'pipeline', ci: {} },
      { user_item_id: 'resume', uam_prompt: 'resume' },
      { user_item_id: 'step', uam_prompt: 'constitution' },
      { user_item_id: 'last' },
      { state: 'working' },
    ]),
  );
  assert.deepEqual(ids(messages), ['own', 'last']);
});

test('the start of a message is one line of plain words, without what the service added for Spec Kit', () => {
  const list = [
    said('a', 1, { text: '# Fix **this**\n\n- and `that`' }),
    said('b', 2, {
      text: 'Export as CSV.\n\nBuild this with the Spec Kit skills of this project: specify and plan.',
    }),
    said('c', 3, { text: '' }),
  ];
  // The index has no text: the loaded messages say it.
  const index = list.map((item) => ({ ...item, text: undefined }));
  assert.deepEqual(
    ownMessages(undefined, index, [], list).map((m) => m.text),
    ['Fix this and that', 'Export as CSV.', ''],
  );
});

test('what UAM sent on its own is no message of the user, also when its turn is not marked', () => {
  const list = [
    'Build it',
    'Continue where you stopped; the last turn hit a rate limit.',
    '[uam] check gate: uam ran `make test`, and it failed.',
    'UAM restarted during your last turn. Go on.',
    'Continue where you stopped; the last turn hit me by surprise.',
  ].map((text, i) => ({ id: `u${i}`, kind: 'user' as const, time: `2026-12-25T09:00:0${i}Z`, text }));
  assert.deepEqual(
    ownMessages(undefined, list).map((m) => m.id),
    ['u0', 'u4'],
  );
});

test('the start of a message and of the reply that ends its turn, only from what is loaded', () => {
  const items = [
    said('a', 1, { text: '# Fix **this**\n\n- and `that`' }),
    { id: 'n', kind: 'assistant', time: at(2), text: 'I look first.' },
    said('s', 3, { delivery: 'steer' }),
    { id: 't', kind: 'tool', time: at(3) },
    { id: 'r', kind: 'assistant', time: at(4), text: '```ts\ndone\n```' },
    said('b', 5, { text: '' }),
  ];
  assert.deepEqual(messageStart(items, 'a'), { text: 'Fix this and that', reply: 'done' });
  assert.deepEqual(messageStart(items, 'b'), { text: undefined, reply: undefined });
  assert.deepEqual(messageStart(items, 'elsewhere'), {});
  // What the service added for Spec Kit is not the user's.
  const spec = said('c', 6, {
    text: 'Export as CSV.\n\nBuild this with the Spec Kit skills of this project: specify and plan.',
  });
  assert.deepEqual(messageStart([spec], 'c'), { text: 'Export as CSV.', reply: undefined });
});
