// What each line of the steps shares, whatever it tells: a call, a thought, news of UAM or of another agent.
import type { ReactNode } from 'react';
import type { StepWords } from '../../lib/transcript';
import { clockTime, dateTime } from '../common';

/** What the place of a line gives it: its clock in a list with one, and what stands at its end and under it. */
export interface RowProps {
  clock?: ReactNode;
  time?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
  className?: string;
  'data-news'?: string;
  'data-history-anchor'?: string;
  'data-history-items'?: string;
}

/** The part of `row` for line `i` of the `n` that stand in its place: the first one has its mark, the last one what stands at its end. */
export function rowOf(row: RowProps, i: number, n: number): RowProps {
  const { time, actions, below, ...start } = row;
  return {
    ...(i === 0 ? start : { clock: row.clock, className: row.className }),
    ...(i === n - 1 && { time, actions, below }),
  };
}

/** The column of the clocks: with "AM" and "PM", all rows need the room of "10:26 AM". */
export const CLOCKS = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 ? 'long' : true;

/** When a step began: the date and the seconds are in its tooltip. */
export const StepClock = ({ at }: Readonly<{ at: string }>) => (
  <time dateTime={at} title={dateTime(at, true)}>
    {clockTime(at)}
  </time>
);

/** What a step opens, when it has something to open. */
export const detailOf = (detail: false | (() => ReactNode)): { detail: () => ReactNode } | { detail?: undefined } =>
  detail ? { detail } : {};

/** A step's result words in one line; a failure among them gives the tone. */
export function resultOf(result: StepWords['result']): { result?: undefined } | { result: ReactNode; tone?: 'danger' } {
  if (!result.length) return {};
  const words = result.map((r) => r.text).join(' · ');
  return {
    result: (
      <span className="truncate" title={words}>
        {words}
      </span>
    ),
    tone: result.some((r) => r.tone === 'error') ? 'danger' : undefined,
  };
}
