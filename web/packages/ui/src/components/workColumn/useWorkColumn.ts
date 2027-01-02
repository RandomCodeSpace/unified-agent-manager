// Where the work of a thread is and what opens it: in its column beside the conversation, or in the panel's tab Work,
// which a narrow window shows over the page; the header's button; the move to one section from the live line; and the
// pages that stand in the place of its sections, and the popup of the conversation (lib/workPages.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { beforeWork } from '../../lib/threadPanel';
import { useOnce } from '../../lib/visit';
import { THREAD_ACTIONS } from '../../lib/overlays';
import { readAhead } from '../../lib/useLateCode';
import { WorkPages, type OpenPopup, type ThreadPopup, type WorkPage } from '../../lib/workPages';
import { useStableHandlers } from '../composer/stable';
import type { WorkSection } from '../StatusLine';
import { showSection, type useWorkColumnOpen } from '../WorkColumn';
import { TAB_NAME } from '../task/ThreadTabs';
import type { ThreadPanelControl } from '../task/useThreadPanel';
import { loadPages } from './OpenPage';

/** The button of the popup, when a command opens it: the ring, "…", or the menu of the thread. */
const itsButton = () =>
  ['composer-context', 'composer-setup', THREAD_ACTIONS]
    .map((id) => document.getElementById(id))
    .find((button) => button?.checkVisibility?.({ visibilityProperty: true })) ?? null;

export function useWorkColumn(
  [columnOpen, setColumnOpen]: ReturnType<typeof useWorkColumnOpen>,
  /** The column has something to show. */
  workShown: boolean,
  inline: boolean,
  { panel, anyOpen, show, bring, leave, close }: ThreadPanelControl,
) {
  const [pages] = useState(() => new WorkPages());
  /** The column is there for its page alone, and goes with it. */
  const [held, setHeld] = useState(false);
  const kept = columnOpen && workShown;
  // The column stays mounted under the panel, which has its place while it is open, and comes back at once after it.
  const columnMounted = inline && (kept || held);
  const columnShown = columnMounted && !anyOpen;
  const inWork = panel.front === 'work';
  // The live line and the header open the work at a section. Only without the panel do they change whether the owner
  // keeps the column open. A column with nothing in it is not there: the tab says so.
  const openColumn = useCallback(() => {
    pages.set(null);
    if (!inline || anyOpen || !workShown) show('work');
    else setColumnOpen(true);
  }, [pages, inline, anyOpen, workShown, show, setColumnOpen]);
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
  const opener = useRef<HTMLElement>(null);
  /** What opened with the page and closes with it. */
  const opened = useRef<'column' | 'tab' | 'panel'>(undefined);
  const [popups] = useState(() => new WorkPages<OpenPopup>());
  const closePopup = useCallback(() => popups.set(null), [popups]);
  /** Shows a page in the place of the sections, where the column is or, if it is hidden, where it opens. */
  function openPage(to: WorkPage | ThreadPopup, from?: HTMLElement | null) {
    if (to.kind === 'details') {
      const at = { anchor: from ?? itsButton(), opener: from ?? (document.activeElement as HTMLElement | null) };
      return popups.set({ ...to, ...at });
    }
    const shown = columnShown || inWork;
    // A page that leads to another one keeps the way back.
    if (!shown || !pages.now()) {
      opener.current = from ?? (document.activeElement as HTMLElement | null);
      opened.current = shown ? undefined : !inline ? 'panel' : anyOpen ? 'tab' : 'column';
    }
    pages.set(to);
    if (shown) return;
    if (!inline) show('work');
    else if (anyOpen) bring('work');
    else setHeld(true);
  }
  function closePage() {
    // It covers the conversation: the page goes with it.
    if (opened.current === 'panel') return close();
    pages.set(null);
    if (opened.current === 'tab' && before) bring(before);
    setHeld(false);
  }
  const ways = useStableHandlers({ openPage, closePage });
  // Once the thread is on screen, so that the first press shows the page at once.
  useEffect(() => {
    const timer = window.setTimeout(() => readAhead(loadPages), 2000);
    return () => window.clearTimeout(timer);
  }, []);
  const toggleColumn = useCallback(() => {
    if (before) bring(before);
    else if (inWork) {
      leave();
      if (inline && kept) setColumnOpen(false);
    } else if (columnShown) {
      pages.set(null);
      setHeld(false);
      if (kept) setColumnOpen(false);
    } else {
      // The work can come a moment after the press, or with the first turn: then the column has it.
      if (!anyOpen) setColumnOpen(true);
      if (anyOpen || !workShown) bring('work');
    }
  }, [pages, inline, before, inWork, columnShown, kept, anyOpen, workShown, bring, leave, setColumnOpen]);
  const columnButton = useMemo(
    () => ({
      shown: columnShown || inWork,
      label: before
        ? `Back to ${TAB_NAME[before]}`
        : columnShown || inWork
          ? 'Close the work column'
          : 'Open the work column',
      // In a narrow window there is no place beside the conversation: the work opens over the page.
      onToggle: inline || inWork ? toggleColumn : openColumn,
    }),
    [inline, columnShown, inWork, before, toggleColumn, openColumn],
  );
  return {
    columnMounted,
    columnShown,
    columnButton,
    openColumn,
    openSection,
    leaveWork,
    pages,
    opener,
    popups,
    closePopup,
    ...ways,
  };
}
export type WorkColumnPlace = ReturnType<typeof useWorkColumn>;
