import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction } from '../src/api.ts';
import type { TimedStep } from '../src/state/entryNews.ts';
import { stepScale } from '../src/state/stepScale.ts';

const MINUTE = 60_000;
const start = Date.UTC(2026, 0, 5, 10);
const iso = (minute: number) => new Date(start + minute * MINUTE).toISOString();
/** A request that the owner answered, or one that still waits. The times are minutes. */
const asked = (from: number, to?: number) =>
  ({
    ...{ id: `ix${from}`, kind: 'permission', title: 'Run', time: iso(from) },
    ...(to === undefined ? { state: 'pending' } : { state: 'answered', decided_at: iso(to) }),
  }) as Interaction;
const step = (from: number, to?: number, more: Partial<TimedStep> = {}): TimedStep => ({
  ...{ kind: 'step', id: 's', action: 'Ran', at: start + from * MINUTE },
  ...{ to: to === undefined ? undefined : start + to * MINUTE, ...more },
});
const scaleOf = (minutes: number, ...requests: Interaction[]) =>
  stepScale({ start, end: start + minutes * MINUTE, requests });
/** The bar in minutes. */
const bar = (scale: ReturnType<typeof scaleOf>, one: TimedStep) => {
  const at = scale.barOf(one);
  return at && [at.at / MINUTE, at.took === undefined ? undefined : at.took / MINUTE];
};

test('a scale has one of a few lengths, so its bars stay where they are until the next one', () => {
  const lengths = [0, 0.1, 0.3, 0.5, 0.6, 1, 1.5, 4, 5, 6, 15, 25, 31, 60, 61, 150];
  assert.deepEqual(
    lengths.map((minutes) => scaleOf(minutes).length / MINUTE),
    [1 / 6, 1 / 6, 1 / 3, 0.5, 1, 1, 2, 5, 5, 10, 20, 30, 60, 60, 120, 180],
  );
  for (let second = 121; second <= 300; second += 1) {
    const scale = scaleOf(second / 60);
    assert.equal(scale.length, 5 * MINUTE);
    assert.deepEqual(bar(scale, step(1, 1.5)), [1, 0.5]);
  }
  assert.equal(scaleOf(4).leftOut, undefined);
});

test('a bar stands where the work was; what runs goes on, and a moment has no length', () => {
  const scale = scaleOf(4);
  assert.deepEqual(bar(scale, step(3, undefined, { state: 'running' })), [3, undefined]);
  assert.deepEqual(bar(scale, step(3)), [3, 0]);
  assert.equal(bar(scale, step(0, 1, { at: undefined })), undefined, 'a pause has no bar');
  // An agent can start before the turn that it is in, and go on after it.
  assert.deepEqual(bar(scale, step(-2, 9)), [0, 5]);
});

test('a wait for the owner is an empty place of a quarter at most, and the scale says what it leaves out', () => {
  const short = scaleOf(9, asked(4, 6));
  assert.deepEqual([short.length / MINUTE, short.leftOut], [10, undefined]);
  assert.deepEqual(bar(short, step(6, 8)), [6, 2]);

  const long = scaleOf(130, asked(5, 125));
  assert.equal(long.length, 20 * MINUTE, 'ten minutes of work and five of the wait');
  assert.equal(long.leftOut, 'Without 1h 55m of waiting for you');
  assert.deepEqual(bar(long, step(2, 5)), [2, 3]);
  assert.deepEqual(bar(long, step(125, 130)), [10, 5]);
  assert.deepEqual(bar(long, step(60, 70)), [10, 0], 'what worked in the part that is left out stands at its end');
});

test('while a request waits, the bars stay where they are', () => {
  const at = (minutes: number) => scaleOf(minutes, asked(3));
  for (const minutes of [6, 20, 90, 600]) {
    assert.equal(at(minutes).length, 5 * MINUTE);
    assert.deepEqual(bar(at(minutes), step(1, 3)), [1, 2]);
  }
  assert.equal(at(90).leftOut, 'Without 1h 25m of waiting for you');
  assert.deepEqual(bar(scaleOf(90.5, asked(3, 90)), step(90, 90.5)), [4.25, 0.5]);
});

test('many long waits leave room for the work', () => {
  const waits = [0, 1, 2, 3, 4].map((i) => asked(2 + i * 122, 122 + i * 122));
  const scale = scaleOf(610, ...waits);
  assert.equal(scale.length, 20 * MINUTE);
  assert.deepEqual(bar(scale, step(488, 490)), [16, 2], 'the work between the last two');
});
