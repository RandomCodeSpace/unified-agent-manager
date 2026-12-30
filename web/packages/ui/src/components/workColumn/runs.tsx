// What the sections of the work column that list work share (Agents, Threads, Commands): the clock of a row, and the
// order of the rows, what runs first, then what failed, then the ended ones folded.
import { useContext, useState, type ReactNode } from 'react';
import type { SubagentStatus } from '../../api';
import { countParts, countSubagents } from '../../lib/subagents';
import { formatMs } from '../../lib/transcript';
import { useOffScreen, useSecond } from '../common';
import { CoveredContext } from '../../lib/covered';
import { KeptFold, RIGHT } from './parts';

/** Time since `start` (to `end` once it ended), a second at a time while it runs on screen; still once the column closes or scrolls away. */
export function Elapsed({ start, end, running }: Readonly<{ start?: string; end?: string; running: boolean }>) {
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  const covered = useContext(CoveredContext);
  const off = useOffScreen(el) || covered;
  const now = useSecond(running && !!start && !off);
  const from = start ? Date.parse(start) : Number.NaN;
  const to = running ? now : end ? Date.parse(end) : Number.NaN;
  const ms = to - from;
  return (
    // A running clock is out of the row's name: a screen reader would read the row in focus again each second.
    <span ref={setEl} aria-hidden={running || undefined} className={RIGHT}>
      {Number.isFinite(ms) ? formatMs(Math.floor(Math.max(0, ms) / 1000) * 1000) : ''}
    </span>
  );
}

/** A section's rows: what runs, then what failed, then the others folded under their count ("2 finished · 1 stopped"). */
export function Runs<T>({
  items,
  status,
  row,
  storageKey,
}: Readonly<{
  items: readonly T[];
  status: (item: T) => SubagentStatus;
  row: (item: T) => ReactNode;
  /** Keeps the fold open or closed (KeptFold). */
  storageKey: string;
}>) {
  const running = items.filter((x) => status(x) === 'running');
  const failed = items.filter((x) => status(x) === 'failed');
  const ended = items.filter((x) => !['running', 'failed'].includes(status(x)));
  const words = countParts(countSubagents(ended.map((x) => ({ status: status(x) }))));
  return (
    <>
      {running.length + failed.length > 0 && <ul className="flex flex-col">{[...running, ...failed].map(row)}</ul>}
      {ended.length > 0 && (
        <KeptFold label={words.map((p) => p.text).join(' · ')} storageKey={storageKey}>
          <ul className="flex flex-col">{ended.map(row)}</ul>
        </KeptFold>
      )}
    </>
  );
}
