import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { readJSON, writeJSON } from './storage';

/** The chat column keeps at least this much room beside an inline panel. */
const COLUMN_MIN = 480;
/** The Task view keeps at least this much height above a bottom panel (its header, a few rows and the composer). */
const PANE_MIN = 280;
const STEP = 16;

export interface Resizable {
  /** Put on the panel; its size is the `--panel-w` (or, for a bottom panel, `--panel-h`) custom property set here through CSSOM (no inline markup). */
  panelRef: RefObject<HTMLElement | null>;
  width: number;
  min: number;
  max: number;
  /** Spread on the drag handle: pointer, keyboard and double-click resizing. */
  handleProps: {
    ref: (handle: HTMLElement | null) => void;
    role: 'separator';
    tabIndex: number;
    'aria-orientation': 'vertical' | 'horizontal';
    'aria-valuenow': number;
    'aria-valuemin': number;
    'aria-valuemax': number;
    'aria-label': string;
    onPointerDown: (e: PointerEvent<HTMLElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    onDoubleClick: () => void;
  };
}

/**
 * A right-hand panel whose width the user drags on its inner edge, or (`axis` `y`) a bottom
 * panel whose height the user drags on its top edge. The size is written straight to a CSS
 * custom property during the drag (no React re-render per move, no layout thrash) and saved
 * to localStorage per panel when the drag ends. Double-click resets; arrow keys step 16px
 * (64 with Shift); Home/End go to the limits. `prefer` widens the panel to at least that much
 * while it is set, as far as the row allows, without changing the stored size.
 */
export function useResizable(
  key: string,
  fallback: number,
  minWidth = 320,
  axis: 'x' | 'y' = 'x',
  prefer = 0,
): Resizable {
  const y = axis === 'y';
  const storageKey = `uam.panel.${key}`;
  const panelRef = useRef<HTMLElement | null>(null);
  // Before the panel mounts its row is unknown: the viewport less the sidebar stands in.
  const [max, setMax] = useState(() => (y ? maxHeight(minWidth) : maxWidth(minWidth, null)));
  const [stored, setStored] = useState(() => read(storageKey) ?? fallback);
  // The effective width is derived, so a viewport change re-clamps without touching state.
  const width = clamp(Math.max(stored, prefer), minWidth, max);
  // `from` is what had focus before the press moved it to the handle; the drag hands it back.
  const drag = useRef<{ at: number; w: number; from: Element | null } | null>(null);
  const at = (e: PointerEvent<HTMLElement>) => (y ? e.clientY : e.clientX);
  const cursor = y ? 'cursor-row-resize' : 'cursor-col-resize';

  // A side panel's room is its row's width, which also changes when the sidebar collapses or expands.
  useLayoutEffect(() => {
    const row = y ? null : panelRef.current?.parentElement;
    const onResize = () => setMax(y ? maxHeight(minWidth) : maxWidth(minWidth, row));
    onResize();
    window.addEventListener('resize', onResize);
    const observer = row && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    if (row) observer?.observe(row);
    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [minWidth, y]);

  const apply = useCallback(
    (w: number) => {
      panelRef.current?.style.setProperty(y ? '--panel-h' : '--panel-w', `${w}px`);
    },
    [y],
  );

  // Keep the element in step with the effective width (mount, reset, keyboard, viewport change).
  useEffect(() => {
    apply(width);
  }, [width, apply]);

  const commit = useCallback(
    (w: number) => {
      const next = clamp(w, minWidth, max);
      setStored(next);
      apply(next);
      writeJSON(storageKey, next);
    },
    [minWidth, max, apply, storageKey],
  );

  const handleProps: Resizable['handleProps'] = {
    ref: useCallback(
      (handle: HTMLElement | null) => {
        if (handle || !drag.current) return;
        drag.current = null;
        document.body.classList.remove(cursor, 'select-none');
      },
      [cursor],
    ),
    role: 'separator',
    tabIndex: 0,
    'aria-orientation': y ? 'horizontal' : 'vertical',
    'aria-valuenow': width,
    'aria-valuemin': minWidth,
    'aria-valuemax': max,
    'aria-label': 'Resize panel',
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { at: at(e), w: width, from: document.activeElement };
      document.body.classList.add(cursor, 'select-none');
    },
    onPointerMove: (e) => {
      if (!drag.current) return;
      apply(clamp(drag.current.w + (drag.current.at - at(e)), minWidth, max));
    },
    onPointerUp: (e) => {
      if (!drag.current) return;
      const w = clamp(drag.current.w + (drag.current.at - at(e)), minWidth, max);
      restoreFocus(drag.current.from, e.currentTarget);
      drag.current = null;
      document.body.classList.remove(cursor, 'select-none');
      commit(w);
    },
    onPointerCancel: (e) => {
      if (!drag.current) return;
      restoreFocus(drag.current.from, e.currentTarget);
      drag.current = null;
      document.body.classList.remove(cursor, 'select-none');
      apply(width);
    },
    onKeyDown: (e) => {
      const step = e.shiftKey ? STEP * 4 : STEP;
      let next: number | null = null;
      if (e.key === (y ? 'ArrowUp' : 'ArrowLeft')) next = width + step;
      else if (e.key === (y ? 'ArrowDown' : 'ArrowRight')) next = width - step;
      else if (e.key === 'Home') next = max;
      else if (e.key === 'End') next = minWidth;
      else if (e.key === 'Enter') next = fallback;
      if (next === null) return;
      e.preventDefault();
      commit(next);
    },
    onDoubleClick: () => commit(fallback),
  };

  return { panelRef, width, min: minWidth, max, handleProps };
}

/** The widest a side panel may be: its row (the main pane beside the sidebar, open or collapsed) less the chat column's minimum. */
function maxWidth(min: number, row: HTMLElement | null | undefined): number {
  const room =
    row?.clientWidth ||
    window.innerWidth -
      (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--spacing-rail')) || 0);
  return Math.max(min, Math.min(880, room - COLUMN_MIN));
}

function maxHeight(min: number): number {
  return Math.max(min, window.innerHeight - PANE_MIN);
}

/** Hands focus back from the handle to what had it before a drag (a terminal keeps its keys), if that is still on screen. */
function restoreFocus(from: Element | null, handle: HTMLElement) {
  if (
    from instanceof HTMLElement &&
    from !== handle &&
    from !== document.body &&
    from.isConnected &&
    document.activeElement === handle
  )
    from.focus({ preventScroll: true });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function read(key: string): number | null {
  const v = readJSON<number>(key, 0);
  return Number.isFinite(v) && v > 0 ? v : null;
}
