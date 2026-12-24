// Where the work column is and what opens it: beside the conversation, under a panel that holds its place, or in a sheet
// on a narrow pane; the header's button; and the move to one section from the count line.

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
  // The column stays mounted under a panel, which holds its place while open; as the panel closes the column comes
  // back at once, the panel leaving without its slide, so the conversation takes one width step.
  const columnMounted = sidePanelInline && columnOpen && workShown;
  const columnShown = columnMounted && !panels.anyOpen;
  if (columnShown && panels.anyMounted) panels.dropClosed();
  const { setPanelsAside, bringPanelsBack, waiting } = panels;
  // The count line and the header open the column at a section: inline, in place of any panel; else as a sheet.
  const [workSheet, setWorkSheet] = useState<{ open: boolean } | null>(null);
  if (workSheet && (sidePanelInline || !workShown)) setWorkSheet(null);
  const leaveWorkSheet = useCallback(() => setWorkSheet((s) => s && { open: false }), []);
  const [seek, setSeek] = useState<{ section: WorkSection; n: number } | null>(null);
  const openColumn = useCallback(() => {
    if (sidePanelInline) {
      setPanelsAside();
      setColumnOpen(true);
    } else setWorkSheet({ open: true });
  }, [sidePanelInline, setPanelsAside, setColumnOpen]);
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
  const anyOpen = panels.anyOpen;
  const toggleColumn = useCallback(() => {
    if (anyOpen) {
      setPanelsAside();
      setColumnOpen(true);
    } else if (waiting) bringPanelsBack();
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
    columnButton,
    openColumn,
    openSection,
    workSheet,
    leaveWorkSheet,
    dropWorkSheet: () => setWorkSheet(null),
  };
}
export type WorkColumnPlace = ReturnType<typeof useWorkColumn>;
