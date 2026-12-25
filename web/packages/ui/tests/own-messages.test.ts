import assert from 'node:assert/strict';
import test from 'node:test';
import {
  drawnTurns,
  markOf,
  messageAt,
  messageStart,
  othersMessages,
  ownMessages,
  railMarks,
} from '../src/lib/ownMessages.ts';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
const said = (id: string, minute: number, extra = {}) => ({ id, kind: 'user', time: at(minute), text: id, ...extra });
const ids = (messages) => messages.list.map((m) => m.id);

test('the messages of the user, oldest first, with those the service lists before their page is loaded', () => {
  const outline = [said('a', 1), said('b', 2), { id: 'task', kind: 'tool', time: at(2) }];
  const loaded = [said('b', 2), { id: 'r', kind: 'assistant', time: at(3), text: '' }, said('c', 4)];
  assert.deepEqual(ids(ownMessages(outline, loaded)), ['a', 'b', 'c']);
  // An older page, read from the record, comes before what the service lists; without a list the loaded ones stand.
  assert.deepEqual(ids(ownMessages(outline, [said('old', 0), ...loaded])), ['old', 'a', 'b', 'c']);
  assert.deepEqual(ids(ownMessages(undefined, loaded)), ['b', 'c']);
});

test('what UAM or another thread sent is no message of the user, and each turn counts to the last one before it', () => {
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
  assert.deepEqual(
    [...messages.place],
    [
      ['peer', -1],
      ['own', 0],
      ['wake', 0],
      ['pipeline', 0],
      ['resume', 0],
      ['step', 0],
      ['last', 1],
    ],
  );
});

test('the drawn turns change when a message or the first step under one comes, not with each step', () => {
  const step = (id: string) => ({ id, kind: 'tool', time: at(3) });
  const turns = drawnTurns([step('t0'), step('t1'), said('a', 1), step('t2'), said('b', 2)]);
  assert.deepEqual(turns, ['reply', 'a', 'reply', 'b']);
  assert.deepEqual(drawnTurns([step('t1'), said('a', 1), step('t2'), step('t3'), said('b', 2)]), turns);
  assert.deepEqual(drawnTurns([said('b', 2), { id: 'n', kind: 'notice', time: at(3) }]), ['b']);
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

test('neighbours share a mark when the height has no room for one each, and every message keeps its own part of it', () => {
  assert.deepEqual(railMarks(8, 700), { marks: 8, pitch: 10 });
  assert.deepEqual(railMarks(100, 700), { marks: 100, pitch: 7 });
  assert.deepEqual(railMarks(367, 700), { marks: 175, pitch: 4 });
  assert.deepEqual(railMarks(9, 0), { marks: 0, pitch: 4 });
  for (const count of [8, 100, 367, 2000]) {
    const { marks, pitch } = railMarks(count, 700);
    const shared = Array.from({ length: count }, (_, i) => markOf(i, count, marks));
    // In order, none left out, and none past the last.
    assert.deepEqual(new Set(shared), new Set(Array.from({ length: marks }, (_, i) => i)));
    assert.deepEqual(
      shared,
      [...shared].sort((a, b) => a - b),
    );
    // The middle of a message's part of the rail is that message.
    const length = marks * pitch;
    for (let i = 0; i < count; i++) assert.equal(messageAt(((i + 0.5) / count) * length, count, length), i);
    assert.equal(messageAt(-5, count, length), 0);
    assert.equal(messageAt(length + 5, count, length), count - 1);
  }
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
    ownMessages(undefined, list).list.map((m) => m.id),
    ['u0', 'u4'],
  );
});
