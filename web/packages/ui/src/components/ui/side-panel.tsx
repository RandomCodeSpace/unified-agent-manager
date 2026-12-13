import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { useResizable } from '../../lib/useResizable';
import { useApp } from '../common';
import { EXIT_MS } from './collapse';
import { Sheet } from './dialog';

/**
 * A side panel: inline beside the column at ≥1280px with a draggable inner edge (width
 * remembered per panel), an overlay sheet from the right at 960–1279, a full-screen sheet
 * below. The overlay is a Base UI dialog (focus trap, Esc, backdrop) that slides in and
 * out. Inline, the column commits its width at once and the panel slides over the space it
 * left; closing slides it out, then `onClosed` lets the owner unmount it.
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
  defaultWidth = 440,
  preferWidth = 0,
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
  defaultWidth?: number;
  /** Widens the inline panel to at least this much while set, as far as the row allows (a wide view inside it). */ preferWidth?: number;
  /** As a sheet, it takes focus itself as it opens, not its first button, whose tip would cover the content. */
  focusSheet?: boolean;
}>) {
  const { narrow } = useApp();
  const { panelRef, handleProps } = useResizable(id, defaultWidth, undefined, undefined, preferWidth);
  // The slide starts one frame after mount, so the first paint is off-screen.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!inline) return;
    const frame = requestAnimationFrame(() => setShown(open));
    return () => cancelAnimationFrame(frame);
  }, [inline, open]);
  const sheet = useRef<HTMLDivElement>(null);
  const closed = useEffectEvent(onClosed);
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
      className={cn('relative flex w-(--panel-w) shrink-0 flex-col bg-canvas', className)}
    >
      <div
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
          className="group/handle absolute inset-y-0 -left-1 z-10 flex w-2 cursor-col-resize items-center justify-center outline-hidden focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus"
          title="Drag to resize · double-click to reset"
        >
          <span
            aria-hidden="true"
            className="fade-rule-y h-full w-px flex-none transition-[background-color,scale] duration-100 group-hover/handle:scale-x-200 group-hover/handle:bg-accent group-hover/handle:bg-none group-focus-visible/handle:scale-x-200 group-focus-visible/handle:bg-accent group-focus-visible/handle:bg-none group-active/handle:bg-accent group-active/handle:bg-none"
          />
        </div>
        {children}
      </div>
    </aside>
  );
}

export function PanelHeader({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return (
    <div className={cn('pane-header flex h-header shrink-0 items-center gap-1.5 pr-2 pl-3', className)}>{children}</div>
  );
}
