import assert from 'node:assert/strict';
import test from 'node:test';
import { createPacer, probeHz } from '../src/components/mindmap/pacing.ts';

// Runs `seconds` of frames `ms` apart (each entry of `ms` in turn) and reports what was drawn.
function run(pacer, ms, seconds) {
  let drawn = 0;
  let frames = 0;
  for (let t = 0, i = 0; t < seconds * 1000; i++) {
    const gap = ms[i % ms.length];
    t += gap;
    frames++;
    if (pacer.frame(gap / 1000) > 0) drawn++;
  }
  return { drawn, frames };
}

test('a 30 Hz display that keeps up stays at full quality and draws every frame, jitter included', () => {
  const pacer = createPacer(30, 4, () => assert.fail('the level must not change'));
  const { drawn, frames } = run(pacer, [30, 36.6], 20);
  assert.equal(pacer.level, 0);
  assert.equal(pacer.capped, false);
  assert.equal(drawn, frames);
});

test('a renderer too slow for the display steps down to the lowest level, then caps', () => {
  for (const hz of [30, 60, 120]) {
    const seen = [];
    const pacer = createPacer(hz, 4, (level) => seen.push(level));
    run(pacer, [100], 20);
    assert.deepEqual(seen, [1, 2, 3], `${hz} Hz`);
    assert.equal(pacer.capped, true, `${hz} Hz`);
  }
});

test('frames slower than a second count as slow, and the lowest level is reached within twenty of them', () => {
  const seen = [];
  const pacer = createPacer(30, 4, (level) => seen.push(level));
  const { frames } = run(pacer, [1500], 30);
  assert.equal(frames, 20);
  assert.deepEqual(seen, [1, 2, 3]);
});

test('a fast display holding its rate is left alone', () => {
  const pacer = createPacer(120, 4, () => assert.fail('the level must not change'));
  run(pacer, [8.33], 20);
  assert.equal(pacer.capped, false);
});

test('a step down that fixes the rate holds there, and steps back up only after a steady spell', () => {
  const seen = [];
  const pacer = createPacer(60, 4, (level) => seen.push(level));
  run(pacer, [25], 1.8);
  assert.deepEqual(seen, [1]);
  run(pacer, [16.7], 5);
  assert.deepEqual(seen, [1]);
  run(pacer, [16.7], 5);
  assert.deepEqual(seen, [1, 0]);
});

test('once capped, frames are held to 30 a second on a fast display and untouched on a 30 Hz one', () => {
  const fast = createPacer(60, 1, () => {});
  run(fast, [100], 8);
  assert.equal(fast.capped, true);
  const half = run(fast, [15.5, 17.9], 10);
  assert.equal(half.drawn, Math.floor(half.frames / 2));

  const slow = createPacer(30, 1, () => {});
  run(slow, [100], 8);
  assert.equal(slow.capped, true);
  const all = run(slow, [30, 36.6], 10);
  assert.equal(all.drawn, all.frames);
});

test('the refresh rate is read from idle frames and shrugs off a busy main thread', async (t) => {
  const gaps = [33.3, 33.3, 200, 33.3, 66.6, 33.3, 33.3, 33.3, 100, 33.3, 33.3, 33.3];
  let now = 1000;
  let i = 0;
  globalThis.requestAnimationFrame = (cb) => {
    queueMicrotask(() => cb(((now += i ? gaps[i - 1] : 0), i++, now)));
    return 0;
  };
  t.after(() => delete globalThis.requestAnimationFrame);
  assert.equal(await probeHz(), 30);
});
