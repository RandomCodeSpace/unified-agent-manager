import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { X } from 'lucide-react';
import type { Changes as ChangesData } from '../../api';
import { cn } from '../../lib/cn';
import { nameTails, tailOf } from '../../lib/filePaths';
import type { PanelTab } from '../../lib/panelTabs';
import type { PreviewTarget } from '../../lib/previewContext';
import { outputHeading } from '../CommandOutput';
import { LineCounts } from '../common';
import { Button, corner } from '../ui/button';
import { changeTotals } from '../workColumn/changes';

/** The end of a file's name that no narrow tab cuts: its ending, and what tells two of them apart. */
const TAIL = 7;
/** A name this short is never cut. */
const SHORT = 9;

/** A file's path for its tab; one of another Project is in that Project's folder. */
const placeOf = ({ alone, badge, path, description, name }: PreviewTarget) =>
  (alone ? `${badge}/` : '') + (path ?? description ?? name);

/** What a tab says, and the whole of it. A file shows its name, and the end of its path that tells it apart when another tab's file has the same name. */
function words(tab: PanelTab, tabs: PanelTab[]): { label: string; full?: string } {
  switch (tab.kind) {
    case 'changes':
      return { label: 'Changes' };
    case 'charts':
      return { label: 'Pinned charts' };
    case 'pages':
      return { label: 'Published pages' };
    case 'output':
      return { label: outputHeading(tab.output) };
    case 'file': {
      const { name, folder, published } = tab.target;
      // A page has a title, not a path.
      if (published) return { label: name, full: `${name}, version ${published.version}` };
      const full = placeOf(tab.target);
      if (folder !== undefined) return { label: name, full };
      const files = tabs.flatMap((t) =>
        t.kind === 'file' && t.target.folder === undefined && !t.target.published ? placeOf(t.target) : [],
      );
      return { label: tailOf(nameTails(files), full) ?? name, full };
    }
  }
}

/** The row of tabs in a panel's head, once more than one thing is open: one shows at a time. */
export function TabStrip({
  id,
  panelId,
  tabs,
  front,
  frontRef,
  changes,
  onShow,
  onClose,
}: Readonly<{
  /** The start of each tab's id; its place in the row follows. */
  id: string;
  panelId: (key: string) => string;
  tabs: PanelTab[];
  front: string;
  /** The tab in front, which takes the focus as it comes there; none in the panel that gives way to it. */
  frontRef?: RefObject<HTMLButtonElement | null>;
  changes: ChangesData | null;
  onShow: (key: string) => void;
  onClose: (key: string) => void;
}>) {
  const at = tabs.findIndex((t) => t.key === front);
  const totals = changeTotals(changes);
  const own = useRef<HTMLButtonElement>(null);
  const chosenRef = useCallback(
    (el: HTMLButtonElement | null) => {
      own.current = el;
      if (frontRef) frontRef.current = el;
      return () => {
        if (own.current === el) own.current = null;
        if (frontRef?.current === el) frontRef.current = null;
      };
    },
    [frontRef],
  );
  useLayoutEffect(() => {
    own.current?.parentElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [at, tabs.length]);
  const onKeyDown = (e: KeyboardEvent) => {
    const to = {
      ArrowLeft: (at - 1 + tabs.length) % tabs.length,
      ArrowRight: (at + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[e.key];
    if (e.key === 'Delete') onClose(front);
    else if (to !== undefined) onShow(tabs[to].key);
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="tablist"
      aria-label="Open panels"
      className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]"
    >
      {tabs.map((tab, i) => {
        const { label, full } = words(tab, tabs);
        const chosen = i === at;
        // A file's name is cut in its middle: its end does not shrink.
        const cut = tab.kind === 'file' && label.length > SHORT ? label.length - TAIL : label.length;
        return (
          <div
            key={tab.key}
            className={cn(
              'relative flex h-8 max-w-60 items-center pointer-coarse:h-11',
              label.length > SHORT ? 'min-w-26 pointer-coarse:min-w-32' : 'shrink-0',
              // A command's long line gives all its room before the others give any.
              tab.kind === 'output' && 'shrink-[100000]',
              corner.sm,
              chosen
                ? 'bg-fill text-ink shadow-highlight-tonal forced-chosen'
                : 'text-muted hover:bg-fill-hover hover:text-ink forced-edge',
            )}
          >
            <button
              ref={chosen ? chosenRef : undefined}
              type="button"
              role="tab"
              id={`${id}${i}`}
              aria-selected={chosen}
              aria-controls={panelId(tab.key)}
              aria-label={label}
              aria-describedby={`${id}-close`}
              aria-keyshortcuts="Delete"
              tabIndex={chosen ? 0 : -1}
              title={full ?? label}
              className={cn(
                'flex h-full min-w-0 flex-1 items-center pr-1 pl-2.5 text-left text-caption font-medium whitespace-pre focus-visible:-outline-offset-2 pointer-coarse:min-w-11',
                corner.sm,
              )}
              onClick={() => onShow(tab.key)}
              onKeyDown={onKeyDown}
            >
              <span className="truncate">{label.slice(0, cut)}</span>
              {cut < label.length && <span className="shrink-0">{label.slice(cut)}</span>}
              {tab.kind === 'changes' && totals?.known && (
                <span className="ml-1.5 tabular-nums">
                  <LineCounts additions={totals.additions} deletions={totals.deletions} />
                </span>
              )}
            </button>
            {/* A tab list holds tabs alone to a screen reader: there Delete closes one, as each says. */}
            <Button
              size="icon-sm"
              tabIndex={-1}
              aria-hidden
              title={`Close tab ${label}`}
              className="text-muted pointer-coarse:size-11"
              onClick={() => onClose(tab.key)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        );
      })}
      <span id={`${id}-close`} hidden>
        Delete closes this tab.
      </span>
    </div>
  );
}
