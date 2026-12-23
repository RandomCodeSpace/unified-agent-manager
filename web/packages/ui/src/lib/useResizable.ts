import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { readJSON, writeJSON } from './storage';

/** The chat column keeps at least this much room beside an inline panel. */
const COLUMN_MIN = 380;
/** The Task view keeps at least this much height above a bottom panel (its header, a few rows and the composer). */
const PANE_MIN = 280;
const STEP = 16;

export interface Resizable {
  /** Put on the panel; its size is the `--panel-w` (or, for a bottom panel, `--panel-h`) custom property set here through CSSOM (no inline markup). */
  panelRef: (panel: HTMLElement | null) => (() => void) | undefined;
  width: number;
  wide: boolean;
  toggleWide: () => void;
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
 * (64 with Shift); Home/End go to the limits. Widen is temporary. Only the divider
 * changes the saved size, and a reset follows the responsive default again.
 */
export function useResizable(
  key: string,
  fallback: number,
  minWidth = 320,
  axis: 'x' | 'y' = 'x',
  room = 0,
): Resizable {
  const y = axis === 'y';
  const storageKey = `uam.panel.${key}`;
  const panel = useRef<HTMLElement | null>(null);
  const [height, setHeight] = useState(() => maxHeight(minWidth));
  const [stored, setStored] = useState(() => read(storageKey));
  const [wide, setWide] = useState(false);
  const max = y ? height : Math.max(minWidth, room - COLUMN_MIN);
  const normal = clamp(stored ?? fallback, minWidth, max);
  // Leave a readable conversation alongside the wider view. The divider can go farther.
  const width = wide ? Math.min(max, Math.max(normal + 160, Math.round(room * 0.45))) : normal;
  // `from` is what had focus before the press moved it to the handle; the drag hands it back.
  const drag = useRef<{ at: number; w: number; from: Element | null } | null>(null);
  const cursor = y ? 'cursor-row-resize' : 'cursor-col-resize';

  useLayoutEffect(() => {
    if (!y) return;
    const onResize = () => setHeight(maxHeight(minWidth));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [minWidth, y]);

  const apply = useCallback(
    (w: number) => {
      panel.current?.style.setProperty(y ? '--panel-h' : '--panel-w', `${w}px`);
    },
    [y],
  );

  // Returning from a sheet creates a new element even when the width is unchanged.
  const panelRef = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      panel.current = node;
      apply(width);
      return () => {
        // The panel behind another leaves after that one came.
        if (panel.current === node) panel.current = null;
      };
    },
    [width, apply],
  );

  const commit = useCallback(
    (w: number | null) => {
      const next = w === null ? null : clamp(w, minWidth, max);
      setWide(false);
      setStored(next);
      apply(next ?? clamp(fallback, minWidth, max));
      writeJSON(storageKey, next);
    },
    [minWidth, max, apply, storageKey, fallback],
  );

  const handleRef = useCallback(
    (handle: HTMLElement | null) => {
      if (handle || !drag.current) return;
      drag.current = null;
      document.body.classList.remove(cursor, 'select-none');
    },
    [cursor],
  );
  // One value until the size changes: every panel reads it, also those behind the one in front.
  return useMemo<Resizable>(() => {
    const at = (e: PointerEvent<HTMLElement>) => (y ? e.clientY : e.clientX);
    return {
      panelRef,
      width,
      min: minWidth,
      max,
      wide,
      toggleWide: () => setWide((v) => !v),
      handleProps: {
        ref: handleRef,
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
          if (w === width) apply(width);
          else commit(w);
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
          else if (e.key === 'Enter') {
            e.preventDefault();
            commit(null);
            return;
          }
          if (next === null) return;
          e.preventDefault();
          commit(next);
        },
        onDoubleClick: () => commit(null),
      },
    };
  }, [panelRef, handleRef, apply, commit, cursor, y, width, minWidth, max, wide]);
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
