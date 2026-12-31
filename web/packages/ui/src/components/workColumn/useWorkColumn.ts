// Where the work of a thread is and what opens it: in its column beside the conversation, or in the panel's tab Work,
// which a narrow window shows over the page; the header's button; and the move to one section from the count line.

import { useCallback, useMemo, useState } from 'react';
import { beforeWork } from '../../lib/threadPanel';
import { useOnce } from '../../lib/visit';
import type { WorkSection } from '../StatusLine';
import { showSection, type useWorkColumnOpen } from '../WorkColumn';
import { TAB_NAME } from '../task/ThreadTabs';
import type { ThreadPanelControl } from '../task/useThreadPanel';

export function useWorkColumn(
  [columnOpen, setColumnOpen]: ReturnType<typeof useWorkColumnOpen>,
  /** The column has something to show. */
  workShown: boolean,
  inline: boolean,
  { panel, anyOpen, show, bring, leave }: ThreadPanelControl,
) {
  // The column stays mounted under the panel, which has its place while it is open, and comes back at once after it.
  const columnMounted = inline && columnOpen && workShown;
  const columnShown = columnMounted && !anyOpen;
  const inWork = panel.front === 'work';
  // The count line and the header open the work at a section. Only without the panel do they change whether the owner
  // keeps the column open. A column with nothing in it is not there: the tab says so.
  const openColumn = useCallback(() => {
    if (!inline || anyOpen || !workShown) show('work');
    else setColumnOpen(true);
  }, [inline, anyOpen, workShown, show, setColumnOpen]);
  /** A row of it that leads into the conversation gives that its place back. */
  const leaveWork = useCallback(() => {
    if (!inline) leave('work');
  }, [inline, leave]);
  const [seek, setSeek] = useState<{ section: WorkSection; n: number } | null>(null);
  const openSection = useCallback(
    (section: WorkSection) => {
      openColumn();
      setSeek((x) => ({ section, n: (x?.n ?? 0) + 1 }));
    },
    [openColumn],
  );
  useOnce(seek, ({ section }) => {
    const frame = requestAnimationFrame(() => showSection(document.querySelector('[data-work-column]'), section));
    return () => cancelAnimationFrame(frame);
  });
  const before = inWork ? beforeWork(panel) : undefined;
  const toggleColumn = useCallback(() => {
    if (before) bring(before);
    else if (inWork) leave();
    else if (columnShown) setColumnOpen(false);
    else if (anyOpen || !workShown) bring('work');
    else setColumnOpen(true);
  }, [before, inWork, columnShown, anyOpen, workShown, bring, leave, setColumnOpen]);
  const columnButton = useMemo(
    () =>
      inline
        ? {
            shown: columnShown || inWork,
            label: before
              ? `Back to ${TAB_NAME[before]}`
              : columnShown || inWork
                ? 'Close the work column'
                : 'Open the work column',
            onToggle: toggleColumn,
          }
        : null,
    [inline, columnShown, inWork, before, toggleColumn],
  );
  return { columnMounted, columnShown, columnButton, openColumn, openSection, leaveWork };
}
export type WorkColumnPlace = ReturnType<typeof useWorkColumn>;
