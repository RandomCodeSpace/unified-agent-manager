// Where the work column is and what opens it: beside the conversation, a tab beside open panels, or in a sheet on a
// narrow pane; the header's button; and the move to one section from the count line.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { WorkSection } from '../StatusLine';
import { showSection, type useWorkColumnOpen } from '../WorkColumn';
import type { TaskPanels } from '../task/TaskSidePanels';

export function useWorkColumn(
  [columnOpen, setColumnOpen]: ReturnType<typeof useWorkColumnOpen>,
  /** The column has something to show. */
  workShown: boolean,
  sidePanelInline: boolean,
  panels: TaskPanels,
) {
  const { anyOpen, setPanelsAside, bringPanelsBack, waiting } = panels;
  // Beside open panels the column is a tab, also for an owner who keeps the column itself closed: a tab takes no room.
  const tabbed = anyOpen || waiting > 0;
  // The column stays mounted under a panel, which holds its place while open; as the panel closes the column comes
  // back at once, the panel leaving without its slide, so the conversation takes one width step.
  const columnMounted = sidePanelInline && (columnOpen || tabbed) && workShown;
  const columnShown = columnMounted && !anyOpen;
  if (columnShown && panels.anyMounted) panels.dropClosed();
  // The last thing in the column can go while its tab is in front: a panel is in front again, so that none is out of sight.
  const [hadWork, setHadWork] = useState(workShown);
  if (hadWork !== workShown) {
    setHadWork(workShown);
    if (!workShown) bringPanelsBack();
  }
  // The count line and the header open the column at a section: inline, as the tab in front when panels are open; else as
  // a sheet. Only without panels do they change whether the owner keeps the column open.
  const [workSheet, setWorkSheet] = useState<{ open: boolean } | null>(null);
  if (workSheet && (sidePanelInline || !workShown)) setWorkSheet(null);
  const leaveWorkSheet = useCallback(() => setWorkSheet((s) => s && { open: false }), []);
  const [seek, setSeek] = useState<{ section: WorkSection; n: number } | null>(null);
  const openColumn = useCallback(() => {
    if (!sidePanelInline) setWorkSheet({ open: true });
    else if (tabbed) setPanelsAside();
    else setColumnOpen(true);
  }, [sidePanelInline, tabbed, setPanelsAside, setColumnOpen]);
  const openSection = useCallback(
    (section: WorkSection) => {
      openColumn();
      setSeek((x) => ({ section, n: (x?.n ?? 0) + 1 }));
    },
    [openColumn],
  );
  useEffect(() => {
    if (!seek) return;
    const frame = requestAnimationFrame(() => showSection(document.querySelector('[data-work-column]'), seek.section));
    return () => cancelAnimationFrame(frame);
  }, [seek]);
  const toggleColumn = useCallback(() => {
    if (anyOpen) setPanelsAside();
    else if (waiting) bringPanelsBack();
    else setColumnOpen(!columnOpen);
  }, [anyOpen, waiting, setPanelsAside, bringPanelsBack, setColumnOpen, columnOpen]);
  const columnButton = useMemo(
    () =>
      // Without a column to show it still leads back to what waits behind one.
      sidePanelInline && (workShown || waiting) ? { shown: columnShown, waiting, onToggle: toggleColumn } : null,
    [sidePanelInline, workShown, waiting, columnShown, toggleColumn],
  );
  return {
    columnMounted,
    columnShown,
    tabbed,
    columnButton,
    openColumn,
    openSection,
    workSheet,
    leaveWorkSheet,
    dropWorkSheet: () => setWorkSheet(null),
  };
}
export type WorkColumnPlace = ReturnType<typeof useWorkColumn>;
