import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { Auth } from '../state';
import { keysTaken } from './overlays';
import { readJSON, writeJSON } from './storage';

const SIDEBAR_KEY = 'uam.sidebar';
const SIDEBAR_WIDTH_KEY = 'uam.sidebar.width';
export const SIDEBAR_DEFAULT_WIDTH = 320;
export const SIDEBAR_MIN_WIDTH = 240;
export const SIDEBAR_MAX_WIDTH = 560;
/** The main pane keeps at least this much room beside the expanded desktop sidebar. */
const MAIN_MIN_WIDTH = 480;
const STEP = 16;

/** The phone's drawer: whether it is open, and its Thread list kept mounted once it has opened. */
export function useDrawer(phone: boolean, loaded: boolean) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Once opened, the drawer keeps its Thread list while closed (Sheet keepMounted): opening it again renders nothing new.
  const [drawerKept, setDrawerKept] = useState(false);
  if (drawerOpen && !drawerKept) setDrawerKept(true);
  // On a phone the list mounts in the closed drawer once the first snapshot is in and the page is idle, in a
  // transition React renders in slices: the first opening then only slides it in, as later ones do.
  useEffect(() => {
    if (!phone || drawerKept || !loaded) return;
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1000));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => startTransition(() => setDrawerKept(true)));
    return () => cancel(handle);
  }, [phone, drawerKept, loaded]);
  // The drawer itself takes focus as it opens, not its Hide button: focus moved there after a key press shows the
  // button's tip, and Esc would close that tip instead of the drawer.
  const drawer = useRef<HTMLDivElement>(null);
  return { drawerOpen, setDrawerOpen, drawerKept, drawer };
}

/**
 * The sidebar beside the content, open or collapsed to its rail, and Ctrl/Cmd+B for it or the phone drawer.
 * At 960px and wider its state is remembered per browser. Narrower (`band`) it starts collapsed and keeps its own
 * state for the page, so the saved wide state comes back unchanged at 960px. Where it lays over the content
 * (`over`) it closes on Esc and on a press outside it.
 */
export function useSidebar({
  auth,
  phone,
  band,
  over,
  emptyWorkspace,
  setDrawerOpen,
  drawer,
}: {
  auth: Auth;
  /** The phone layout, whose drawer replaces the sidebar. */
  phone: boolean;
  /** Below 960px: starts collapsed, not remembered. */
  band: boolean;
  /** Below 760px: an opened sidebar lays over the rail and the content. */
  over: boolean;
  emptyWorkspace: boolean;
  setDrawerOpen: Dispatch<SetStateAction<boolean>>;
  /** The phone drawer's own popup, which Ctrl/Cmd+B closes. */
  drawer: RefObject<HTMLElement | null>;
}) {
  const [sidebarState, setSidebarState] = useState(() => ({
    emptyWorkspace,
    open: readJSON<boolean>(SIDEBAR_KEY, true),
    band,
    bandOpen: false,
  }));
  // Apply the empty-workspace default only when entering it; subsequent snapshots preserve a manual toggle.
  // The browser's saved preference still applies once a Task exists, and after signing in again.
  if (sidebarState.emptyWorkspace !== emptyWorkspace) {
    setSidebarState((current) => ({
      ...current,
      emptyWorkspace,
      open: emptyWorkspace ? false : readJSON<boolean>(SIDEBAR_KEY, true),
      bandOpen: false,
    }));
  }
  // Each entry into the narrow band starts collapsed.
  if (sidebarState.band !== band) setSidebarState((current) => ({ ...current, band, bandOpen: false }));
  const sidebarOpen = band ? sidebarState.bandOpen : sidebarState.open;
  const aside = useRef<HTMLElement>(null);

  /**
   * Collapses the sidebar to its icon rail or expands it, remembered per browser at 960px and wider.
   * Focus on the sidebar or the rail moves to the other's toggle, so a keyboard user is never
   * left on an inert or removed element; focus anywhere else (the composer) is left alone.
   */
  const toggleSidebar = useCallback(() => {
    const next = !sidebarOpen;
    setSidebarState((current) => (band ? { ...current, bandOpen: next } : { ...current, open: next }));
    if (!band) writeJSON(SIDEBAR_KEY, next);
    if (aside.current?.contains(document.activeElement))
      requestAnimationFrame(() => document.getElementById(next ? 'sidebar-hide' : 'sidebar-show')?.focus());
  }, [sidebarOpen, band]);

  /** Closes the sidebar laid over the content, as picking a Thread does; focus is left where it is. */
  const closeOver = useCallback(() => {
    if (over) setSidebarState((current) => (current.bandOpen ? { ...current, bandOpen: false } : current));
  }, [over]);

  // Laid over the content, the sidebar closes on Esc and on a press outside it, unless a menu or dialog is open (a tip is not).
  useEffect(() => {
    if (!over || !sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || keysTaken()) return;
      e.preventDefault();
      toggleSidebar();
    };
    const onPress = (e: PointerEvent) => {
      if (keysTaken() || (e.target instanceof Node && aside.current?.contains(e.target))) return;
      setSidebarState((current) => ({ ...current, bandOpen: false }));
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
    };
  }, [over, sidebarOpen, toggleSidebar]);

  // Ctrl/Cmd+B toggles the sidebar, or the drawer on a phone. Another popup, a menu in the drawer too, keeps the key.
  useEffect(() => {
    if (auth !== 'in') return;
    const otherPopup = () => [...document.querySelectorAll('[data-popup]')].some((el) => el !== drawer.current);
    const onKey = (e: KeyboardEvent) => {
      const modifier = navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey;
      if (!modifier || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'b' || e.defaultPrevented || otherPopup())
        return;
      e.preventDefault();
      if (phone) setDrawerOpen((o) => !o);
      else toggleSidebar();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [auth, phone, toggleSidebar, setDrawerOpen, drawer]);
  return { sidebarOpen, toggleSidebar, closeOver, aside };
}

export interface SidebarResize {
  /** Shell grid container callback ref receiving `--sidebar-w` through CSSOM (no inline style markup). */
  shellRef: (node: HTMLDivElement | null) => void;
  /** Lightweight divider preview bar moved via `--sidebar-preview-x` during drag (zero grid reflow until release). */
  previewRef: RefObject<HTMLDivElement | null>;
  width: number;
  min: number;
  max: number;
  handleProps: {
    ref: (handle: HTMLElement | null) => void;
    role: 'separator';
    tabIndex: number;
    'aria-orientation': 'vertical';
    'aria-valuenow': number;
    'aria-valuemin': number;
    'aria-valuemax': number;
    'aria-label': string;
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
    onDoubleClick: () => void;
  };
}

/**
 * Adjustable desktop sidebar width: dragging the right seam moves a lightweight divider preview via
 * CSSOM transform (no React re-render or grid relayout per pointer move) and commits the clamped
 * width on release, persisted in `uam.sidebar.width`. Keyboard arrows step 16px (64 with Shift),
 * Home/End jump to limits, and Enter/double-click resets to the default width.
 */
export function useSidebarWidth({
  enabled,
  aside,
}: {
  enabled: boolean;
  aside: RefObject<HTMLElement | null>;
}): SidebarResize {
  const shellNode = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [max, setMax] = useState(() => maxSidebarWidth());
  const [stored, setStored] = useState(() => readWidth() ?? SIDEBAR_DEFAULT_WIDTH);
  // Effective width is derived so viewport narrowing re-clamps without discarding the saved width.
  const width = clamp(stored, SIDEBAR_MIN_WIDTH, max);
  const drag = useRef<{ startX: number; startW: number; offset: number; from: Element | null } | null>(null);

  useLayoutEffect(() => {
    const onResize = () => setMax(maxSidebarWidth());
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const applyCommitted = useCallback((w: number) => {
    shellNode.current?.style.setProperty('--sidebar-w', `${w}px`);
  }, []);

  // Callback ref applies `--sidebar-w` the moment the shell mounts (including after auth resolves).
  const shellRef = useCallback(
    (node: HTMLDivElement | null) => {
      shellNode.current = node;
      if (node) node.style.setProperty('--sidebar-w', `${width}px`);
    },
    [width],
  );

  useLayoutEffect(() => {
    applyCommitted(width);
  }, [width, enabled, applyCommitted]);

  const showPreview = useCallback((w: number, offset: number) => {
    const preview = previewRef.current;
    if (!preview) return;
    preview.style.setProperty('--sidebar-preview-x', `${offset + w}px`);
    preview.classList.remove('hidden');
  }, []);

  const hidePreview = useCallback(() => {
    previewRef.current?.classList.add('hidden');
  }, []);

  const cleanupDrag = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    hidePreview();
    document.body.classList.remove('cursor-col-resize', 'select-none');
  }, [hidePreview]);

  useEffect(() => {
    if (!enabled) cleanupDrag();
    return cleanupDrag;
  }, [enabled, cleanupDrag]);

  const commit = useCallback(
    (w: number) => {
      const next = clamp(w, SIDEBAR_MIN_WIDTH, max);
      setStored(next);
      applyCommitted(next);
      writeJSON(SIDEBAR_WIDTH_KEY, next);
    },
    [max, applyCommitted],
  );

  const handleProps: SidebarResize['handleProps'] = {
    ref: useCallback(
      (handle: HTMLElement | null) => {
        if (!handle) cleanupDrag();
      },
      [cleanupDrag],
    ),
    role: 'separator',
    tabIndex: 0,
    'aria-orientation': 'vertical',
    'aria-valuenow': width,
    'aria-valuemin': SIDEBAR_MIN_WIDTH,
    'aria-valuemax': max,
    'aria-label': 'Resize sidebar',
    onPointerDown: (e) => {
      if (e.button !== 0 || !enabled) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      const shellLeft = shellNode.current?.getBoundingClientRect().left ?? 0;
      const asideLeft = aside.current?.getBoundingClientRect().left ?? shellLeft;
      const offset = Math.max(0, Math.round(asideLeft - shellLeft));
      drag.current = { startX: e.clientX, startW: width, offset, from: document.activeElement };
      document.body.classList.add('cursor-col-resize', 'select-none');
      showPreview(width, offset);
    },
    onPointerMove: (e) => {
      if (!drag.current) return;
      const next = clamp(drag.current.startW + (e.clientX - drag.current.startX), SIDEBAR_MIN_WIDTH, max);
      showPreview(next, drag.current.offset);
    },
    onPointerUp: (e) => {
      if (!drag.current) return;
      const { startX, startW, from } = drag.current;
      const next = clamp(startW + (e.clientX - startX), SIDEBAR_MIN_WIDTH, max);
      drag.current = null;
      hidePreview();
      document.body.classList.remove('cursor-col-resize', 'select-none');
      restoreFocus(from, e.currentTarget);
      commit(next);
    },
    onPointerCancel: (e) => {
      if (!drag.current) return;
      const { from } = drag.current;
      drag.current = null;
      hidePreview();
      document.body.classList.remove('cursor-col-resize', 'select-none');
      restoreFocus(from, e.currentTarget);
    },
    onKeyDown: (e) => {
      const step = e.shiftKey ? STEP * 4 : STEP;
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = width + step;
      else if (e.key === 'ArrowLeft') next = width - step;
      else if (e.key === 'Home') next = SIDEBAR_MIN_WIDTH;
      else if (e.key === 'End') next = max;
      else if (e.key === 'Enter') next = SIDEBAR_DEFAULT_WIDTH;
      if (next === null) return;
      e.preventDefault();
      commit(next);
    },
    onDoubleClick: () => commit(SIDEBAR_DEFAULT_WIDTH),
  };

  return { shellRef, previewRef, width, min: SIDEBAR_MIN_WIDTH, max, handleProps };
}

function maxSidebarWidth(): number {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, window.innerWidth - MAIN_MIN_WIDTH));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function readWidth(): number | null {
  const v = readJSON<number>(SIDEBAR_WIDTH_KEY, 0);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Hands focus back from the handle to what had it before a drag, if still on screen. */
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
