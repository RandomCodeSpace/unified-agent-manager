// The caches of a page: the newest entries of each, and nothing of a removed Thread.
import assert from 'node:assert/strict';
import test from 'node:test';
import { forgetThread, keptMap } from '../src/lib/kept.ts';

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
  forgetThread('t1');
  assert.deepEqual([...places.keys(), ...agents.keys()], ['t12', 't12 agent', 'https://example.com/a t1']);
});
