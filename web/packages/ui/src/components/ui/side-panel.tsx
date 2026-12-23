import { ChevronsLeftRight, ChevronsRightLeft } from 'lucide-react';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/cn';
import { THREAD_ACTIONS } from '../../lib/overlays';
import { useResizable } from '../../lib/useResizable';
import { useApp } from '../common';
import { EXIT_MS } from './collapse';
import { Sheet } from './dialog';
import { Button } from './button';
import { Tip } from './tooltip';

const Room = createContext(1280);
const PanelWidth = createContext<{ wide: boolean; toggleWide: () => void } | null>(null);
/** The panel's wide state, for a panel that offers it in a menu; null where it has one width. */
export const usePanelWidth = () => useContext(PanelWidth);

/** The conversation keeps at least this much room beside an inline panel. */
export const CONVERSATION_MIN = 380;
/** The narrowest inline panel. */
const PANEL_MIN = 320;

/** Whether the keyboard has no place: nothing is focused, or what is cannot be seen or used. */
const focusLost = (at: Element | null) => !at?.isConnected || at === document.body || !!at.closest('[hidden], [inert]');

/** Gives a closed panel's focus back to what opened it, else to the Thread's actions menu; one that went elsewhere stays. */
function focusBack(opener: Element | null) {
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

export function PanelWidthButton() {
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

/**
 * Inline (at the work column's place, about half of the pane) when the sidebar leaves enough room on desktop. Otherwise a sheet slides
 * over the conversation, filling the screen below 960px. The sheet traps focus.
 * After the exit animation, `onClosed` lets the owner unmount the panel.
 */
export function SidePanel({
  id,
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
  id: string;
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
  const room = useContext(Room);
  const base = panelWidth(room);
  const { panelRef, handleProps, width, max, wide, toggleWide } = useResizable(id, base, PANEL_MIN, 'x', room);
  // The slide starts one frame after mount, so the first paint is off-screen.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!inline) return;
    const frame = requestAnimationFrame(() => setShown(open));
    return () => cancelAnimationFrame(frame);
  }, [inline, open]);
  const sheet = useRef<HTMLDivElement>(null);
  const closed = useEffectEvent(onClosed);
  const opener = useRef<Element | null>(null);
  const inside = useRef<HTMLDivElement>(null);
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
    if (!inline || !open) return;
    const at = document.activeElement;
    opener.current = at;
    if (!focusLost(at)) return;
    const frame = requestAnimationFrame(() => {
      if (focusLost(document.activeElement))
        inside.current?.querySelector<HTMLElement>('button[aria-label^="Close"]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [inline, open]);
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
  const control = !expanded && (wide || width < max) ? { wide, toggleWide } : null;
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
      >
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
        <PanelWidth.Provider value={control}>{children}</PanelWidth.Provider>
      </div>
    </aside>
  );
}

export function PanelHeader({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return (
    <div className={cn('pane-header flex h-header shrink-0 items-center gap-1.5 pr-2 pl-3', className)}>{children}</div>
  );
}
