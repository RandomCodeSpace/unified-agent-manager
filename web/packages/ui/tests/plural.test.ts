import assert from 'node:assert/strict';
import test from 'node:test';
import { plural } from '../src/lib/plural.ts';

test('a count names its noun in its number, in the one number format', () => {
  assert.deepEqual(
    [plural(0, 'file'), plural(1, 'file'), plural(2, 'file'), plural(1234, 'thread'), plural(2, 'search', 'searches')],
    ['0 files', '1 file', '2 files', '1,234 threads', '2 searches'],
  );
});
