import assert from 'node:assert/strict';
import test from 'node:test';
import { MOTION_KEY, defaultMotion, parseMotion } from '../src/lib/motion.ts';

test('a stored choice wins; nothing stored, or garbage, is the default', () => {
  assert.equal(MOTION_KEY, 'uam.motion');
  assert.equal(parseMotion(null), 'minimal');
  assert.equal(parseMotion('on'), 'on');
  assert.equal(parseMotion('off'), 'off');
  assert.equal(parseMotion('minimal', 'system'), 'minimal');
  assert.equal(parseMotion('system'), 'system');
  assert.equal(parseMotion('reduce'), 'minimal');
  assert.equal(parseMotion(''), 'minimal');
  assert.equal(parseMotion(null, 'system'), 'system');
  assert.equal(parseMotion('garbage', 'system'), 'system');
  assert.equal(parseMotion('on', 'system'), 'on');
});

test('the default matches the system on a coarse pointer (phones) and is minimal elsewhere', (t) => {
  const had = Object.hasOwn(globalThis, 'matchMedia');
  const original = globalThis.matchMedia;
  t.after(() => {
    if (had) globalThis.matchMedia = original;
    else delete globalThis.matchMedia;
  });
  delete globalThis.matchMedia;
  assert.equal(defaultMotion(), 'minimal');
  globalThis.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' });
  assert.equal(defaultMotion(), 'system');
  globalThis.matchMedia = () => ({ matches: false });
  assert.equal(defaultMotion(), 'minimal');
});

test('minimal pauses after long tasks, resumes after quiet, ignores its own restyle and disconnects on a mode change', async (t) => {
  const { applyMotion } = await import('../src/lib/motion.ts');
  const dataset = {};
  let onTask;
  let disconnected = false;
  class Observer {
    static supportedEntryTypes = ['longtask'];
    constructor(fn) {
      onTask = fn;
    }
    observe(options) {
      assert.equal(options.type, 'longtask');
    }
    disconnect() {
      disconnected = true;
    }
  }
  for (const [key, value] of Object.entries({
    PerformanceObserver: Observer,
    document: { documentElement: { dataset } },
    window: globalThis,
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  // A long task that started `after` ms from now (negative: in the past).
  const task = (after = -200) => onTask({ getEntries: () => [{ startTime: performance.now() + after }] });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  applyMotion('minimal');
  assert.deepEqual(dataset, { motion: 'minimal' });
  task();
  t.mock.timers.tick(800);
  task();
  t.mock.timers.tick(800);
  assert.equal(dataset.motionBusy, '');
  t.mock.timers.tick(200);
  assert.equal(dataset.motionBusy, undefined);
  // The restyle that clearing the flag causes does not set it again; later work does.
  task(10);
  assert.equal(dataset.motionBusy, undefined);
  task(100);
  assert.equal(dataset.motionBusy, '');
  applyMotion('off');
  assert.equal(disconnected, true);
  assert.deepEqual(dataset, { motion: 'off' });
});

test('menus and dialogs skip their animation checks under minimal and off motion, not under on or system', async (t) => {
  const { applyMotion } = await import('../src/lib/motion.ts');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else delete globalThis.document;
    delete globalThis.BASE_UI_ANIMATIONS_DISABLED;
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: {} } } });
  for (const [motion, disabled] of [
    ['minimal', true],
    ['on', false],
    ['off', true],
    ['system', false],
  ]) {
    applyMotion(motion);
    assert.equal(globalThis.BASE_UI_ANIMATIONS_DISABLED, disabled, motion);
  }
});
