import assert from 'node:assert/strict';
import test from 'node:test';
import { moved } from '../src/lib/moved.ts';

test('a change of a list moves only its own entries: what came or went since stays', () => {
  assert.deepEqual(moved(['a'], ['a'], ['a', 'b']), ['a', 'b']);
  // Hide a, hide b, and take back a.
  assert.deepEqual(moved(['a', 'b'], ['a'], []), ['b']);
  // Show a, show b, and take back a.
  assert.deepEqual(moved(['c'], ['b', 'c'], ['a', 'b', 'c']), ['c', 'a']);
  assert.deepEqual(moved(undefined, [], ['a']), ['a']);
  // The same as the one before the change: as it is asked, also in its order.
  assert.deepEqual(moved(['b', 'a'], ['b', 'a'], ['a', 'b']), ['a', 'b']);
});

test('a change of an object moves only its own fields, at each depth', () => {
  assert.deepEqual(moved({ x: 'one', y: 'two' }, { x: 'one', y: '' }, { x: '', y: '' }), { x: '', y: 'two' });
  assert.deepEqual(moved({ x: ['a', 'b'], y: ['c'] }, { x: ['a'] }, { x: [] }), { x: ['b'], y: ['c'] });
  // A field that the change made goes again, but not with what another row has put in it.
  assert.deepEqual(moved({ x: { a: 1 } }, { x: { a: 1 } }, {}), {});
  assert.deepEqual(moved({ x: { a: 1, b: 2 } }, { x: { a: 1 } }, {}), { x: { b: 2 } });
  assert.deepEqual(moved({ x: { b: 2 } }, {}, { x: { a: 1 } }), { x: { b: 2, a: 1 } });
});

test('a value, and a list of objects, is the one that is asked', () => {
  assert.equal(moved('c', 'a', 'b'), 'b');
  assert.equal(moved(80, 80, null), null);
  assert.deepEqual(moved([{ n: 1 }, { n: 2 }], [{ n: 1 }], [{ n: 3 }]), [{ n: 3 }]);
});
