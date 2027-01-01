import { Meter, InfoTip } from '@nodaic/ui';
import { useEffect, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type SessionSummary, type TimeSplit } from '../api';
import { formatMs } from '../lib/transcript';
import { plural } from '../lib/plural';
import { ItemFold, Quiet } from './workColumn/facts';

/** Tool rows shown before the rest fold. */
const TOP_TOOLS = 6;

export const time = (ms: number) => (ms <= 0 ? '0s' : (formatMs(ms) ?? '0s'));

/**
 * The Thread's split, read from its journal on mount and again when its state, usage or context report changes (as
 * the native metrics do); nothing polls.
 */
export function useTimeSplit(session: SessionSummary, asked: number): { split: TimeSplit | null; error: string } {
  const api = useApi();
  const [split, setSplit] = useState<TimeSplit | null>(null);
  const [error, setError] = useState('');
  const live = [session.usage?.ai_units, session.context?.used, session.state].join('\u0000');
  useEffect(() => {
    const controller = new AbortController();
    api.taskTimeSplit(session.id, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setSplit(data);
          setError('');
        }
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setError(describeError(err).slice(0, 512));
      },
    );
    return () => controller.abort();
  }, [api, session.id, live, asked]);
  return { split, error };
}

/** Each tool's own local time on a thin bar: the top rows, the rest folded, then the caveat. */
export function ToolTimes({ split }: Readonly<{ split: TimeSplit }>) {
  const scale = Math.max(split.local_ms, split.tools[0]?.ms ?? 0);
  const tool = (t: TimeSplit['tools'][number]) => (
    <li key={t.name} className="contents">
      <span className="min-w-0 truncate font-mono text-caption" title={t.name}>
        {t.name}
      </span>
      <Meter aria-hidden="true" label="Local time" size="small" tone="neutral" value={t.ms} max={scale || 1} />
      <span className="text-right text-muted">
        {t.runs}
        <span className="sr-only">{t.runs === 1 ? ' run' : ' runs'}</span>
      </span>
      <span className="text-right font-medium">{time(t.ms)}</span>
    </li>
  );
  const grid =
    'grid grid-cols-[minmax(0,8rem)_minmax(2rem,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5 text-ui tabular-nums';
  return (
    <>
      <ul className={grid}>{split.tools.slice(0, TOP_TOOLS).map(tool)}</ul>
      {split.tools.length > TOP_TOOLS && (
        <ItemFold label={plural(split.tools.length - TOP_TOOLS, 'more tool')}>
          <ul className={grid}>{split.tools.slice(TOP_TOOLS).map(tool)}</ul>
        </ItemFold>
      )}
      <Quiet>
        Without waiting{' '}
        <InfoTip label="these times">
          Each tool's own run time, without the time it waited. Runs that overlap count for each tool.
        </InfoTip>
      </Quiet>
    </>
  );
}
