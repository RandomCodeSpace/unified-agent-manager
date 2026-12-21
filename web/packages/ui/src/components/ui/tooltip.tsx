import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { Info } from 'lucide-react';
import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/cn';
import { Button, corner } from './button';
import { uamText } from './uam';

export const TooltipProvider = BaseTooltip.Provider;

interface TipProps {
  label: ReactNode;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  disabled?: boolean;
  openOnClick?: boolean;
}

interface TriggerProps {
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'data-base-ui-tooltip-trigger'?: string;
  onPointerEnter?: (e: PointerEvent) => void;
  onPointerLeave?: (e: PointerEvent) => void;
  onPointerMove?: (e: PointerEvent) => void;
  onPointerDown?: (e: PointerEvent) => void;
  onFocus?: (e: FocusEvent) => void;
  onBlur?: (e: FocusEvent) => void;
  onClick?: (e: MouseEvent) => void;
}

interface TipRuntime {
  anchor: Element | null;
  shown: boolean;
  openAtPress: boolean;
  hoverOpenAt: number;
  pointerDown: boolean;
  /** `down` from a press until the pointer leaves; `disabled` when it left because the pressed button turned disabled. */
  press: '' | 'down' | 'disabled';
  /** Entered under a pointer still where a press ended: the hover delay starts at its first move. */
  armed: boolean;
  hoverTimer: number | undefined;
}

/** Shared warm window so moving straight from one tooltip to another opens at 0 ms, matching TooltipProvider. */
const HOVER_DELAY_MS = 400;
const WARM_WINDOW_MS = 300;
let lastOpenAt = 0;
let activeTip: { id: string; close: () => void } | null = null;
/** Most recently mounted tooltip: immediately unmounted if another tooltip opens before its exit fade finishes. */
let lastTip: { id: string; unmount: () => void } | null = null;
/** Active interaction state keyed by tooltip id: idle tips allocate zero entries here. */
const runtimes = new Map<string, TipRuntime>();

/**
 * A wheel scroll moves rows under a still pointer, and each one it enters would open its tip at once (the warm
 * window), mounting a positioner per row. The wheel closes the open tip, and no tip opens by hover until it rests.
 */
const WHEEL_REST_MS = 250;
let wheeledAt = -Infinity;
let wheelWatched = false;
function watchWheel() {
  if (wheelWatched) return;
  wheelWatched = true;
  document.addEventListener(
    'wheel',
    () => {
      wheeledAt = performance.now();
      activeTip?.close();
    },
    { capture: true, passive: true },
  );
}

function runtimeOf(id: string): TipRuntime {
  let rt = runtimes.get(id);
  if (!rt) {
    rt = {
      anchor: null,
      shown: false,
      openAtPress: false,
      hoverOpenAt: 0,
      pointerDown: false,
      press: '',
      armed: false,
      hoverTimer: undefined,
    };
    runtimes.set(id, rt);
  }
  return rt;
}

function clearRuntimeTimer(rt: TipRuntime | undefined) {
  if (rt?.hoverTimer !== undefined) {
    window.clearTimeout(rt.hoverTimer);
    rt.hoverTimer = undefined;
  }
}

/** Keys that move focus as navigation: Tab between controls, arrows and Home/End inside a composite widget. */
const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
/** The last key moved focus. Esc, Enter or a shortcut that closes a menu, sheet or drawer clears it, and so does a
 * press, so focus handed back to a button by code opens no tip: Chrome counts that focus as `:focus-visible`. */
let navigating = false;
/** Where the last press ended, until the pointer moves: a button that appears under a pointer
 * that has not moved since (Answer turning into Send now) gets no hover tip until the pointer moves over it. */
let stillAt: { x: number; y: number } | null = null;
if (typeof document !== 'undefined') {
  const options = { capture: true, passive: true };
  document.addEventListener('keydown', (e) => (navigating = NAV_KEYS.has(e.key)), options);
  document.addEventListener('pointerdown', () => (navigating = false), options);
  document.addEventListener('pointerup', (e) => (stillAt = { x: e.clientX, y: e.clientY }), options);
  document.addEventListener(
    'pointermove',
    (e) => {
      if (stillAt && (e.clientX !== stillAt.x || e.clientY !== stillAt.y)) stillAt = null;
    },
    options,
  );
}

/** Focus opens a tooltip only for keyboard focus (`:focus-visible`), never for pointer or programmatic focus. */
function isFocusVisible(target: Element): boolean {
  try {
    return target.matches(':focus-visible');
  } catch {
    return true;
  }
}

/**
 * A hint on hover and keyboard focus; the trigger must carry its own accessible name, and while the tip is open
 * it describes the trigger (`aria-describedby`), so text the name lacks reaches a screen reader too. `label` may
 * hold a second, muted line (pass a fragment). Opens after 400ms, 0 when another tip is up. It never takes the
 * pointer: a tip shown on focus may cover a field, and a press there reaches the field. An `ink` tile in Light and
 * the `float` surface in Dark (never a white tile on black), on the float shadow; it scales in from 0.96 over
 * `base` and fades out over `fast`. In Dark `on-primary` is `ink` inside it, so a caller's muted second line
 * (`text-on-primary/70`) follows the tile.
 *
 * Mounts Base UI's tooltip store and portal only once this trigger is opened, keeping the trigger element itself
 * stable at the same tree position so idle buttons pay zero tooltip setup cost on render or thread switch.
 */
export function Tip({ label, children, side = 'top', disabled = false, openOnClick = false }: Readonly<TipProps>) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<Element | null>(null);
  const popupId = useId();
  useId();
  const triggerId = useId();

  const close = useCallback(
    (warm = false, instant = false) => {
      const rt = runtimes.get(popupId);
      clearRuntimeTimer(rt);
      if (warm && rt?.shown) lastOpenAt = Date.now();
      if (activeTip?.id === popupId) activeTip = null;
      if (rt) rt.shown = false;
      setOpen(false);
      if (instant) setAnchor(null);
    },
    [popupId],
  );

  const show = useCallback(
    (target?: Element | null) => {
      const rt = runtimeOf(popupId);
      clearRuntimeTimer(rt);
      if (target) rt.anchor = target;
      if (activeTip && activeTip.id !== popupId) activeTip.close();
      if (lastTip && lastTip.id !== popupId) lastTip.unmount();
      activeTip = { id: popupId, close: () => close(false, true) };
      lastTip = { id: popupId, unmount: () => setAnchor(null) };
      rt.shown = true;
      setAnchor(rt.anchor);
      setOpen(true);
    },
    [close, popupId],
  );

  useEffect(
    () => () => {
      clearRuntimeTimer(runtimes.get(popupId));
      runtimes.delete(popupId);
      if (activeTip?.id === popupId) activeTip = null;
      if (lastTip?.id === popupId) lastTip = null;
    },
    [popupId],
  );

  useEffect(() => {
    if (label && !disabled) return;
    const rt = runtimes.get(popupId);
    clearRuntimeTimer(rt);
    if (activeTip?.id === popupId) activeTip = null;
    if (rt) rt.shown = false;
  }, [label, disabled, popupId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // A tip opened by a press owns Esc. A hover or focus hint closes and lets Esc go on to the panel it sits in.
      if (openOnClick) event.stopPropagation();
      lastOpenAt = 0;
      close();
    };
    document.addEventListener('keydown', onKeyDown, true);
    if (!openOnClick) return () => document.removeEventListener('keydown', onKeyDown, true);
    const onOutside = (event: globalThis.PointerEvent) => {
      const el = runtimes.get(popupId)?.anchor;
      if (event.target && el?.contains(event.target as Node)) return;
      close();
    };
    document.addEventListener('pointerdown', onOutside, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onOutside, true);
    };
  }, [open, openOnClick, close, popupId]);

  const child = children as ReactElement<TriggerProps>;
  const own = child.props;
  // A trigger's own description wins; a tip that only repeats the name adds none.
  const describedBy = own['aria-describedby'] ?? (open && label !== own['aria-label'] ? popupId : undefined);
  const {
    onPointerEnter: ownEnter,
    onPointerLeave: ownLeave,
    onPointerMove: ownMove,
    onPointerDown: ownDown,
    onFocus: ownFocus,
    onBlur: ownBlur,
    onClick: ownClick,
  } = own;

  const hover = useCallback(
    (target: Element) => {
      const rt = runtimeOf(popupId);
      clearRuntimeTimer(rt);
      const warm = activeTip !== null || Date.now() - lastOpenAt < WARM_WINDOW_MS;
      if (warm) {
        rt.hoverOpenAt = Date.now();
        show(target);
      } else rt.hoverTimer = window.setTimeout(() => show(target), HOVER_DELAY_MS);
    },
    [popupId, show],
  );

  const handlePointerEnter = useCallback(
    (event: PointerEvent) => {
      const target = event.currentTarget;
      const rt = runtimeOf(popupId);
      rt.anchor = target;
      rt.armed = false;
      ownEnter?.(event);
      // A button disabled while its press runs gets the pointer back without a move once enabled: no tip for that.
      if (rt.press === 'disabled') {
        rt.press = '';
        return;
      }
      watchWheel();
      if (event.pointerType === 'touch' || rt.shown || performance.now() - wheeledAt < WHEEL_REST_MS) return;
      if (stillAt && event.clientX === stillAt.x && event.clientY === stillAt.y) {
        rt.armed = true;
        return;
      }
      hover(target);
    },
    [popupId, ownEnter, hover],
  );

  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      ownMove?.(event);
      const rt = runtimes.get(popupId);
      // A browser's own move at the press point (a hover update after layout) is no move.
      if (!rt?.armed || (event.isTrusted && stillAt && event.clientX === stillAt.x && event.clientY === stillAt.y))
        return;
      rt.armed = false;
      hover(event.currentTarget);
    },
    [popupId, ownMove, hover],
  );

  const handlePointerLeave = useCallback(
    (event: PointerEvent) => {
      const rt = runtimes.get(popupId);
      if (rt) {
        rt.press = rt.press === 'down' && (event.currentTarget as HTMLButtonElement).disabled ? 'disabled' : '';
        rt.armed = false;
      }
      ownLeave?.(event);
      close(true);
    },
    [popupId, ownLeave, close],
  );

  const handlePointerDown = useCallback(
    (event: PointerEvent) => {
      const rt = runtimeOf(popupId);
      rt.anchor = event.currentTarget;
      rt.pointerDown = true;
      rt.press = 'down';
      clearRuntimeTimer(rt);
      if (openOnClick) rt.openAtPress = rt.shown && Date.now() - rt.hoverOpenAt > 20;
      else if (rt.shown) close();
      ownDown?.(event);
    },
    [popupId, ownDown, openOnClick, close],
  );

  const handleFocus = useCallback(
    (event: FocusEvent) => {
      const rt = runtimeOf(popupId);
      rt.anchor = event.currentTarget;
      const fromPointer = rt.pointerDown;
      rt.pointerDown = false;
      ownFocus?.(event);
      if (!fromPointer && navigating && isFocusVisible(event.currentTarget)) show(event.currentTarget);
    },
    [popupId, ownFocus, show],
  );

  const handleBlur = useCallback(
    (event: FocusEvent) => {
      const rt = runtimes.get(popupId);
      if (rt) rt.pointerDown = false;
      ownBlur?.(event);
      close();
    },
    [popupId, ownBlur, close],
  );

  const handleClick = useCallback(
    (event: MouseEvent) => {
      const rt = runtimeOf(popupId);
      rt.anchor = event.currentTarget;
      rt.pointerDown = false;
      ownClick?.(event);
      if (openOnClick) {
        // Focus may open the tip between pointerdown and click. A first tap must still open it.
        const next = !(event.detail === 0 ? rt.shown : rt.openAtPress);
        if (next) show(event.currentTarget);
        else close();
      } else if (rt.shown) {
        close();
      }
    },
    [popupId, ownClick, openOnClick, show, close],
  );

  if (!label || disabled) {
    if (open) setOpen(false); // a label that comes back must not reopen a tip nobody points at
    return children;
  }

  return (
    <>
      {cloneElement(child, {
        id: own.id ?? `base-ui-${triggerId}`,
        'data-base-ui-tooltip-trigger': '',
        'aria-describedby': describedBy,
        onPointerEnter: handlePointerEnter,
        onPointerLeave: handlePointerLeave,
        onPointerMove: handlePointerMove,
        onPointerDown: handlePointerDown,
        onFocus: handleFocus,
        onBlur: handleBlur,
        onClick: handleClick,
      })}
      {anchor && (
        <BaseTooltip.Root disabled={disabled} open={open}>
          <BaseTooltip.Portal>
            <BaseTooltip.Positioner
              anchor={anchor}
              positionMethod="fixed"
              side={side}
              sideOffset={6}
              collisionPadding={8}
              collisionAvoidance={{ side: 'flip', align: 'shift' }}
              // A tip lasts one hover: following its anchor would reposition it on every scroll of a long list.
              disableAnchorTracking
              className="pointer-events-none z-60"
            >
              <BaseTooltip.Popup
                id={popupId}
                role="tooltip"
                data-popup="tooltip"
                className={cn(
                  'max-w-[min(16rem,calc(100vw-16px))] origin-(--transform-origin) bg-ink px-2 py-1 text-caption text-on-primary shadow-float transition-[opacity,scale] duration-120 ease-app data-ending-style:duration-90 data-ending-style:ease-exit data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-instant:transition-none in-data-[theme=dark]:bg-float in-data-[theme=dark]:[--color-on-primary:var(--color-ink)]',
                  corner.sm,
                )}
              >
                {uamText(label)}
              </BaseTooltip.Popup>
            </BaseTooltip.Positioner>
          </BaseTooltip.Portal>
        </BaseTooltip.Root>
      )}
    </>
  );
}

/** Optional explanation beside a label. The persistent description keeps a field's aria-describedby valid. */
export function HelpTip({ label, children, id }: Readonly<{ label: string; children: ReactNode; id?: string }>) {
  const generatedId = useId();
  const descriptionId = id ?? generatedId;
  return (
    <>
      <Tip label={children} openOnClick>
        <Button size="icon-sm" aria-label={`About ${label}`} aria-describedby={descriptionId} className="text-muted">
          <Info aria-hidden="true" />
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {children}
      </span>
    </>
  );
}
