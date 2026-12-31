// The frame of a thread: the conversation, the work column beside it, and one panel at the right, in Nodaic's
// `Workspace`: beside the conversation, or over the page in a narrow window. In the panel stands what is open (task/
// TaskSidePanels.tsx), with a row of tabs above it. The work column is one of these tabs while a panel has its place, and
// it is alone in the panel of a narrow window.
import { Kbd, Separator, Workspace } from '@nodaic/ui';
import { Maximize2, Minimize2, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/cn';
import { THREAD_ACTIONS } from '../../lib/overlays';
import { WORK, type PanelTab } from '../../lib/panelTabs';
import { Button } from '../ui/button';
import { PanelFrameContext, PanelHeader, PanelWidthButton, focusLost } from '../ui/side-panel';
import type { WorkColumnPlace } from '../workColumn/useWorkColumn';
import { TabStrip, frontTab, tabIds, type WorkTab } from './TabStrip';
import type { TaskPanels } from './TaskSidePanels';

/** What the frame calls a panel, and its Close. */
function names(tab: PanelTab | undefined): { label: string; close: string } {
  switch (tab?.kind) {
    case undefined:
      return { label: 'Work', close: 'Close the open panel' };
    case 'changes':
      return { label: 'Changes', close: 'Close changes' };
    case 'pages':
      return { label: 'Published pages', close: 'Close published pages' };
    case 'output':
      return { label: 'Command output', close: 'Close command output' };
    case 'file':
      return { label: `Preview ${tab.target.name}`, close: 'Close preview' };
  }
}

/** Expand, which only Changes has, and Close. Beside other panels Close says that they go with it. */
function PanelEnd({
  close,
  closeRef,
  onClose,
  expanded,
  onExpand,
}: Readonly<{
  close: string;
  closeRef: Ref<HTMLButtonElement>;
  onClose: () => void;
  expanded: boolean;
  onExpand?: (expanded: boolean) => void;
}>) {
  return (
    <>
      {onExpand && (
        <Button
          size={expanded ? 'md' : 'icon-md'}
          aria-label={expanded ? 'Show beside the thread, Esc' : 'Expand changes'}
          title={expanded ? 'Show beside the thread (Esc)' : 'Expand changes'}
          tone="neutral"
          onClick={() => onExpand(!expanded)}
        >
          {expanded ? (
            <>
              <Minimize2 /> Show beside the thread <Kbd quiet>Esc</Kbd>
            </>
          ) : (
            <Maximize2 />
          )}
        </Button>
      )}
      {/* Esc shows an expanded one beside the thread again, and does not close it. */}
      <Button
        ref={closeRef}
        size="icon-md"
        aria-label={close}
        title={expanded ? close : `${close} (Esc)`}
        tone="neutral"
        onClick={onClose}
      >
        <X />
      </Button>
    </>
  );
}

/** Says that the row around it goes, or its Work tab, while the focus is in the row. */
function RowGone({ onGone }: Readonly<{ onGone: () => void }>) {
  const mark = useRef<HTMLSpanElement>(null);
  const gone = useEffectEvent(onGone);
  useLayoutEffect(() => {
    const row = mark.current?.parentElement;
    return () => {
      if (row?.contains(document.activeElement)) gone();
    };
  }, []);
  return <span ref={mark} hidden />;
}

/** The sections of Work, where they scroll. */
function WorkBody({
  onLeave,
  onFocusGone,
  children,
}: Readonly<{
  /** Over the page: a row that opens something elsewhere (a panel, the subagent's view) closes it. */
  onLeave?: () => void;
  /** Work goes, with the focus in it. */
  onFocusGone: () => void;
  children: ReactNode;
}>) {
  const box = useRef<HTMLDivElement>(null);
  const focusGone = useEffectEvent(onFocusGone);
  useLayoutEffect(() => {
    const node = box.current;
    return () => {
      if (node?.contains(document.activeElement)) focusGone();
    };
  }, []);
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The press is a button's or a link's inside it, which the keyboard presses too.
    <div
      ref={box}
      data-work-column=""
      className={cn(
        'min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pt-2',
        onLeave ? 'px-3.5' : 'px-4.5',
      )}
      // After the row's own action. A fold or a reader keeps the panel, and so does a press in what the column opened
      // elsewhere on the page, which comes here too.
      onClick={(e) => {
        const control = (e.target as Element).closest('button, a');
        if (
          control &&
          e.currentTarget.contains(control) &&
          !control.matches('[aria-expanded], [aria-haspopup]:not([data-work-head])')
        )
          onLeave?.();
      }}
    >
      {children}
    </div>
  );
}

/** A box for parts that move from one place of the page to another, and what puts it there. */
function movable() {
  const host = Object.assign(document.createElement('div'), { className: 'contents' });
  // A browser sets a box that leaves the page to its start, so the place in it is kept as it scrolls.
  const scrolled = new Map<Element, number>();
  const keep = ({ target }: Event) => target instanceof Element && scrolled.set(target, target.scrollTop);
  host.addEventListener('scroll', keep, { capture: true, passive: true });
  const place = (at: HTMLElement | null) => {
    if (!at) return;
    at.append(host);
    for (const [box, top] of scrolled)
      if (host.contains(box)) box.scrollTop = top;
      else scrolled.delete(box);
  };
  return { host, place };
}

export function ThreadFrame({
  inline,
  expanded,
  onExpand,
  panels: p,
  column: { columnMounted, columnShown, tabbed, workSheet, leaveWorkSheet, dropWorkSheet },
  work,
  sections,
  documents,
  children,
}: Readonly<{
  /** The panel is beside the conversation, not over the page. */
  inline: boolean;
  /** Changes covers the page. */
  expanded: boolean;
  onExpand?: (expanded: boolean) => void;
  panels: TaskPanels;
  column: WorkColumnPlace;
  /** The work column's tab, while it has something to show. */
  work?: WorkTab;
  /** What is in the work column. */
  sections: ReactNode;
  /** The open panels, of which one shows. */
  documents: ReactNode;
  /** The conversation. */
  children: ReactNode;
}>) {
  const { id, before, changes, close, closePanel, showPanel, anyOpen } = p;
  const { tabs, active, aside, seen, focus } = p.panels;
  // One that closes shows until it is out of view.
  const front = aside ? undefined : tabs.find((t) => t.key === (active ?? seen.at(-1)));
  const workInFront = inline ? tabbed && columnShown : !!workSheet && !front;
  const open = anyOpen || (inline ? workInFront : !!workSheet?.open);

  // The sections are in one element that goes from the column to the panel and back: what is folded stays, and what
  // opened a panel is there for the focus again.
  const [{ host, place }] = useState(movable);
  const [inPanel, setInPanel] = useState(workInFront);
  const stays = workInFront || (inPanel && (open || !!workSheet));
  if (inPanel !== stays) setInPanel(stays);

  const [wide, setWide] = useState(false);
  // The loading header and the panel's header have the same controls, but different
  // elements. If the reader used the width button while loading, keep the focus on it.
  const widthHadFocus = useRef(false);
  const widthButton = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    if (widthHadFocus.current && focusLost(document.activeElement)) el.focus({ preventScroll: true });
    widthHadFocus.current = false;
    return () => {
      widthHadFocus.current = document.activeElement === el;
    };
  }, []);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Close comes with the code of the first panel, and goes from the panel's head to the row of tabs with the second tab.
  const [closes, setCloses] = useState(0);
  const closeHadFocus = useRef(false);
  const closeRef = useCallback((el: HTMLButtonElement | null) => {
    if (el) setCloses((n) => n + 1);
    else closeHadFocus.current = document.activeElement === closeButton.current;
    closeButton.current = el;
  }, []);
  const row = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    actions.current = document.getElementById(THREAD_ACTIONS);
  });
  const name = names(front);
  const shut = !inline && workInFront ? leaveWorkSheet : close;
  const expand = front?.kind === 'changes' ? onExpand : undefined;
  const hasRow = inline && tabs.length > 0 && (tabs.length > 1 || !!work);
  const rowId = `${id}-row`;
  const shown = front?.key ?? WORK;
  // A narrow window has no tabs, so its Close names the one panel that shows.
  const closeLabel = inline && tabs.length > 1 ? 'Close all tabs' : name.close;

  // The tab of Work, or the whole row, went with the focus on it (`RowGone`).
  const rowGone = useRef(false);
  const onRowGone = useCallback(() => {
    rowGone.current = true;
  }, []);

  // Kept while nothing in it changed: a streamed step of the conversation does not draw the head again.
  const frame = useMemo(
    () => ({
      tabbed: hasRow,
      width: inline && !expanded ? { wide, button: widthButton, toggleWide: () => setWide((w) => !w) } : null,
      end: <PanelEnd close={closeLabel} closeRef={closeRef} onClose={shut} expanded={expanded} onExpand={expand} />,
    }),
    [hasRow, inline, expanded, wide, setWide, widthButton, closeLabel, closeRef, shut, expand],
  );
  const header = useMemo(
    () =>
      hasRow && (
        <PanelFrameContext value={frame}>
          <div className="flex h-header items-center gap-1 pr-2 pl-3">
            <TabStrip
              id={rowId}
              tabs={tabs}
              work={work}
              front={shown}
              rowRef={row}
              changes={changes}
              onShow={showPanel}
              onClose={closePanel}
            />
            <PanelWidthButton />
            {frame.end}
            {work && <RowGone onGone={onRowGone} />}
          </div>
        </PanelFrameContext>
      ),
    [hasRow, frame, rowId, tabs, work, shown, changes, showPanel, closePanel, onRowGone],
  );

  // A file and Changes take the focus as the reader opens them, so that Esc closes them. The tab in front takes it, and
  // so does each other panel, only if what had it is gone. Once it is drawn, and never as it comes back with its thread.
  const focusWaits = useRef(false);
  const takeFocus = useEffectEvent(() => {
    if (!open || before) return;
    const here = document.activeElement;
    // The sheet takes the focus as it opens. What replaces its content takes what had the focus with it.
    if (!inline) {
      if (!focusLost(here)) return;
      focusWaits.current = !closeButton.current;
      closeButton.current?.focus({ preventScroll: true });
      return;
    }
    const gone = rowGone.current && focusLost(here);
    if (!focus && !gone) return;
    rowGone.current = false;
    // Another version of a page, chosen in the menu of its head, leaves the focus there.
    const takes =
      focus === 'panel' &&
      (front?.kind === 'changes' ||
        (front?.kind === 'file' &&
          !(front.target.published && here?.closest('[role="menu"], [aria-haspopup="menu"]'))));
    // The frame may have put it on the panel itself, which is no place to stay.
    const onPanel = !!here && here !== closeButton.current && here.contains(closeButton.current);
    if (!takes && !onPanel && !focusLost(here)) return;
    // Of several, the tab of what was opened, not "Close all tabs": Enter there would close them all.
    const at = ((focus === 'tab' || gone || tabs.length > 1) && frontTab(row.current)) || closeButton.current;
    focusWaits.current = !at;
    at?.focus({ preventScroll: true });
  });
  useEffect(() => takeFocus(), [p.panels, before]);
  useEffect(() => {
    if (closeHadFocus.current && focusLost(document.activeElement)) closeButton.current?.focus({ preventScroll: true });
    else if (focusWaits.current) takeFocus();
    closeHadFocus.current = false;
  }, [closes]);
  const workTab = !!work;
  useEffect(() => {
    if (rowGone.current) takeFocus();
  }, [hasRow, workTab]);

  return (
    <Workspace
      storageKey="uam.thread"
      className="min-h-0 flex-1"
      panel={{
        id: `${rowId}-panel`,
        label: name.label,
        open,
        onOpenChange: (next, { reason }) => {
          if (next) return;
          if (expanded && expand && reason === 'escape') expand(false);
          else shut();
        },
        onClosed: () => {
          p.dropClosed();
          dropWorkSheet();
        },
        header,
        tab: hasRow ? tabIds(rowId, shown).tab : undefined,
        expanded: expanded && front?.kind === 'changes',
        focusFallback: actions,
        wide,
        onWideChange: setWide,
        content: (
          <PanelFrameContext value={frame}>
            {inPanel && (
              <>
                {!inline && workInFront && (
                  <PanelHeader
                    className="gap-1.5 pl-3.5"
                    title={<h2 className="min-w-0 flex-1 truncate text-title text-ink">Work</h2>}
                  />
                )}
                <div ref={place} hidden={!workInFront} className="flex min-h-0 flex-1 flex-col" />
              </>
            )}
            {documents}
          </PanelFrameContext>
        ),
      }}
    >
      {/* What stands above the rest in here, such as the header, stays below the panel. */}
      <div className="isolate flex min-h-0 flex-1">
        {children}
        {columnMounted && (
          <aside aria-label="Work" hidden={open} className={cn('w-78 shrink-0 bg-rail', !open && 'flex')}>
            <Separator orientation="vertical" />
            <h2 className="sr-only">Work</h2>
            <div ref={inPanel ? null : place} className="flex min-h-0 min-w-0 flex-1 flex-col" />
          </aside>
        )}
      </div>
      {(columnMounted || workSheet) &&
        createPortal(
          <WorkBody onLeave={inline ? undefined : leaveWorkSheet} onFocusGone={p.focusTab}>
            {sections}
          </WorkBody>,
          host,
        )}
    </Workspace>
  );
}
