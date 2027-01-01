// The frame of a thread: the conversation, the work column beside it, and one panel at the right, in Nodaic's
// `Workspace`: beside the conversation, or over the page in a narrow window. The panel has four tabs above it (task/
// ThreadTabs.tsx); the work column is the first of them while the panel has its place, and what the others show is in
// task/ThreadPanel.tsx. Over the page there are no tabs: it shows one of them alone.
import { Pane, PaneFoot, Workspace } from '@nodaic/ui';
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
import { movable } from '../../lib/movable';
import { THREAD_ACTIONS } from '../../lib/overlays';
import { PlaceContext, type PanelPlace } from '../../lib/threadPanel';
import { useWorkPage, type WorkPages } from '../../lib/workPages';
import { Button } from '../ui/button';
import { Contained } from '../VisualBoundary';
import { PanelBar, PanelFrameContext, focusLost, useKeptScroll } from '../ui/side-panel';
import type { WorkColumnPlace } from '../workColumn/useWorkColumn';
import { NoWork, Tab } from './ThreadPanel';
import { TAB_NAME, ThreadTabs, frontTab, tabIds, type WorkFacts } from './ThreadTabs';
import type { ThreadPanelControl } from './useThreadPanel';

/** Full width, where the window has room for it, and Close. */
function PanelEnd({
  close,
  closeRef,
  onClose,
  expanded,
  onExpand,
}: Readonly<{
  /** What Close closes. */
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
          size="icon-md"
          aria-label={expanded ? 'Show beside the thread, Esc' : 'Full width'}
          title={expanded ? 'Show beside the thread (Esc)' : 'Full width'}
          tone="neutral"
          onClick={() => onExpand(!expanded)}
        >
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
      )}
      {/* Esc shows a wide one beside the thread again, and does not close it. */}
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

/** The sections of Work, where they scroll. */
function Sections({ onPress, children }: Readonly<{ onPress?: () => void; children: ReactNode }>) {
  const kept = useKeptScroll();
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The press is a button's or a link's inside it, which the keyboard presses too.
    <div
      ref={kept}
      data-work-column=""
      className={cn(
        'min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pt-2',
        onPress ? 'px-3.5' : 'px-4.5',
      )}
      // After the row's own action. A press in what the column opened elsewhere on the page comes here too.
      onClick={(e) => {
        const control = (e.target as Element).closest('button, a');
        if (
          control &&
          e.currentTarget.contains(control) &&
          !control.matches('[aria-expanded], [aria-haspopup], [data-row-content] *')
        )
          onPress?.();
      }}
    >
      {children}
    </div>
  );
}

/** What is in Work: its sections, or one page in their place. Behind it they stay as they were, and at their place. */
function WorkBody({
  pages,
  page,
  onLeave,
  children,
}: Readonly<{
  pages: WorkPages;
  page: ReactNode;
  /** Over the page: a row that opens something elsewhere (another thread, a file) closes it. */
  onLeave?: () => void;
  children: ReactNode;
}>) {
  const open = useWorkPage(pages) !== null;
  const [place] = useState<PanelPlace>(() => ({ top: 0 }));
  return (
    <>
      <PlaceContext value={place}>
        <Tab shown={!open}>
          <Sections
            // A head that opens a page stays here.
            onPress={onLeave && (() => pages.now() || onLeave())}
          >
            {children}
          </Sections>
        </Tab>
      </PlaceContext>
      {open && page}
    </>
  );
}

/** The line over Work in a narrow window. A page has its own. */
function WorkHead({ pages }: Readonly<{ pages: WorkPages }>) {
  if (useWorkPage(pages)) return null;
  return (
    <PanelBar className="pl-3.5">
      <h2 className="min-w-0 flex-1 truncate text-title text-ink">Work</h2>
    </PanelBar>
  );
}

export function ThreadFrame({
  inline,
  control: c,
  column: { columnMounted, leaveWork, pages },
  work,
  sections,
  page,
  tabs,
  field,
  children,
}: Readonly<{
  /** The panel is beside the conversation, not over the page. */
  inline: boolean;
  control: ThreadPanelControl;
  column: WorkColumnPlace;
  /** What the tab Work says; none while there is nothing in it. */
  work?: WorkFacts;
  /** What is in the work column. */
  sections: ReactNode;
  /** The page of the column that is open. */
  page: ReactNode;
  /** The other tabs, of which one shows. */
  tabs: ReactNode;
  /** The place of the message field at the foot of the panel, while that covers the conversation. */
  field?: ReactNode;
  /** The conversation. */
  children: ReactNode;
}>) {
  const { id, changes, commandRuns, press, close, expanded, setExpanded } = c;
  const { front, drawn, focus } = c.panel;
  const open = front !== null;
  // A closed panel shows until it is out of view.
  const shown = front ?? drawn.at(-1) ?? 'work';
  const inWork = drawn.length > 0 && shown === 'work';

  // The sections are in one element that goes from the column to the panel and back: what is folded stays, and what
  // opened the panel is there for the focus again.
  const [{ host, place }] = useState(movable);

  const closeButton = useRef<HTMLButtonElement>(null);
  // Close comes with the code of the tab in a narrow window, where it is in the tab's own line.
  const [closes, setCloses] = useState(0);
  const closeHadFocus = useRef(false);
  /** The one before: a thread that comes back has the same. */
  const lastClose = useRef<HTMLButtonElement>(null);
  const closeRef = useCallback((el: HTMLButtonElement | null) => {
    if (el && el !== lastClose.current) setCloses((n) => n + 1);
    if (!el) closeHadFocus.current = document.activeElement === closeButton.current;
    else lastClose.current = el;
    closeButton.current = el;
  }, []);
  const row = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    actions.current = document.getElementById(THREAD_ACTIONS);
  });
  const rowId = `${id}-row`;
  const name = TAB_NAME[shown];
  // Over the page Close names the one that shows.
  const closeLabel = inline ? 'Close the panel' : `Close ${name.toLowerCase()}`;

  // Kept while nothing in it changed: a streamed step of the conversation does not draw the head again.
  const leave = useCallback(() => (expanded ? setExpanded?.(false) : close()), [expanded, setExpanded, close]);
  const frame = useMemo(
    () => ({
      tabbed: inline,
      field,
      leave,
      end: (
        <PanelEnd close={closeLabel} closeRef={closeRef} onClose={close} expanded={expanded} onExpand={setExpanded} />
      ),
    }),
    [inline, field, leave, closeLabel, closeRef, close, expanded, setExpanded],
  );
  const header = useMemo(
    () =>
      inline && (
        <div className="flex h-header items-center gap-1 pr-2 pl-0.5">
          <ThreadTabs
            id={rowId}
            front={shown}
            work={work}
            changes={changes}
            commandRuns={commandRuns}
            rowRef={row}
            onShow={press}
          />
          {frame.end}
        </div>
      ),
    [inline, frame, rowId, shown, work, changes, commandRuns, press],
  );

  // What the reader opens takes the focus, so that Esc closes it and the arrow keys go through the tabs: the terminal's
  // field, or the tab in front. Once it is drawn, and never as the panel comes back with its thread.
  const focusWaits = useRef(false);
  const takeFocus = useEffectEvent(() => {
    if (!open) return;
    const here = document.activeElement;
    const field =
      shown === 'terminal' && focus === 'panel'
        ? document.querySelector<HTMLElement>('[data-panels] [data-terminal-prompt]')
        : null;
    if (field) return field.focus({ preventScroll: true });
    // Over the page the panel takes the focus as it opens. What replaces its content takes what had the focus with it.
    if (!inline) {
      if (!focusLost(here)) return;
      focusWaits.current = !closeButton.current;
      closeButton.current?.focus({ preventScroll: true });
      return;
    }
    if (!focus && !focusLost(here)) return;
    if (!focus && here === document.body) return;
    // Another version of a page, chosen in the menu of its line, leaves the focus there.
    if (focus && here?.closest('[data-panels]') && !focusLost(here)) return;
    // The frame may have put it on the panel itself, which is no place to stay.
    const at = frontTab(row.current);
    focusWaits.current = !at;
    at?.focus({ preventScroll: true });
  });
  const tookFor = useRef<object>(null);
  useEffect(() => {
    if (tookFor.current === c.panel) return;
    tookFor.current = c.panel;
    takeFocus();
  }, [c.panel]);
  useEffect(() => {
    if (closeHadFocus.current && focusLost(document.activeElement)) closeButton.current?.focus({ preventScroll: true });
    else if (focusWaits.current) takeFocus();
    closeHadFocus.current = false;
  }, [closes]);

  return (
    <Workspace
      storageKey="uam.thread"
      className="min-h-0 flex-1"
      data-work={inWork || undefined}
      panel={{
        id: `${rowId}-panel`,
        label: name,
        open,
        onOpenChange: (next, { reason }) => {
          if (next) return;
          if (reason === 'escape') leave();
          else close();
        },
        onClosed: c.dropClosed,
        header,
        tab: inline ? tabIds(rowId, shown).tab : undefined,
        // The list of threads stays beside it.
        expanded: expanded && 'content',
        focusFallback: actions,
        content: (
          <PanelFrameContext value={frame}>
            {inWork && !inline && <WorkHead pages={pages} />}
            {inWork && <div ref={place} className="flex min-h-0 flex-1 flex-col" />}
            {tabs}
            {/* Changes has it beside its own buttons. */}
            {field && shown !== 'changes' && <PaneFoot fills start={field} />}
          </PanelFrameContext>
        ),
      }}
    >
      {/* What stands above the rest in here, such as the header, stays below the panel. */}
      <div className="isolate flex min-h-0 flex-1">
        {children}
        {columnMounted && (
          <Pane label="Work" hidden={open} className={cn('w-78 shrink-0', !open && 'flex')}>
            <h2 className="sr-only">Work</h2>
            <div ref={inWork ? null : place} className="flex min-h-0 min-w-0 flex-1 flex-col" />
          </Pane>
        )}
      </div>
      {(columnMounted || inWork) &&
        createPortal(
          <WorkBody pages={pages} page={page} onLeave={inline ? undefined : leaveWork}>
            <Contained what="This list" of={id}>
              {work ? sections : <NoWork />}
            </Contained>
          </WorkBody>,
          host,
        )}
    </Workspace>
  );
}
