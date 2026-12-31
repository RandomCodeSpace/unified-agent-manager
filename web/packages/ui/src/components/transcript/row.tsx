// What each line of the steps shares, whatever it tells: a call, a thought, news of UAM or of another agent.
import type { StepProps } from '@nodaic/chat';
import { Duration, Text } from '@nodaic/ui';
import { createContext, Fragment, useContext, type ReactNode } from 'react';
import { formatMs, shortMs, type StepWords } from '../../lib/transcript';
import type { BarOf } from '../../state/stepScale';
import { LineCounts, clockTime, dateTime } from '../common';

/** When a step was: the clock of its start, or its bar in a list with a scale. */
type StepWhen = { clock?: ReactNode } & (
  | { at: number | undefined; took?: number; barTone?: StepProps['barTone'] }
  | { at?: undefined; took?: undefined; barTone?: undefined }
);

/** What the place of a line gives it: when it was, and what stands at its end and under it. */
export type RowProps = StepWhen & {
  time?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
  className?: string;
  'data-news'?: string;
  'data-history-anchor'?: string;
  'data-history-items'?: string;
};

/** The part of `row` for line `i` of the `n` that stand in its place: the first one has its mark, the last one what stands at its end. */
export function rowOf(row: RowProps, i: number, n: number): RowProps {
  const { time, actions, below, ...start } = row;
  const { clock, at, took, className } = row;
  return {
    ...(i === 0 ? start : { clock, className, ...(at === undefined ? {} : { at, took }) }),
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

/** The scale of the list that a step stands in. Without one, the steps have a clock. */
export const StepBars = createContext<BarOf | null>(null);

/**
 * How a step shows when it was: with its bar in a list with a scale, else with the clock of its start. `work` is when it
 * worked, if that is not one moment.
 */
export function useStepPlace(): (
  start: string,
  work?: Parameters<BarOf>[0],
  barTone?: StepProps['barTone'],
) => StepWhen {
  const barOf = useContext(StepBars);
  return (start, work = { at: Date.parse(start) }, barTone) => {
    if (!barOf) return { clock: <StepClock at={start} /> };
    const bar = barOf(work);
    return bar ? { ...bar, barTone } : {};
  };
}

/**
 * How long a step took, in its largest unit, or how long it runs since `since`. The time to the second and the start are
 * in its tooltip.
 */
export function StepTime({ start, ms, since }: Readonly<{ start: string; ms?: number; since?: string }>) {
  const started = `started ${dateTime(start, true)}`;
  if (since) return <Duration short since={since} title={started} />;
  if (ms === undefined) return null;
  return <span title={`${formatMs(ms)}, ${started}`}>{shortMs(ms)}</span>;
}

/** What a step opens, when it has something to open. */
export const detailOf = (detail: false | (() => ReactNode)): { detail: () => ReactNode } | { detail?: undefined } =>
  detail ? { detail } : {};

/** A step's result words in one line, a failure among them in its tone. */
export function resultOf(result: StepWords['result']): { result?: undefined } | { result: ReactNode; tone?: 'danger' } {
  if (!result.length) return {};
  const failed = result.every((r) => r.tone === 'error');
  return {
    result: (
      <span className="truncate" title={result.map((r) => r.text).join(', ')}>
        {result.map((r, i) => (
          <Fragment key={r.text}>
            {i > 0 && ', '}
            {r.lines ? (
              <LineCounts {...r.lines} />
            ) : r.tone === 'error' && !failed ? (
              <Text as="span" tone="danger">
                {r.text}
              </Text>
            ) : (
              r.text
            )}
          </Fragment>
        ))}
      </span>
    ),
    tone: failed ? 'danger' : undefined,
  };
}
