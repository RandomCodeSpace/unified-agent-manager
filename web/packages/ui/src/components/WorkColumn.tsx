// The work column (DESIGN.md Work column): at the right of the conversation, the one home of what the Thread's
// agents keep beside the words. Its sections, each only when it has something: Todos (the current list, open work
// first, done rows and earlier turns folded), Agents (the subagents), Threads (the ones this Thread started) and Commands
// (the background commands), each with what runs first, Changes
// (the Thread's files with their line counts), Browser (the owner's browser and the Thread's tab in it), Your computer (the commands on the owner's computer) and, without a head, the checks and links (the finished turn's
// checks, the merge request, pipeline, issue, published pages and linked
// threads; the branch is on the composer, and its page on the web in the header's menu). A row opens what it names: a todo's detail, a subagent in the Conversation pane,
// a command's output, a file's change. Flat: sections are parted by space alone, and one hairline parts the
// column from the conversation. Each section renders on its own; only the clocks of running agents tick.

import { X } from 'lucide-react';
import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { readJSON, writeJSON } from '../lib/storage';
import type { WorkSection } from './StatusLine';
import { PanelClose, PanelEdge, PanelHeader, TabRow, usePanelEscape, usePanelRef, type Tabbed } from './ui/side-panel';
import { showRow } from './workColumn/parts';

const COLUMN_KEY = 'uam.workColumn';

/** Whether the owner keeps the work column open, per browser; open by default. */
export function useWorkColumnOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => readJSON<boolean>(COLUMN_KEY, true) !== false);
  const set = useCallback((next: boolean) => {
    setOpen(next);
    writeJSON(COLUMN_KEY, next);
  }, []);
  return [open, set];
}

/**
 * The column's frame: inline, an aside at the conversation's right with one hairline between them, or beside open
 * panels one of their tabs; in a sheet (a narrow pane, a phone), the same sections under a head with a close button.
 * `children` are the sections.
 */
export function WorkColumn({
  sheet,
  onClose,
  children,
  ...inline
}: Readonly<{
  sheet?: boolean;
  /** A panel holds the column's place: the column keeps its state (folds, scroll, the focus a panel gives back) under it. */
  hidden?: boolean;
  /** While panels are open. */
  tabs?: Tabbed | null;
  /** Closes the sheet, or the open panels. */
  onClose?: () => void;
  /** The column goes with the focus in it. */
  onFocusGone?: () => void;
  children: ReactNode;
}>) {
  if (sheet)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-header shrink-0 items-center gap-2 pr-2 pl-4">
          <h2 className="min-w-0 flex-1 truncate text-title text-ink">Work</h2>
          <button
            type="button"
            aria-label="Close"
            className="grid size-8 place-items-center rounded-sm text-muted hover:bg-fill-hover pointer-coarse:size-11"
            onClick={onClose}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The press is a button's or a link's inside it, which the keyboard presses too. */}
        <div
          data-work-column=""
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1"
          // A row that opens something elsewhere (a panel, the subagent's view) closes the sheet; a fold or a reader keeps it.
          // After the row's own action: without motion the sheet is gone at once, and the press would never reach the row.
          onClick={(e) => {
            const control = (e.target as Element).closest('button, a');
            // A press in a reader or popover the column opened comes here too: it is drawn elsewhere, and the sheet stays.
            if (
              control &&
              e.currentTarget.contains(control) &&
              !control.matches('[aria-expanded], [aria-haspopup]:not([data-work-head])')
            )
              onClose?.();
          }}
        >
          {children}
        </div>
      </div>
    );
  return (
    <InlineColumn {...inline} onClose={onClose}>
      {children}
    </InlineColumn>
  );
}

const STAY = () => {};

/** One box for both, so that the sections stay as they are when the column becomes a tab and back. */
function InlineColumn({
  hidden,
  tabs,
  onClose = STAY,
  onFocusGone = STAY,
  children,
}: Readonly<{
  hidden?: boolean;
  tabs?: Tabbed | null;
  onClose?: () => void;
  onFocusGone?: () => void;
  children: ReactNode;
}>) {
  const inside = useRef<HTMLDivElement>(null);
  const panelRef = usePanelRef();
  const inFront = !!tabs?.row;
  usePanelEscape(inside, inFront, onClose);
  const focusGone = useEffectEvent(onFocusGone);
  useLayoutEffect(() => {
    const box = inside.current;
    return () => {
      if (box?.contains(document.activeElement)) focusGone();
    };
  }, []);
  // One element while its tabs stay the same, so that the steps of the conversation, which draw the column, end here.
  const head = useMemo(
    () =>
      tabs?.row ? (
        <TabRow value={tabs}>
          <PanelEdge>
            <PanelHeader title={null} end={<PanelClose label="Close the open panel" onClick={onClose} />} />
          </PanelEdge>
        </TabRow>
      ) : (
        <h2 className="sr-only">Work</h2>
      ),
    [tabs, onClose],
  );
  return (
    <aside
      ref={inFront ? panelRef : undefined}
      aria-label="Work"
      hidden={hidden}
      data-work-column=""
      className={cn(
        'relative flex shrink-0 flex-col',
        tabs ? 'w-[var(--panel-w,var(--details-slot))]' : 'w-78 border-l border-hairline',
      )}
    >
      <div
        ref={inside}
        className="flex min-h-0 flex-1 flex-col"
        {...(tabs && { role: 'tabpanel', id: tabs.panel, 'aria-labelledby': inFront ? tabs.tab : undefined })}
      >
        {head}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4.5 pt-2">
          {children}
        </div>
      </div>
    </aside>
  );
}

/** Brings a section of the column into view and moves the focus to its head (or its first row). */
export function showSection(root: ParentNode | null, section: WorkSection) {
  showRow(root?.querySelector<HTMLElement>(`[data-work-section="${section}"]`));
}
