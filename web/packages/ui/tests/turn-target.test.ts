import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../src/api/types-session.ts';
import { findTurn } from '../src/lib/turnTarget.ts';

const at = (min: number, s = 0) => new Date(Date.UTC(2026, 11, 1, 8, min, s)).toISOString();
const user = (id: string, min: number, text: string, over: Partial<Item> = {}): Item => ({
  id,
  kind: 'user',
  text,
  time: at(min),
  ...over,
});
const reply = (id: string, min: number): Item => ({ id, kind: 'assistant', text: 'ok', time: at(min, 30) });
const items = [
  user('u1', 1, 'first'),
  reply('a1', 1),
  user('u2', 2, 'fix  the\nredraw'),
  reply('a2', 2),
  user('u3', 3, 'again'),
  reply('a3', 3),
];
const none = { older: false, newer: false };
const both = { older: true, newer: true };

test('a turn is found by its end and how its message starts', () => {
  assert.deepEqual(findTurn(items, { message: 'fix the redraw', ended_at: at(2, 40) }, both), { id: 'u2' });
  // The same words twice: the one whose turn ended then.
  const twice = [...items, user('u4', 4, 'fix the redraw'), reply('a4', 4)];
  assert.deepEqual(findTurn(twice, { message: 'fix the redraw', ended_at: at(2, 40) }, both), { id: 'u2' });
  assert.deepEqual(findTurn(twice, { message: 'fix the redraw', ended_at: at(4, 40) }, both), { id: 'u4' });
  // The next message came a moment before the end the index notes, and a subagent's is no message of the conversation.
  const steered = [
    ...items.slice(0, 4),
    user('s', 2, 'also this', { time: at(2, 40), delivery: 'steer' }),
    user('c', 2, 'fix the redraw', { agent_id: 'x', time: at(2, 40) }),
  ];
  assert.deepEqual(findTurn(steered, { message: 'fix the redraw', ended_at: at(2, 40) }, none), { id: 'u2' });
  // The index keeps the start of a long message; a page can hold less of it.
  const long = 'word '.repeat(60).trim();
  assert.deepEqual(findTurn([user('l', 5, long)], { message: `${long.slice(0, 200)}…`, ended_at: at(6) }, none), {
    id: 'l',
  });
});

test('it reads on towards the turn, and not for ever', () => {
  const turn = { message: 'long ago', ended_at: at(0, 30) };
  assert.deepEqual(findTurn(items, turn, both), { read: 'older' });
  assert.deepEqual(findTurn(items, turn, none), {});
  assert.deepEqual(findTurn(items, { message: 'later', ended_at: at(9) }, both), { read: 'newer' });
  // Short turns: many later ones ended within a second of it.
  const quick = [2, 3, 4, 5, 6].map((n) => user(`q${n}`, 1, `quick ${n}`, { time: at(1, n / 5) }));
  assert.deepEqual(findTurn(quick, { message: 'quick 1', ended_at: at(1, 0.399) }, both), { read: 'older' });
  // The turn is the last one, and its message is on an older page.
  assert.deepEqual(
    findTurn([reply('a9', 9)], { message: 'later', ended_at: at(9, 40) }, { older: true, newer: false }),
    { read: 'older' },
  );
});

test('a turn a rewind took is not in the conversation', () => {
  const four = [user('u0', 0, 'zero'), ...items];
  assert.deepEqual(findTurn(four, { message: 'taken back', ended_at: at(3, 50) }, { older: true, newer: false }), {});
  assert.deepEqual(findTurn(items, { message: 'again', ended_at: 'not a time' }, both), {});
});
