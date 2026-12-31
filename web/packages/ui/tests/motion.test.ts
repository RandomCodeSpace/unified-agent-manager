import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_MOTION, MOTION_KEY, parseMotion } from '../src/lib/motion.ts';

test('a stored choice wins; nothing stored, an old choice or garbage holds the marks still', () => {
  assert.equal(MOTION_KEY, 'uam.motion');
  assert.equal(DEFAULT_MOTION, 'off');
  for (const choice of ['on', 'off', 'system']) assert.equal(parseMotion(choice), choice);
  // "minimal" is from before the one spinner.
  for (const other of [null, 'minimal', 'reduce', '']) assert.equal(parseMotion(other), 'off');
});

test('each choice has its value of Nodaic, and Match system has none', async (t) => {
  const { applyMotion } = await import('../src/lib/motion.ts');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else delete globalThis.document;
  });
  const dataset = {};
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset } } });
  for (const [motion, value] of [
    ['on', 'full'],
    ['off', 'none'],
    ['system', undefined],
  ]) {
    applyMotion(motion);
    assert.equal(dataset.ndMotion, value, motion);
  }
});
