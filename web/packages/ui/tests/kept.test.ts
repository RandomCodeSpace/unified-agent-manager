// The caches of a page: the newest entries of each, and nothing of a removed Thread.
import assert from 'node:assert/strict';
import test from 'node:test';
import { boundedMap, clearKept, forget, keptMap } from '../src/lib/kept.ts';

test('a cache holds the entries set last, and one set again counts as new', () => {
  const map = keptMap<number>(3);
  for (const [i, key] of ['a', 'b', 'c'].entries()) map.set(key, i);
  map.set('a', 9);
  map.set('d', 3);
  assert.deepEqual(
    [...map],
    [
      ['c', 2],
      ['a', 9],
      ['d', 3],
    ],
  );
});

test('a removed Thread leaves every cache, and another whose id starts the same stays', () => {
  const places = keptMap<string>(9);
  const agents = keptMap<string>(9);
  places.set('t1', 'x').set('t12', 'y');
  agents.set('t1 agent', 'x').set('t12 agent', 'y').set('https://example.com/a t1', 'z');
  forget('t1');
  assert.deepEqual([...places.keys(), ...agents.keys()], ['t12', 't12 agent', 'https://example.com/a t1']);
});

test('a removed Thread still on screen writes nothing back as it goes', () => {
  const places = keptMap<string>(9);
  const forms = keptMap<{ thread: string }>(9);
  forms.set('ix1', { thread: 't2' }).set('ix2', { thread: 't3' });
  forget('t2');
  places.set('t2', 'x').set('t2 agent', 'x').set('t3', 'y');
  forms.set('ix3', { thread: 't2' });
  assert.deepEqual([...places.keys(), ...forms.keys()], ['t3', 'ix2']);
});

test('an entry that must stay is over the limit, and a sign-out clears all', () => {
  const asides = keptMap<{ own: boolean }>(2, (t) => t.own);
  asides.set('a', { own: true }).set('b', { own: false }).set('c', { own: true }).set('d', { own: true });
  assert.deepEqual([...asides.keys()], ['a', 'c', 'd']);
  clearKept();
  assert.equal(asides.size, 0);
});

test('the last Markdown links of a folder stay with it only', () => {
  const links = boundedMap<string>(2);
  for (const file of ['a.ts', 'b.ts', 'c.ts']) links.set(file, '/repo/' + file);
  clearKept();
  assert.deepEqual(
    [...links],
    [
      ['b.ts', '/repo/b.ts'],
      ['c.ts', '/repo/c.ts'],
    ],
  );
});
