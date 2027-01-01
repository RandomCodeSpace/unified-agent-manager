import assert from 'node:assert/strict';
import test from 'node:test';
import type { Interaction, TurnTiming } from '../src/api.ts';
import type { TimedStep } from '../src/state/entryNews.ts';
import { leftOut, longestWait, stepScale, stepTimes, waitsFrom } from '../src/state/stepScale.ts';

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
/** The scale of a turn that is this long, in minutes. */
const scaleOf = (minutes: number, ...requests: Interaction[]) => {
  const end = start + minutes * MINUTE;
  const waits = waitsFrom(start, requests);
  const most = longestWait(start, end, waits);
  const scale = stepScale(start, waits, most);
  return {
    most: most / MINUTE,
    length: scale.place(end) / MINUTE,
    leftOut: leftOut(scale.outBefore(end)),
    bar: (one: TimedStep) => {
      const at = scale.barOf(one);
      return at && [at.at / MINUTE, at.took === undefined ? undefined : at.took / MINUTE];
    },
  };
};

test('the scale ends where the turn ends, and a bar stays where it is while the turn goes on', () => {
  for (const minutes of [0, 0.1, 1, 4, 61, 600]) {
    const scale = scaleOf(minutes);
    assert.equal(scale.length, minutes);
    assert.deepEqual(scale.bar(step(1, 1.5)), [1, 0.5]);
  }
  assert.equal(scaleOf(4).leftOut, undefined);
});

test('a bar stands where the work was; what runs goes on, and a moment has no length', () => {
  const { bar } = scaleOf(4);
  assert.deepEqual(bar(step(3, undefined, { state: 'running' })), [3, undefined]);
  assert.deepEqual(bar(step(3)), [3, 0]);
  assert.equal(bar(step(0, 1, { at: undefined })), undefined, 'a pause has no bar');
  // An agent can start before the turn that it is in.
  assert.deepEqual(bar(step(-2, 3)), [0, 3]);
});

test('a wait for the owner is an empty place of a quarter at most, and the scale says what it leaves out', () => {
  const short = scaleOf(9, asked(4, 6));
  assert.deepEqual([short.length, short.leftOut], [9, undefined]);
  assert.deepEqual(short.bar(step(6, 8)), [6, 2]);

  const long = scaleOf(130, asked(5, 125));
  assert.ok(long.length > 10 && long.length <= 13.4, 'ten minutes of work and a quarter for the wait');
  assert.ok(long.most / long.length <= 0.25);
  assert.match(long.leftOut!, /^without 1h 5\dm of waiting for you$/);
  assert.deepEqual(long.bar(step(2, 5)), [2, 3]);
  const [at, took] = long.bar(step(125, 130))!;
  assert.ok(Math.abs(at! - (long.length - 5)) < 0.001 && Math.abs(took! - 5) < 0.001);
  const [out, none] = long.bar(step(60, 70))!;
  assert.ok(Math.abs(out! - (long.length - 5)) < 0.001 && none === 0, 'what is left out stands at its end');
});

test('while a request waits, the bars stay where they are', () => {
  const at = (minutes: number) => scaleOf(minutes, asked(3));
  const { length } = at(6);
  assert.ok(length > 3 && length <= 4);
  for (const minutes of [20, 90, 600]) {
    assert.equal(at(minutes).length, length);
    assert.deepEqual(at(minutes).bar(step(1, 3)), [1, 2]);
  }
});

test('while the turn goes on after a long wait, its bars move seldom', () => {
  const places = new Set<number>();
  for (let second = 0; second <= 600; second += 1)
    places.add(scaleOf(123 + second / 60, asked(3, 123)).bar(step(123, 123.1))![0]!);
  assert.ok(places.size <= 6, `${places.size} places in ten minutes`);
});

test('many long waits leave one half for the work', () => {
  const waits = [0, 1, 2, 3, 4].map((i) => asked(2 + i * 122, 122 + i * 122));
  const scale = scaleOf(610, ...waits);
  assert.ok(scale.length > 10 && scale.length <= 20.01);
  const [, took] = scale.bar(step(488, 490))!;
  assert.ok(Math.abs(took! - 2) < 0.001, 'the work between the last two');
});

test('the steps of a turn have their bars, and the line above them has the ends of the scale', () => {
  const timing = {
    id: 't',
    user_item_id: 'u',
    state: 'completed',
    started_at: iso(0),
    ended_at: iso(10),
  } as TurnTiming;
  const icon = 'i' as unknown as TimedStep['icon'];
  const steps = [
    step(1, 3, { id: 'a', icon, wrote: true }),
    step(3, undefined, { id: 'pause', at: undefined }),
    step(4, 6, { id: 'b', icon, state: 'failed' }),
  ];
  const { scale, head, steps: placed } = stepTimes([{ steps, timing }]);
  assert.equal(scale?.length, 10 * MINUTE);
  assert.deepEqual(
    placed.map(({ bar }) => bar),
    [
      { at: MINUTE, took: 2 * MINUTE, tone: 'success' },
      undefined,
      { at: 4 * MINUTE, took: 2 * MINUTE, tone: undefined },
    ],
  );
  assert.deepEqual([head?.text, head?.total], ['2 steps, 1 failed', '10m']);
  assert.notEqual(head?.to, 'now');
  assert.equal(stepTimes([{ steps, timing: { ...timing, ended_at: undefined } }], start + 7 * MINUTE).head?.to, 'now');
  assert.deepEqual(stepTimes([{ steps: [step(0, 0, { at: undefined })] }]).scale, undefined, 'no time is known');
});

test('several turns stand on one scale, without the time between them', () => {
  const ran = (from: number, to: number) => ({
    steps: [step(from, to, { id: `s${from}` })],
    timing: { id: `t${from}`, state: 'completed', started_at: iso(from), ended_at: iso(to) } as TurnTiming,
    part: step(from, to, { id: `part${from}` }),
  });
  const { steps, scale } = stepTimes([ran(0, 2), ran(600, 605)]);
  assert.equal(scale?.length, 7 * MINUTE);
  assert.deepEqual(
    steps.map(({ bar, steps: own }) => [bar?.at, bar?.took, own?.[0].bar?.at]),
    [
      [0, 2 * MINUTE, 0],
      [2 * MINUTE, 5 * MINUTE, 2 * MINUTE],
    ],
  );
});
