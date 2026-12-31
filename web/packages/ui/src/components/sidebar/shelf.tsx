import { Row, RowList } from '@nodaic/ui';
import { memo, startTransition, useEffect, useState, type ReactNode } from 'react';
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

/** The row that opens and closes the shelf. */
export const SHELF_ID = 'sidebar-shelf';

/** Settled, under the Task list's scroller: its open rows scroll on their own within 40% of the screen, so the Task list keeps the rest. */
export const Shelf = memo(function Shelf({
  label,
  rows,
  selectedKey,
  open,
  onToggle,
  render,
  all,
  onAll,
}: Readonly<{
  label: string;
  rows: ListRow[];
  selectedKey: string | null;
  open: boolean;
  onToggle: () => void;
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
      <Row
        id={SHELF_ID}
        size="small"
        look="quiet"
        className="mt-1 shrink-0"
        expanded={open}
        onExpandedChange={onToggle}
        foldPlace="end"
        end={rows.length}
      >
        {label}
      </Row>
      <Collapse open={open} onClosed={list.onClosed}>
        {/* The Thread list keeps most of the height: the open shelf scrolls within a quarter of the screen, at most 15rem (5 rows). */}
        <div className="max-h-[min(25dvh,15rem)] overflow-y-auto overscroll-contain pb-1.5">
          <RowList label={`${label} threads`}>
            {/* The pinned copy below owns the selected row while the shelf is closed. */}
            {shown.filter((r) => r !== pinned).map((r) => render(r, true))}
            {rows.length > SHELF_CAP && (
              <Row size="small" look="quiet" onClick={onAll}>
                {all ? 'Show fewer' : `Show all ${rows.length}`}
              </Row>
            )}
          </RowList>
        </div>
      </Collapse>
      {pinned && <RowList label={`${label} threads`}>{render(pinned, true)}</RowList>}
    </>
  );
});
