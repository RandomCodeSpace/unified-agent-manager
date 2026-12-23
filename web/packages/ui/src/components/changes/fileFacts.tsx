// What Changes says about a file in its list and at the head of its diff.
import type { ChangeFile } from '../../api';
import { cn } from '../../lib/cn';
import { lineCountsText } from '../../lib/cost';
import { statusLetter } from '../../lib/review';
import { LineCounts } from '../common';

export const splitPath = (p: string) => ({
  dir: p.slice(0, p.lastIndexOf('/') + 1),
  name: p.slice(p.lastIndexOf('/') + 1),
});

export const changeCounts = (f: ChangeFile) =>
  f.binary ? 'binary' : f.counts_unknown ? 'counts unknown' : lineCountsText(f.additions, f.deletions);

const STATUS_TONE: Record<string, string> = {
  A: 'text-success',
  U: 'text-success',
  D: 'text-error',
  M: 'text-warning',
};

/** A file's status as git's letter, in its tone. */
export function StatusLetter({ status }: Readonly<{ status: string }>) {
  const letter = statusLetter(status);
  return (
    // A sign, not a word of the row: drawn by the style, so the row's text is its name's.
    <span
      aria-hidden="true"
      title={status}
      data-letter={letter}
      className={cn(
        'w-3 shrink-0 text-center font-mono text-code-sm font-semibold before:content-[attr(data-letter)]',
        STATUS_TONE[letter] ?? 'text-muted',
      )}
    />
  );
}

/** What a file's line counts say, or why it has none. */
export function Counts({ file: f }: Readonly<{ file: ChangeFile }>) {
  if (f.binary || f.counts_unknown)
    return <span className="shrink-0 text-caption text-muted">{f.binary ? 'binary' : '—'}</span>;
  return (
    <span className="shrink-0 text-caption tabular-nums">
      <LineCounts additions={f.additions} deletions={f.deletions} />
    </span>
  );
}

/** The line counts of these files together, and whether every one of them has counts. */
export function totals(files: ChangeFile[]) {
  const countsKnown = files.every((f) => !f.counts_unknown);
  const adds = files.reduce((n, f) => n + f.additions, 0);
  const dels = files.reduce((n, f) => n + f.deletions, 0);
  return { countsKnown, adds, dels };
}
