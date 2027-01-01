// What the sections of the work column that list work share (Agents, Threads, Commands): the clock of a row, and the
// order of the rows: what waits on the owner, what failed, what runs, then the ended ones folded.
import { RowList } from '@nodaic/ui';
import { CircleX } from 'lucide-react';
import { useContext, useRef, useState, type ReactNode } from 'react';
import type { SubagentStatus } from '../../api';
import { countParts, countSubagents } from '../../lib/subagents';
import { formatMs } from '../../lib/transcript';
import { StateGlyph, useOffScreen, useSecond, WorkingMark } from '../common';
import { cn } from '../../lib/cn';
import { CoveredContext } from '../../lib/covered';
import { GLYPH, KeptFold, RIGHT } from './parts';

/** A row's time: seconds in the first minute, then only minutes. A list is read at a glance, and seconds that count beside each other are noise. */
const rowTime = (ms: number) => formatMs(Math.floor(ms / 1000) * 1000)?.replace(/m \d+s$/, 'm');
const MINUTE = 60_000;

/** The mark of a row: what waits on the owner, what failed and what runs have one, in the same column. */
export function runMark(status?: SubagentStatus, waits?: 'Needs answer' | 'Needs permission' | false): ReactNode {
  if (waits) return <StateGlyph status={waits} />;
  if (status === 'failed') return <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />;
  return status === 'running' ? <WorkingMark /> : undefined;
}

/** Time since `start` (to `end` once it ended), while it runs on screen; still once the column closes or scrolls away. */
export function Elapsed({ start, end, running }: Readonly<{ start?: string; end?: string; running: boolean }>) {
  const place = useRef<HTMLSpanElement>(null);
  const covered = useContext(CoveredContext);
  const off = useOffScreen(place) || covered;
  const from = start ? Date.parse(start) : Number.NaN;
  // Past the first minute only its minutes show: it looks at the clock less often.
  const [long, setLong] = useState(false);
  const now = useSecond(running && !!start && !off, long ? 10_000 : 1000);
  if (now - from >= MINUTE !== long) setLong(!long);
  const to = running ? now : end ? Date.parse(end) : Number.NaN;
  const ms = to - from;
  return (
    // A running clock is out of the row's name: a screen reader would read the row in focus again each second.
    <span ref={place} aria-hidden={running || undefined} className={RIGHT}>
      {Number.isFinite(ms) ? rowTime(Math.max(0, ms)) : ''}
    </span>
  );
}

/** Whether it ended: what failed did not, it still needs a look. */
export const hasEnded = (status: SubagentStatus) => status !== 'running' && status !== 'failed';

/** "2 finished, 1 stopped", of what ended. */
export const endedText = (ended: readonly SubagentStatus[]) =>
  countParts(countSubagents(ended.map((status) => ({ status }))))
    .map((p) => p.text)
    .join(', ');

/** A section's rows: what waits on the owner, what failed, what runs, then the others folded under their count ("2 finished, 1 stopped"). */
export function Runs<T>({
  items,
  status,
  waits,
  stays,
  label,
  row,
  storageKey,
}: Readonly<{
  items: readonly T[];
  status: (item: T) => SubagentStatus;
  waits?: (item: T) => boolean;
  /** It is open in its place, and the fold does not take it away as it ends (useStays). */
  stays?: (item: T) => boolean;
  /** The name of the list where each row is a `Row` and nothing else: then the arrow keys go through them. */
  label?: string;
  row: (item: T) => ReactNode;
  /** Keeps the fold open or closed (KeptFold). */
  storageKey: string;
}>) {
  const rank = (x: T) => (waits?.(x) ? 0 : status(x) === 'failed' ? 1 : 2);
  const folds = (x: T) => hasEnded(status(x)) && !stays?.(x);
  const open = items.filter((x) => !folds(x)).sort((a, b) => rank(a) - rank(b));
  const ended = items.filter(folds);
  const list = (rows: readonly T[]) =>
    label ? <RowList label={label}>{rows.map(row)}</RowList> : <ul className="flex flex-col">{rows.map(row)}</ul>;
  return (
    <>
      {open.length > 0 && list(open)}
      {ended.length > 0 && (
        <KeptFold label={endedText(ended.map(status))} storageKey={storageKey}>
          {list(ended)}
        </KeptFold>
      )}
    </>
  );
}
