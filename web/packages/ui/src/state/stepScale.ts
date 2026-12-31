// The time bars in the steps of a turn, without React: where each bar stands, and how long the scale is.
import type { Interaction } from '../api';
import { formatMs, spansWithin, waitSpans, type Span } from '../lib/transcript/activity.ts';
import type { TimedStep } from './entryNews.ts';

/** Shorter than this, a wait stays as it is. */
const SHORTEST = 1000;

/** A bar, in milliseconds from the start of the scale. One without `took` goes on to now. */
export interface StepBar {
  at: number;
  took?: number;
}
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
    /** What a scale to this moment does not show, in words. Nothing when it shows all of the time. */
    leftOut: (end: number) => {
      const out = outBefore(end);
      return out >= 1000 ? `without ${formatMs(out)} of waiting for you` : undefined;
    },
  };
}
