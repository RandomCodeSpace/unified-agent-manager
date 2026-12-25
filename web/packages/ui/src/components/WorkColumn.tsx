// The work column (DESIGN.md Work column): at the right of the conversation, the one home of what the Thread's
// agents keep beside the words. Its sections, each only when it has something: Todos (the current list, open work
// first, done rows and earlier turns folded), Agents (subagents and background commands, running first), Changes
// (the Thread's files with their line counts), Browser (the owner's browser and the Thread's tab in it), Your computer (the commands on the owner's computer) and, without a head, the checks and links (the finished turn's
// checks, the merge request, pipeline, issue, published pages and linked
// threads; the branch is on the composer, and its page on the web in the header's menu). A row opens what it names: a todo's detail, a subagent in the Conversation pane,
// a command's output, a file's change. Flat: sections are parted by space alone, and one hairline parts the
// column from the conversation. Each section renders on its own; only the clocks of running agents tick.

import { X } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { readJSON, writeJSON } from '../lib/storage';
import type { WorkSection } from './StatusLine';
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
 * The column's frame: inline, an aside at the conversation's right with one hairline between them; in a sheet (a
 * narrow pane, a phone), the same sections under a head with a close button. `children` are the sections.
 */
export function WorkColumn({
  sheet,
  hidden,
  onClose,
  children,
}: Readonly<{
  sheet?: boolean;
  /** A panel holds the column's place: the column keeps its state (folds, scroll, the focus a panel gives back) under it. */
  hidden?: boolean;
  onClose?: () => void;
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
    <aside
      aria-label="Work"
      hidden={hidden}
      data-work-column=""
      className="relative w-78 shrink-0 overflow-x-hidden overflow-y-auto overscroll-contain border-l border-hairline px-4.5 pt-2"
    >
      <h2 className="sr-only">Work</h2>
      {children}
    </aside>
  );
}

/** Brings a section of the column into view and moves the focus to its head (or its first row). */
export function showSection(root: ParentNode | null, section: WorkSection) {
  showRow(root?.querySelector<HTMLElement>(`[data-work-section="${section}"]`));
}
