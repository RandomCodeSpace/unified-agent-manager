import { ChevronsLeftRight, ChevronsRightLeft, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from '../../lib/cn';
import { THREAD_ACTIONS, popupOpen, threadCovered } from '../../lib/overlays';
import { PlaceContext, markPlace } from '../../lib/panelTabs';
import { restoreScroll } from '../../lib/restoreScroll';
import { useResizable, type Resizable } from '../../lib/useResizable';
import { useApp } from '../common';
import { EXIT_MS } from './collapse';
import { Sheet } from './dialog';
import { Button, type ButtonProps } from './button';
import { Tip } from './tooltip';

const Room = createContext(1280);
const Width = createContext<Resizable | null>(null);
const Wide = createContext<Pick<Resizable, 'wide' | 'toggleWide'> | null>(null);
/** The panel's wide state, for a panel that offers it in a menu; null where it has one width. */
export const usePanelWidth = () => useContext(Wide);
/** A panel as one of several tabs: their row while it shows, whether other panels are open (Work is none), its own id, and that of its tab in the row. */
export interface Tabbed {
  row: ReactNode;
  many: boolean;
  panel: string;
  tab: string;
}
export const TabRow = createContext<Tabbed | null>(null);
/** Whether a panel takes the focus as it shows: not one that comes back by its tab or with its Thread. */
export const TakesFocus = createContext(true);

/** A panel's own Close, which takes the focus. */
export const PANEL_CLOSE = 'button[aria-label^="Close"]';

/** For a panel's scroller, or (`diff`) that of the file open in Changes: it starts where the reader left it, and says where that is. */
export function useKeptScroll(of: 'top' | 'diff' = 'top') {
  const place = useContext(PlaceContext);
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || !place) return;
      const stop = restoreScroll(el, place[of] ?? 0);
      const keep = () => markPlace(place, { [of]: el.scrollTop });
      el.addEventListener('scroll', keep, { passive: true });
      return () => {
        stop();
        el.removeEventListener('scroll', keep);
      };
    },
    [place, of],
  );
}

/** The conversation keeps at least this much room beside an inline panel. */
export const CONVERSATION_MIN = 380;
/** The narrowest inline panel. */
const PANEL_MIN = 320;

/** Whether the keyboard has no place: nothing is focused, or what is cannot be seen or used. */
export const focusLost = (at: Element | null) =>
  !at?.isConnected || at === document.body || !!at.closest('[hidden], [inert]');

/** Gives a closed panel's focus back to what opened it, else to the Thread's actions menu; one that went elsewhere stays. */
export function focusBack(opener: Element | null) {
  if (!focusLost(document.activeElement)) return;
  const back = focusLost(opener) ? document.getElementById(THREAD_ACTIONS) : opener;
  if (back instanceof HTMLElement) back.focus({ preventScroll: true });
}

// A panel's default width: about half of the pane, the conversation keeping its least room.
function panelWidth(room: number) {
  return Math.max(PANEL_MIN, Math.min(Math.round(room * 0.52), room - CONVERSATION_MIN));
}

/** The pane's row: the conversation, then at its right the work column or one panel in its place. */
export function TaskColumns({ inline, children }: Readonly<{ inline: boolean; children: ReactNode }>) {
  const row = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(1280);
  useLayoutEffect(() => {
    const node = row.current;
    if (!inline || !node) return;
    const measure = () => {
      const w = node.clientWidth;
      if (!w) return;
      node.style.setProperty('--details-slot', `${panelWidth(w)}px`);
      setRoom(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [inline]);
  return (
    <Room.Provider value={room}>
      <div ref={row} className="flex min-h-0 flex-1">
        {children}
      </div>
    </Room.Provider>
  );
}

function PanelWidthButton() {
  const width = usePanelWidth();
  if (!width) return null;
  const label = width.wide ? 'Restore details width' : 'Widen details';
  return (
    <Tip label={label}>
      <Button size="icon-md" aria-label={label} className="text-muted" onClick={width.toggleWide}>
        {width.wide ? <ChevronsRightLeft /> : <ChevronsLeftRight />}
      </Button>
    </Tip>
  );
}

/** The width of the inline panels: one for all, so that the conversation stays where it is when another one shows. */
export function PanelWidth({ open = true, children }: Readonly<{ open?: boolean; children: ReactNode }>) {
  const room = useContext(Room);
  const width = useResizable('changes', panelWidth(room), PANEL_MIN, 'x', room);
  // Widen lasts as long as something is open.
  if (!open && width.wide) width.toggleWide();
  return <Width value={width}>{children}</Width>;
}

/** Goes on the box that has the width of the panels, while it shows. */
export const usePanelRef = () => useContext(Width)!.panelRef;

/** The edge that sets the width of an inline panel; `children` can offer the wider one. */
export function PanelEdge({ expanded = false, children }: Readonly<{ expanded?: boolean; children: ReactNode }>) {
  const { handleProps, width, max, wide, toggleWide } = useContext(Width)!;
  return (
    <>
      <div
        {...handleProps}
        hidden={expanded}
        className="group/handle absolute inset-y-0 -left-1 z-10 flex w-2 cursor-col-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus"
        title="Drag to resize · double-click to reset"
      >
        <span
          aria-hidden="true"
          className="fade-rule-y h-full w-px flex-none transition-[background-color,scale] duration-100 group-hover/handle:scale-x-200 group-hover/handle:bg-accent group-hover/handle:bg-none group-active/handle:bg-accent group-active/handle:bg-none"
        />
      </div>
      <Wide value={!expanded && (wide || width < max) ? { wide, toggleWide } : null}>{children}</Wide>
    </>
  );
}

/**
 * Beside the conversation a panel is no dialog. Esc closes it from inside it or with nothing focused, unless a popup owns
 * the key or a view covers the Thread; in the conversation and the composer the key is theirs.
 */
export function usePanelEscape(inside: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  const escape = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || popupOpen() || threadCovered()) return;
    const at = document.activeElement;
    if (!focusLost(at) && !inside.current?.contains(at)) return;
    e.preventDefault();
    onClose();
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => escape(e);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
}

/**
 * Inline (at the work column's place, about half of the pane) when the sidebar leaves enough room on desktop. Otherwise a sheet slides
 * over the conversation, filling the screen below 960px. The sheet traps focus.
 * After the exit animation, `onClosed` lets the owner unmount the panel.
 */
export function SidePanel({
  inline,
  expanded = false,
  open,
  onClose,
  onClosed,
  label,
  children,
  className,
  focusSheet = false,
}: Readonly<{
  inline: boolean;
  expanded?: boolean;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  label: string;
  children: ReactNode;
  className?: string;
  /** As a sheet, it takes focus itself as it opens, not its first button, whose tip would cover the content. */
  focusSheet?: boolean;
}>) {
  const { narrow } = useApp();
  const panelRef = usePanelRef();
  // The slide starts one frame after mount, so the first paint is off-screen. One that opens as a tab takes the place of
  // the panel before it, with no slide.
  const tabs = useContext(TabRow);
  const takesFocus = useContext(TakesFocus);
  const [shown, setShown] = useState(!!tabs?.many || !takesFocus);
  const inside = useRef<HTMLDivElement>(null);
  usePanelEscape(inside, inline && open, onClose);
  useEffect(() => {
    if (!inline) return;
    const frame = requestAnimationFrame(() => setShown(open));
    return () => cancelAnimationFrame(frame);
  }, [inline, open]);
  const sheet = useRef<HTMLDivElement>(null);
  const closed = useEffectEvent(onClosed);
  const opener = useRef<Element | null>(null);
  const wasInline = useRef(inline);
  useEffect(() => {
    const leftInline = wasInline.current && !inline;
    wasInline.current = inline;
    if (open) return;
    // A sheet mounted closed has no exit animation to report.
    if (leftInline) closed();
    if (!inline) return;
    const timer = window.setTimeout(closed, EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [inline, open]);
  // What opened an inline panel is often in the work column, which leaves with it, or in a menu: the focus would fall to
  // the page, so the panel takes it.
  useLayoutEffect(() => {
    if (!inline || !open || !takesFocus) return;
    const at = document.activeElement;
    opener.current = at;
    if (!focusLost(at)) return;
    const frame = requestAnimationFrame(() => {
      if (focusLost(document.activeElement))
        inside.current?.querySelector<HTMLElement>(PANEL_CLOSE)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [inline, open, takesFocus]);
  // Once it is gone the work column is back, with what opened the panel.
  const leave = useEffectEvent(() => {
    const from = opener.current;
    if (inline) requestAnimationFrame(() => focusBack(from));
  });
  useEffect(() => () => leave(), []);
  if (!inline) {
    return (
      <Sheet
        open={open}
        onOpenChange={(o) => !o && onClose()}
        onClosed={onClosed}
        side="right"
        label={label}
        ref={sheet}
        initialFocus={focusSheet ? sheet : undefined}
        className={cn(
          'w-full max-w-none bg-canvas',
          !narrow && !expanded && 'w-[min(var(--spacing-panel),100vw)]',
          className,
        )}
      >
        {children}
      </Sheet>
    );
  }
  return (
    <aside
      ref={panelRef}
      aria-label={label}
      className={cn('relative flex w-[var(--panel-w,var(--details-slot))] shrink-0 flex-col bg-canvas', className)}
    >
      <div
        ref={inside}
        className={cn(
          'flex min-h-0 flex-1 flex-col transition-transform',
          // Keep the panel's slot and the underlying panes at their old widths, including their scroll positions.
          expanded &&
            'absolute inset-y-0 right-0 z-10 w-[calc(100vw-env(safe-area-inset-left)-env(safe-area-inset-right))] bg-canvas',
          shown && open ? 'translate-x-0 duration-160 ease-app' : 'translate-x-full duration-120 ease-exit',
        )}
        inert={!open}
        {...(tabs && { role: 'tabpanel', id: tabs.panel, 'aria-labelledby': tabs.row ? tabs.tab : undefined })}
      >
        <PanelEdge expanded={expanded}>{children}</PanelEdge>
      </div>
    </aside>
  );
}

/** Closes the panel. Beside other panels it says that they go with it; `esc` is false where Esc does something else first. */
export function PanelClose({ label, esc = true, ...props }: Readonly<ButtonProps & { label: string; esc?: boolean }>) {
  const name = useContext(TabRow)?.many ? 'Close all tabs' : label;
  return (
    <Button size="icon-md" aria-label={name} title={esc ? `${name} (Esc)` : name} className="text-muted" {...props}>
      <X />
    </Button>
  );
}

/** A panel's head. Beside other tabs its own name goes: the tabs hold it, and its controls get a row under them. */
export function PanelHeader({
  before,
  title,
  children,
  end,
  ownWidth = false,
  className,
}: Readonly<{
  /** The way back, ahead of the name. */
  before?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  /** Expand and Close, which stay at the right end. */
  end: ReactNode;
  /** The panel offers its width in a menu of its own. */
  ownWidth?: boolean;
  className?: string;
}>) {
  const tabs = useContext(TabRow)?.row;
  if (!tabs)
    return (
      <div className={cn('pane-header flex h-header shrink-0 items-center gap-1.5 pr-2 pl-3', className)}>
        {before}
        {title}
        {children}
        {!ownWidth && <PanelWidthButton />}
        {end}
      </div>
    );
  return (
    <>
      <div className="pane-header flex h-header shrink-0 items-center gap-1 pr-2 pl-3">
        {tabs}
        <PanelWidthButton />
        {end}
      </div>
      <div className={cn('flex min-h-9 shrink-0 items-center gap-1.5 pr-2 pl-3 empty:hidden', className)}>
        {before}
        {children}
      </div>
    </>
  );
}
