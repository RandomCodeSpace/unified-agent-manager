import { Row, flash } from '@nodaic/ui';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, SessionSummary } from '../../api';
import { usePage } from '../../lib/page';
import { threadGroups } from '../../lib/tasks';
import { useDrafts } from '../../lib/useDrafts';
import { settledItem } from './items';
import { groupSections, ThreadRows } from './threadRows';

/**
 * Settled, under the list of Threads: a row that opens and closes it, and its own list, at most 15rem or a quarter of the
 * screen high, so the Threads keep the rest. Closed, it shows only the Thread that is open.
 */
export const Shelf = memo(function Shelf({
  threads,
  projectOf,
  current,
  open,
  onToggle,
}: Readonly<{
  threads: SessionSummary[];
  projectOf: ReadonlyMap<string, Project>;
  current?: string;
  open: boolean;
  onToggle: () => void;
}>) {
  const drafts = useDrafts();
  const sessions = usePage((s) => (open ? s.sessions : undefined));
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const sections = useMemo(() => {
    const visible = open ? threads : threads.filter((s) => s.id === current);
    return groupSections(
      threadGroups(visible, sessions),
      (s) => settledItem(s, projectOf.get(s.project_id), s.id !== current && !!drafts.words(s.id)),
      open ? (id) => !!closed[id] : undefined,
    );
  }, [threads, open, current, projectOf, drafts, sessions, closed]);
  // A Thread that settles goes into the closed shelf: its row says where.
  const head = useRef<HTMLDivElement>(null);
  const before = useRef(threads.length);
  useEffect(() => {
    if (!open && threads.length > before.current && head.current) flash(head.current);
    before.current = threads.length;
  }, [threads.length, open]);
  if (threads.length === 0) return null;
  return (
    <>
      <div ref={head}>
        <Row
          size="small"
          look="quiet"
          className="mt-1 shrink-0"
          expanded={open}
          onExpandedChange={onToggle}
          foldPlace="end"
          end={threads.length}
        >
          Settled
        </Row>
      </div>
      {sections.length > 0 && (
        <ThreadRows
          label="Settled threads"
          fits
          className="-mx-2 max-h-[min(25dvh,15rem)]"
          sections={sections}
          onFold={(id, next) => setClosed((old) => ({ ...old, [id]: !next }))}
          projectOf={projectOf}
          current={current}
        />
      )}
    </>
  );
});
