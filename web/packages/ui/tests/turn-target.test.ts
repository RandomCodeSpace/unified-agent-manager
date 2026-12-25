import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../src/api/types-session.ts';
import { findTurn, foundIn, MAX_PAGES } from '../src/lib/turnTarget.ts';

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
  assert.deepEqual(findTurn(items, { turn: { message: 'fix the redraw', ended_at: at(2, 40) }, pages: 0 }, both), {
    id: 'u2',
  });
  // The same words twice: the one whose turn ended then.
  const twice = [...items, user('u4', 4, 'fix the redraw'), reply('a4', 4)];
  assert.deepEqual(findTurn(twice, { turn: { message: 'fix the redraw', ended_at: at(2, 40) }, pages: 0 }, both), {
    id: 'u2',
  });
  assert.deepEqual(findTurn(twice, { turn: { message: 'fix the redraw', ended_at: at(4, 40) }, pages: 0 }, both), {
    id: 'u4',
  });
  // The next message came a moment before the end the index notes, and a subagent's is no message of the conversation.
  const steered = [
    ...items.slice(0, 4),
    user('s', 2, 'also this', { time: at(2, 40), delivery: 'steer' }),
    user('c', 2, 'fix the redraw', { agent_id: 'x', time: at(2, 40) }),
  ];
  assert.deepEqual(findTurn(steered, { turn: { message: 'fix the redraw', ended_at: at(2, 40) }, pages: 0 }, none), {
    id: 'u2',
  });
  // The index keeps the start of a long message; a page can hold less of it.
  const long = 'word '.repeat(60).trim();
  assert.deepEqual(
    findTurn([user('l', 5, long)], { turn: { message: `${long.slice(0, 200)}…`, ended_at: at(6) }, pages: 0 }, none),
    {
      id: 'l',
    },
  );
});

test('it reads on towards the turn, and not for ever', () => {
  const turn = { message: 'long ago', ended_at: at(0, 30) };
  assert.deepEqual(findTurn(items, { turn, pages: 0 }, both), { read: 'older' });
  assert.deepEqual(findTurn(items, { turn, pages: 0 }, none), {});
  assert.deepEqual(findTurn(items, { turn: { message: 'later', ended_at: at(9) }, pages: 0 }, both), { read: 'newer' });
  // Short turns: many later ones ended within a second of it.
  const quick = [2, 3, 4, 5, 6].map((n) => user(`q${n}`, 1, `quick ${n}`, { time: at(1, n / 5) }));
  assert.deepEqual(findTurn(quick, { turn: { message: 'quick 1', ended_at: at(1, 0.399) }, pages: 0 }, both), {
    read: 'older',
  });
  // The turn is the last one, and its message is on an older page.
  assert.deepEqual(
    findTurn(
      [reply('a9', 9)],
      { turn: { message: 'later', ended_at: at(9, 40) }, pages: 0 },
      { older: true, newer: false },
    ),
    { read: 'older' },
  );
});

test('a short message is found only by all its words, a long one by the start the index keeps', () => {
  const short = [user('u1', 1, 'fix'), reply('a1', 1)];
  assert.deepEqual(findTurn(short, { turn: { message: 'fix the redraw', ended_at: at(2) }, pages: 0 }, none), {});
  assert.deepEqual(
    findTurn([user('u1', 1, 'fix the redraw')], { turn: { message: 'fix', ended_at: at(2) }, pages: 0 }, none),
    {},
  );
  const same = 'word '.repeat(38); // 190 characters both begin with
  const two = [
    user('l1', 1, `${same}ends one way, and goes on`),
    user('l2', 2, `${same}ends another way, and goes on`),
  ];
  for (const [n, text] of [
    ['l1', two[0].text!],
    ['l2', two[1].text!],
  ]) {
    const turn = { message: `${text.slice(0, 200)}…`, ended_at: at(3) };
    assert.deepEqual(findTurn(two, { turn, pages: 0 }, none), { id: n });
  }
});

test('a turn longer than the window is read one way until its message is there', () => {
  // One message and 300 steps; the window holds three pages of 50, as in the page.
  const long = [
    user('m', 0, 'a long turn'),
    ...Array.from({ length: 300 }, (_, n) => ({ ...reply(`s${n}`, 1), time: at(1, n / 10) })),
  ];
  const turn = { message: 'a long turn', ended_at: at(2) };
  let from = long.length - 50,
    to = long.length;
  const ways: string[] = [];
  let search: Parameters<typeof findTurn>[1] = { turn, pages: 0 };
  for (;;) {
    const got = findTurn(long.slice(from, to), search, { older: from > 0, newer: to < long.length });
    if (!got.read) {
      assert.deepEqual(got, { id: 'm' });
      break;
    }
    assert.ok(ways.push(got.read) < 20, `reads for ever: ${ways.join(' ')}`);
    search = { turn, way: got.read, pages: search.pages + 1 };
    from = Math.max(0, from - 50);
    to = Math.min(to, from + 150);
  }
  assert.deepEqual(new Set(ways), new Set(['older']));
});

test('the search ends after so many pages, or past the turn, at the nearest place', () => {
  const far = { message: 'long ago', ended_at: at(0, 30) };
  assert.deepEqual(findTurn(items, { turn: far, way: 'older', pages: MAX_PAGES - 1 }, both), { read: 'older' });
  // All that is held is later than the turn.
  assert.deepEqual(findTurn(items, { turn: far, way: 'older', pages: MAX_PAGES }, both), { near: 'u1' });
  // Read on towards the end of the turn, and past it: its message is not looked for the other way.
  const later = { message: 'not here', ended_at: at(2, 40) };
  assert.deepEqual(findTurn(items, { turn: later, way: 'newer', pages: 3 }, both), { near: 'a2' });
});

test('a turn a rewind took is not in the conversation', () => {
  const four = [user('u0', 0, 'zero'), ...items];
  assert.deepEqual(
    findTurn(four, { turn: { message: 'taken back', ended_at: at(3, 50) }, pages: 0 }, { older: true, newer: false }),
    {},
  );
  assert.deepEqual(findTurn(items, { turn: { message: 'again', ended_at: 'not a time' }, pages: 0 }, both), {});
});

test('what a search found is in the item that has its passage, whatever else has the words', () => {
  const said = (id: string, text: string): Item => ({ id, kind: 'assistant', text, time: at(1, 10) });
  const turn = [
    user('u', 1, 'Move the preview. Tell me what is in the guide.'),
    said('a', 'One link in the **preview** `guide` is broken.\n\nI correct it.'),
    said('b', 'The preview has its own port, and the guide names it.'),
    user('next', 5, 'One link in the preview guide is broken.'),
  ];
  const mark = (text: string) => ({ text, match: true });
  const found = [{ text: '…link in the ' }, mark('preview'), { text: ' ' }, mark('guide'), { text: ' is broken. I…' }];
  assert.equal(foundIn(turn, 'u', found)?.id, 'a');
  // A passage over the end of one text and the start of the next: the one with the most of it.
  const over = [
    { text: 'I correct it. The ' },
    mark('preview'),
    { text: ' has its own port, and the ' },
    mark('guide'),
  ];
  assert.equal(foundIn(turn, 'u', over)?.id, 'b');
  assert.equal(foundIn(turn, 'u', [mark('zebra')]), undefined);
  assert.equal(foundIn(turn, 'u', []), undefined);
});
