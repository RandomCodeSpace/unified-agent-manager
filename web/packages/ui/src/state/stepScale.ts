// The scale of the time bars in the steps of a turn, without React.
import type { Interaction } from '../api';
import { formatMs, spansWithin, waitSpans } from '../lib/transcript/activity.ts';
import type { TimedStep } from './entryNews.ts';

const MINUTE = 60_000;
/** The lengths that a scale has, and after them each full hour. */
const LENGTHS = [10_000, 20_000, 30_000, ...[1, 2, 5, 10, 20, 30, 60].map((minutes) => minutes * MINUTE)];
const lengthAt = (i: number) => LENGTHS[i] ?? (i - LENGTHS.length + 2) * 60 * MINUTE;

export interface StepScale {
  /** In milliseconds. While the turn runs it stays the same until its time goes past the end of the scale. */
  length: number;
  /** What the scale does not show, in words. Nothing when it shows all of the time. */
  leftOut?: string;
  /** The bar of a step, in milliseconds from the start of the scale. One without `took` goes on to now. */
  barOf: (step: TimedStep) => { at: number; took?: number } | undefined;
}

/**
 * The scale from the start of a turn to its end, or to now while it runs. A wait for the owner is an empty place in it of
 * a quarter at most; more than two long waits share one half. The rest of a longer wait is left out: what worked at that
 * time has its bar at the end of the wait.
 */
export function stepScale(turn: { start: number; end: number; requests?: readonly Interaction[] }): StepScale {
  const { start, end } = turn;
  const waits = spansWithin(waitSpans(turn.requests, end), start, end);
  /** The most that one wait can take of a scale. */
  const mostOf = (length: number) =>
    length / Math.max(4, 2 * waits.filter(([from, to]) => to - from > length / 4).length);
  /** How much is left out before a moment. */
  const outBefore = (moment: number, most: number) =>
    waits.reduce((ms, [from, to]) => ms + Math.max(Math.min(moment, to) - from - most, 0), 0);

  let i = 0;
  while (end - start - outBefore(end, mostOf(lengthAt(i))) > lengthAt(i)) i += 1;
  const length = lengthAt(i);
  const most = mostOf(length);
  const place = (moment: number) => Math.min(Math.max(moment - start - outBefore(moment, most), 0), length);
  const out = outBefore(end, most);
  return {
    length,
    leftOut: out >= 1000 ? `Without ${formatMs(out)} of waiting for you` : undefined,
    barOf: ({ at, to, state }) => {
      if (at === undefined) return undefined;
      const from = place(at);
      if (to !== undefined) return { at: from, took: place(to) - from };
      return state === 'running' || state === 'waiting' ? { at: from } : { at: from, took: 0 };
    },
  };
}
