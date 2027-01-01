// The time bars in the steps of a turn, without React: where each bar stands, and how long the scale is.
import type { StepBar, StepHead, StepScale } from '@nodaic/chat/next';
import type { Interaction, TurnTiming } from '../api';
import { clockTime } from '../lib/clock.ts';
import { plural } from '../lib/plural.ts';
import { formatMs, shortMs, spansWithin, waitSpans, type Span } from '../lib/transcript/activity.ts';
import type { TimedStep } from './entryNews.ts';

/** Shorter than this, a wait stays as it is. */
const SHORTEST = 1000;

export type BarOf = (step: Pick<TimedStep, 'at' | 'to'> & { state?: string }) => StepBar | undefined;

/** When the owner was asked, from the start of the steps on. A request that still waits goes on. */
export const waitsFrom = (start: number, requests: readonly Interaction[] | undefined): Span[] =>
  spansWithin(waitSpans(requests, Number.POSITIVE_INFINITY), start, Number.POSITIVE_INFINITY);

/**
 * The most that one wait for the owner takes of the scale, in milliseconds: a quarter of it, and all waits together one
 * half. It has only some lengths, so the bars stay where they are while the turn goes on. Infinity: each wait has room.
 */
export function longestWait(start: number, end: number, waits: readonly Span[]): number {
  const lengths = spansWithin(waits, start, end).map(([from, to]) => to - from);
  const work = Math.max(end - start, 0) - lengths.reduce((ms, one) => ms + one, 0);
  const fits = (most: number) => {
    const waited = lengths.reduce((ms, one) => ms + Math.min(one, most), 0);
    return waited <= work && 4 * most <= work + waited;
  };
  const longest = Math.max(0, ...lengths);
  if (longest <= SHORTEST || fits(longest)) return Number.POSITIVE_INFINITY;
  let [low, high] = [0, longest];
  while (high - low > 1) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  return SHORTEST * 2 ** Math.max(Math.floor(2 * Math.log2(Math.max(low, 1) / SHORTEST)) / 2, 0);
}

/** What a scale does not show, in words. Nothing when it shows all of the time. */
export const leftOut = (ms: number) => (ms >= 1000 ? `without ${formatMs(ms)} of waiting for you` : undefined);

/**
 * The time of a turn's steps without the part of each wait that is longer than `most`: what worked at that time has its
 * bar at the end of the wait.
 */
export function stepScale(start: number, waits: readonly Span[], most: number) {
  /** How much is left out before a moment. */
  const outBefore = (moment: number) =>
    waits.reduce((ms, [from, to]) => ms + Math.max(Math.min(moment, to) - from - most, 0), 0);
  /** The place of a moment: also the length of a scale that ends there. */
  const place = (moment: number) => Math.max(Math.round(moment - start - outBefore(moment)), 0);
  const barOf: BarOf = ({ at, to, state }) => {
    if (at === undefined || Number.isNaN(at)) return undefined;
    const from = place(at);
    if (to !== undefined) return { at: from, took: Math.max(place(to) - from, 0) };
    return state === 'running' || state === 'waiting' ? { at: from } : { at: from, took: 0 };
  };
  return {
    place,
    barOf,
    outBefore,
  };
}

/** The steps of one turn, and what is known of its time. */
export interface StepTurn {
  steps: readonly TimedStep[];
  timing?: TurnTiming;
  requests?: readonly Interaction[];
  /** The step that stands for the turn in a list of several. */
  part?: TimedStep;
}
/** Steps with their bars. Without any time, they have none. */
export interface TimedSteps {
  steps: readonly TimedStep[];
  scale?: StepScale;
  head?: StepHead;
}

const isFailed = (step: TimedStep): boolean => step.state === 'failed' || !!step.steps?.some(isFailed);
const startOf = (step: TimedStep) => step.at ?? Number.NaN;
const endOf = (step: TimedStep) => step.to ?? startOf(step);
const known = (moments: readonly number[]) => moments.filter((moment) => !Number.isNaN(moment));

/**
 * The steps of some turns on one scale. It has only the time in which a turn ran: a turn starts where the one before it
 * ended, however long nothing happened between them. `now`: the last turn still runs.
 */
export function stepTimes(turns: readonly StepTurn[], now?: number): TimedSteps {
  let length = 0;
  let all = 0;
  let out = 0;
  let from: number | undefined;
  let to: number | undefined;
  const placed = turns.map(({ steps, timing, requests, part }, i): readonly TimedStep[] => {
    const plain = part ? [{ ...part, steps }] : steps;
    const start = Math.min(...known([...steps.map(startOf), Date.parse(timing?.started_at ?? '')]));
    if (!Number.isFinite(start)) return plain;
    const live = now !== undefined && i === turns.length - 1;
    const last = Math.max(start, ...known(steps.map(endOf)));
    const end = Math.max(live ? now : Date.parse(timing?.ended_at ?? '') || last, start);
    const waits = waitsFrom(start, requests);
    const scale = stepScale(start, waits, longestWait(start, end, waits));
    const before = length;
    const barOf = (step: TimedStep): TimedStep => {
      const bar = scale.barOf(step);
      return {
        ...step,
        bar: bar && { ...bar, at: before + bar.at, tone: step.wrote && !step.state ? 'success' : undefined },
        steps: step.steps?.map(barOf),
      };
    };
    length += scale.place(end);
    all += end - start;
    out += scale.outBefore(end);
    from ??= start;
    to = end;
    const own = steps.map(barOf);
    if (!part) return own;
    return [{ ...part, bar: { at: before, took: live ? undefined : scale.place(end) }, steps: own }];
  });
  const steps = placed.flat();
  if (from === undefined || to === undefined) return { steps };
  const own = turns.flatMap((turn) => turn.steps).filter((step) => step.icon);
  const failed = own.filter(isFailed).length;
  return {
    steps,
    scale: { length },
    head: {
      text: [plural(own.length, 'step'), failed && `${failed} failed`, leftOut(out)].filter(Boolean).join(', '),
      from: clockTime(new Date(from).toISOString()),
      to: now === undefined ? clockTime(new Date(to).toISOString()) : 'now',
      total: shortMs(all),
    },
  };
}
