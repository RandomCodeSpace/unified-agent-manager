import { ChevronRight } from 'lucide-react';
import { startTransition, useEffect, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button, rowClass as baseRowClass } from '../ui/button';
import { Collapse, usePresence } from '../ui/collapse';
import type { ListRow } from './order';

/** Settled shows its latest this many rows until "Show all". */
const SHELF_CAP = 10;

/** "Show all" mounts this many more rows a frame, so the click paints at once and no one commit sets up every row. */
const SHELF_BATCH = 40;

/** A section's rows on screen: the first `SHELF_CAP` unless `all` (the first `cap` of all), plus the selected one when it is older. */
function capRows(rows: ListRow[], all: boolean, selectedKey: string | null, cap = Infinity): ListRow[] {
  const limit = all ? cap : SHELF_CAP;
  if (rows.length <= limit) return rows;
  const head = rows.slice(0, limit);
  const picked = rows.find((r) => r.key === selectedKey);
  return picked && !head.includes(picked) ? [...head, picked] : head;
}

/** The keys of a section's rows on screen, in order: its header (`shelf:<label>`), then its Tasks while open (and `more:<label>` past the cap), else the selected one pinned below it. */
export function shelfKeys(
  label: string,
  rows: ListRow[],
  open: boolean,
  selectedKey: string | null,
  all: boolean,
): string[] {
  if (rows.length === 0) return [];
  return [
    `shelf:${label}`,
    ...capRows(rows, all, selectedKey)
      .filter((r) => open || r.key === selectedKey)
      .map((r) => r.key),
    ...(open && rows.length > SHELF_CAP ? [`more:${label}`] : []),
  ];
}

/** Settled, under the Task list's scroller: its open rows scroll on their own within 40% of the screen, so the Task list keeps the rest. */
export function Shelf({
  label,
  rows,
  selectedKey,
  open,
  onToggle,
  tabStop,
  render,
  all,
  onAll,
}: Readonly<{
  label: string;
  rows: ListRow[];
  selectedKey: string | null;
  open: boolean;
  onToggle: () => void;
  /** The key of the row holding the list's tab stop. */ tabStop?: string;
  /** Every row, not only the latest SHELF_CAP. */ all: boolean;
  onAll: () => void;
  render: (row: ListRow, compact: boolean) => ReactNode;
}>) {
  // The selected row moves to its pinned copy once the closing list has stepped away, not while it fades.
  const list = usePresence(open);
  // "Show all" adds its rows a batch a frame while the list is open.
  const [mounted, setMounted] = useState(SHELF_CAP);
  if (!all && mounted !== SHELF_CAP) setMounted(SHELF_CAP);
  const more = all && open && rows.length > mounted;
  useEffect(() => {
    if (!more) return;
    const frame = requestAnimationFrame(() => startTransition(() => setMounted((n) => n + SHELF_BATCH)));
    return () => cancelAnimationFrame(frame);
  }, [more, mounted]);
  if (rows.length === 0) return null;
  const pinned = !list.mounted ? rows.find((r) => r.key === selectedKey) : undefined;
  const shown = capRows(rows, all, selectedKey, mounted);
  return (
    <>
      <button
        type="button"
        data-nav={`shelf:${label}`}
        tabIndex={tabStop === `shelf:${label}` ? 0 : -1}
        aria-expanded={open}
        className={cn(
          baseRowClass,
          'mt-1 h-7 shrink-0 py-0 text-caption text-muted hover:text-body focus-visible:-outline-offset-2 pointer-coarse:h-11',
        )}
        onClick={onToggle}
      >
        <span>{label}</span>
        <span className="ml-auto tabular-nums">{rows.length}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 text-faint transition-transform duration-120 ease-app', open && 'rotate-z-90')}
        />
      </button>
      <Collapse open={open} onClosed={list.onClosed}>
        {/* The Thread list keeps most of the height: the open shelf scrolls within a quarter of the screen, at most 15rem (5 rows). */}
        <div className="max-h-[min(25dvh,15rem)] overflow-y-auto overscroll-contain">
          <ul className="flex flex-col gap-px pt-px">
            {/* The pinned copy below owns the selected row while the shelf is closed. */}
            {shown.filter((r) => r !== pinned).map((r) => render(r, true))}
          </ul>
          {rows.length > SHELF_CAP && (
            <Button
              size="sm"
              variant="subtle"
              data-nav={`more:${label}`}
              tabIndex={tabStop === `more:${label}` ? 0 : -1}
              className="mt-px w-full justify-start text-caption font-normal text-muted focus-visible:-outline-offset-2 pointer-coarse:h-11"
              onClick={onAll}
            >
              {all ? 'Show fewer' : `Show all ${rows.length}`}
            </Button>
          )}
        </div>
      </Collapse>
      {pinned && <ul className="flex flex-col gap-px">{render(pinned, true)}</ul>}
    </>
  );
}
