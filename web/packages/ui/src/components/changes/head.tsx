// The parts of the head of Changes: what the list holds, and the steps through it.
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ChangeFile } from '../../api';
import { LineCounts } from '../common';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { totals } from './fileFacts';

/** The head's count of files and lines; in a narrow panel its later facts leave first. */
export function HeadCounts({
  files,
  committedCount,
  viewedCount,
}: Readonly<{ files: ChangeFile[]; committedCount: number; viewedCount: number }>) {
  const { countsKnown, adds, dels } = totals(files);
  return (
    <span className="@container/counts flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-caption whitespace-nowrap tabular-nums text-muted">
      <span className="truncate">
        {files.length} {files.length === 1 ? 'file' : 'files'}
      </span>
      {countsKnown && (adds > 0 || dels > 0) && (
        <span className="inline-flex shrink-0 items-center gap-1 @max-[96px]/counts:sr-only">
          <span aria-hidden="true"> · </span>
          <LineCounts additions={adds} deletions={dels} />
        </span>
      )}
      {committedCount > 0 && (
        <span className="shrink-0 @max-[520px]/changes:sr-only"> · {committedCount} committed</span>
      )}
      {viewedCount > 0 && (
        <span className="shrink-0 @max-[440px]/changes:sr-only">
          {' '}
          ·{' '}
          <span>
            {viewedCount} of {files.length} viewed
          </span>
        </span>
      )}
    </span>
  );
}

/** Previous and Next through the listed files. */
export function FileSteps({
  at,
  count,
  step,
}: Readonly<{
  /** The open file's place in the list. */
  at: number;
  count: number;
  step: (by: number) => void;
}>) {
  return (
    <span className="flex shrink-0 items-center">
      <span className="sr-only">
        {at + 1} of {count}
      </span>
      <Tip label="Previous file">
        <Button
          size="icon-md"
          aria-label="Previous file"
          tone="neutral"
          aria-disabled={at === 0 || undefined}
          onClick={() => step(-1)}
        >
          <ChevronUp />
        </Button>
      </Tip>
      <Tip label="Next file">
        <Button
          size="icon-md"
          aria-label="Next file"
          tone="neutral"
          aria-disabled={at === count - 1 || undefined}
          onClick={() => step(1)}
        >
          <ChevronDown />
        </Button>
      </Tip>
    </span>
  );
}
