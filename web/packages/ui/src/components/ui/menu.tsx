import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Check } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { cn } from '../../lib/cn';
import { corner } from './button';
import { SwitchFace } from './switch';

/**
 * What floats (DESIGN.md, Tactile): the `float` fill. Inside it `raised` is the same colour, so a part that paints
 * the surface it sits on (a panel head, a sticky row, a clamp's fade) still matches, in Dark too.
 */
export const floatClass = 'bg-float [--color-raised:var(--color-float)]';

/**
 * Dropdown and context menus on Base UI. Level 2 "floating" surface from DESIGN.md: the `float` fill on the float
 * shadow (its 1px ring is the edge), 12px continuous corners, 4px padding; 30px rows. It scales in from 0.96 at
 * its anchor and fades over `base`, and leaves over `fast`.
 */
export const popupClass = `z-50 min-w-44 origin-(--transform-origin) ${corner.md} ${floatClass} p-1 text-ink shadow-float outline-hidden transition-[opacity,scale] duration-120 ease-app data-ending-style:duration-90 data-ending-style:ease-exit data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 starting:scale-[0.96] starting:opacity-0`;

/** One row of any popup list (menus, selects, the composer's inline picker): 8px corners, concentric with the popup's; the keyboard or pointer highlight is the tonal `fill`, a press the `fill-strong` step. */
export const itemClass = `relative flex min-h-[30px] w-full cursor-default select-none items-center gap-2 ${corner.sm} px-2 py-1 text-ui text-body outline-none data-highlighted:bg-fill data-highlighted:text-ink data-highlighted:active:bg-fill-strong data-disabled:opacity-45 pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted data-highlighted:[&_svg]:text-ink data-highlighted:forced-chosen`;

export const dangerItemClass =
  'text-error data-highlighted:bg-error-tint data-highlighted:text-error data-highlighted:active:bg-error-tint-press [&_svg]:text-error data-highlighted:[&_svg]:text-error';

export const warningItemClass =
  'text-warning data-highlighted:bg-warning-wash data-highlighted:text-warning [&_svg]:text-warning data-highlighted:[&_svg]:text-warning';

export const separatorClass = 'my-1 fade-rule';

export const labelClass = 'px-2 pt-2 pb-1 text-caption text-muted';

/**
 * A menu taller than the room beside its trigger (a phone) scrolls within that room instead of leaving the screen;
 * one wider than the screen (a long branch name) wraps its labels inside the collision padding.
 */
export const menuClass = cn(
  popupClass,
  'max-h-(--available-height) max-w-[min(var(--available-width),calc(100vw-16px))] overflow-y-auto overflow-x-hidden',
);

/** One action row shared by dropdown, context and header menus. */
export interface ActionItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Why it is disabled; shown under the item so the rule is visible, not guessed. */
  reason?: string;
  /** Its keyboard shortcut, shown at the row's end. */
  hint?: string;
  /** A second line under the label (what the action last found). */
  detail?: string;
  /** The action moves focus itself (an inline editor); the closing menu then leaves focus alone. */
  takesFocus?: boolean;
  danger?: boolean;
  warning?: boolean;
  /** Optional trailing visual (such as a status dot), placed at the row's end. */
  end?: ReactNode;
  /** Draws a separator above this item. */
  separator?: boolean;
}

type MenuParts = {
  Item: typeof BaseMenu.Item;
  Separator: typeof BaseMenu.Separator;
};

/**
 * Action items run once the menu has finished closing, and a closing menu returns focus to
 * its trigger. An action that focuses something itself (the inline rename input) would race
 * that return and lose, so such items are marked `takesFocus` and the popup's `finalFocus`
 * then leaves focus alone. Outside a Root the action runs at once.
 */
interface Deferred {
  defer: (fn: () => void, takesFocus?: boolean) => void;
  /** Base UI `finalFocus`: `false` keeps the closing menu from moving focus. */
  finalFocus: () => boolean;
}

const DeferContext = createContext<Deferred>({ defer: (fn) => fn(), finalFocus: () => true });

function useDeferredActions(onOpenChangeComplete?: (open: boolean) => void) {
  const pending = useRef<{ fn: () => void; takesFocus: boolean } | null>(null);
  // Read by Base UI when the popup unmounts, which is after the action ran; kept until the next open.
  const leaveFocus = useRef(false);
  const ctx = useMemo<Deferred>(
    () => ({
      defer: (fn, takesFocus = false) => {
        pending.current = { fn, takesFocus };
      },
      finalFocus: () => !leaveFocus.current,
    }),
    [],
  );
  const onComplete = useCallback(
    (open: boolean) => {
      onOpenChangeComplete?.(open);
      if (open) {
        leaveFocus.current = false;
        return;
      }
      const p = pending.current;
      pending.current = null;
      leaveFocus.current = !!p?.takesFocus;
      p?.fn();
    },
    [onOpenChangeComplete],
  );
  return { ctx, onComplete };
}

/** Items disabled in a row for the same reason (Settle and Archive on a busy Thread) show it once, under the last, and each is described by it. */
function renderActions(parts: MenuParts, items: ActionItem[], defer: Deferred['defer'], id: string) {
  const reason = (it?: ActionItem) => (it?.disabled && it.reason) || undefined;
  const shownUnder = (i: number) => {
    let last = i;
    while (reason(items[last + 1]) === reason(items[i])) last++;
    return `${id}-${last}`;
  };
  return items.map((it, i) => (
    <div key={it.key} className="contents">
      {it.separator && <parts.Separator className={separatorClass} />}
      <parts.Item
        className={cn(
          itemClass,
          // Two lines: the icon stands beside the first one, the label.
          it.detail && 'items-start [&>svg]:mt-0.5',
          it.danger && dangerItemClass,
          it.warning && warningItemClass,
        )}
        disabled={it.disabled}
        aria-label={it.detail ? it.label : undefined}
        aria-describedby={reason(it) ? shownUnder(i) : it.detail ? `${id}-detail-${i}` : undefined}
        onClick={() => defer(it.onSelect, it.takesFocus)}
      >
        {it.icon}
        <span className="min-w-0 flex-1 break-words">
          {it.label}
          {it.detail && (
            <span id={`${id}-detail-${i}`} className="block max-w-64 text-caption text-muted">
              {it.detail}
            </span>
          )}
        </span>
        {it.hint && <span className="text-caption text-muted">{it.hint}</span>}
        {it.end}
      </parts.Item>
      {reason(it) && reason(items[i + 1]) !== reason(it) && (
        <p id={`${id}-${i}`} className="max-w-64 px-2 pb-1.5 text-caption text-muted">
          {it.reason}
        </p>
      )}
    </div>
  ));
}

/* ---------- Dropdown menu ---------- */

export const Menu = {
  Root({ onOpenChangeComplete, ...props }: ComponentProps<typeof BaseMenu.Root>) {
    const { ctx, onComplete } = useDeferredActions(onOpenChangeComplete);
    return (
      <DeferContext value={ctx}>
        <BaseMenu.Root onOpenChangeComplete={onComplete} {...props} />
      </DeferContext>
    );
  },
  Trigger: BaseMenu.Trigger,
  /** One menu for many triggers (a long list's rows): each `Trigger` passes the `handle` and its `payload`. */
  createHandle: BaseMenu.createHandle,
  Group: BaseMenu.Group,
  RadioGroup: BaseMenu.RadioGroup,
  Content({
    className,
    side = 'bottom',
    align = 'end',
    sideOffset = 4,
    grows = false,
    children,
    ...props
  }: ComponentProps<typeof BaseMenu.Popup> &
    Pick<ComponentProps<typeof BaseMenu.Positioner>, 'side' | 'align' | 'sideOffset'> & {
      /** Its height changes while it is open, so it is placed again and never grows over its trigger. */ grows?: boolean;
    }) {
    const { finalFocus } = useContext(DeferContext);
    // A menu of choices opens on the current one (as a select does), not on its first row, so Enter right
    // after opening keeps the setting. The first focus into each newly mounted popup moves to its checked radio.
    const seeded = useRef<Element | null>(null);
    const onFocus = (e: FocusEvent<HTMLDivElement>) => {
      if (seeded.current === e.currentTarget) return;
      seeded.current = e.currentTarget;
      const checked = e.currentTarget.querySelector<HTMLElement>(
        '[role="menuitemradio"][aria-checked="true"]:not([data-disabled])',
      );
      if (checked && checked !== e.target) checked.focus();
    };
    return (
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          // A menu is open for one choice: following its trigger would watch every scrolling ancestor while it is.
          disableAnchorTracking={!grows}
          className="z-50 outline-hidden"
        >
          <BaseMenu.Popup
            data-popup=""
            className={cn(menuClass, className)}
            finalFocus={finalFocus}
            onFocus={onFocus}
            {...props}
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    );
  },
  Item({ className, danger, ...props }: ComponentProps<typeof BaseMenu.Item> & { danger?: boolean }) {
    return <BaseMenu.Item className={cn(itemClass, danger && dangerItemClass, className)} {...props} />;
  },
  RadioItem({
    className,
    children,
    description,
    ...props
  }: ComponentProps<typeof BaseMenu.RadioItem> & { description?: ReactNode }) {
    return (
      <BaseMenu.RadioItem className={cn(itemClass, 'pl-7', description && 'items-start', className)} {...props}>
        <BaseMenu.RadioItemIndicator
          className={cn(
            'absolute left-2 flex text-accent [&_svg]:size-3.5 [&_svg]:text-accent',
            description ? 'top-2' : 'top-1/2 -translate-y-1/2',
          )}
        >
          <Check strokeWidth={2.5} />
        </BaseMenu.RadioItemIndicator>
        <span className="flex min-w-0 flex-1 flex-col">
          <span>{children}</span>
          {description && <span className="text-caption text-muted">{description}</span>}
        </span>
      </BaseMenu.RadioItem>
    );
  },
  /** A radio item that draws its own choice: a stop on a track, a segment. */
  RadioStop: BaseMenu.RadioItem,
  /** An on/off row with a switch at its end; the menu stays open, so the switch is seen to move. */
  SwitchItem({
    className,
    children,
    description,
    checked,
    ...props
  }: ComponentProps<typeof BaseMenu.CheckboxItem> & { checked: boolean; description?: ReactNode }) {
    return (
      <BaseMenu.CheckboxItem checked={checked} className={cn(itemClass, 'gap-3', className)} {...props}>
        <span className="flex min-w-0 flex-1 flex-col">
          <span>{children}</span>
          {description && <span className="text-caption text-muted">{description}</span>}
        </span>
        <SwitchFace checked={checked} />
      </BaseMenu.CheckboxItem>
    );
  },
  Label({ className, ...props }: ComponentProps<typeof BaseMenu.GroupLabel>) {
    return <BaseMenu.GroupLabel className={cn(labelClass, className)} {...props} />;
  },
  Separator({ className, ...props }: ComponentProps<typeof BaseMenu.Separator>) {
    return <BaseMenu.Separator className={cn(separatorClass, className)} {...props} />;
  },
  Actions({ items }: { items: ActionItem[] }) {
    const { defer } = useContext(DeferContext);
    const id = useId();
    return <>{renderActions({ Item: BaseMenu.Item, Separator: BaseMenu.Separator }, items, defer, id)}</>;
  },
};

/* ---------- Context menu ---------- */

export const ContextMenu = {
  Root({ onOpenChangeComplete, ...props }: ComponentProps<typeof BaseContextMenu.Root>) {
    const { ctx, onComplete } = useDeferredActions(onOpenChangeComplete);
    return (
      <DeferContext value={ctx}>
        <BaseContextMenu.Root onOpenChangeComplete={onComplete} {...props} />
      </DeferContext>
    );
  },
  Trigger: BaseContextMenu.Trigger,
  Group: BaseContextMenu.Group,
  Label({ className, ...props }: ComponentProps<typeof BaseContextMenu.GroupLabel>) {
    return <BaseContextMenu.GroupLabel className={cn(labelClass, className)} {...props} />;
  },
  Separator({ className, ...props }: ComponentProps<typeof BaseContextMenu.Separator>) {
    return <BaseContextMenu.Separator className={cn(separatorClass, className)} {...props} />;
  },
  Content({ className, children, ...props }: ComponentProps<typeof BaseContextMenu.Popup>) {
    const { finalFocus } = useContext(DeferContext);
    return (
      <BaseContextMenu.Portal>
        <BaseContextMenu.Positioner collisionPadding={8} disableAnchorTracking className="z-50 outline-hidden">
          <BaseContextMenu.Popup data-popup="" className={cn(menuClass, className)} finalFocus={finalFocus} {...props}>
            {children}
          </BaseContextMenu.Popup>
        </BaseContextMenu.Positioner>
      </BaseContextMenu.Portal>
    );
  },
  Actions({ items }: { items: ActionItem[] }) {
    const { defer } = useContext(DeferContext);
    const id = useId();
    return <>{renderActions({ Item: BaseContextMenu.Item, Separator: BaseContextMenu.Separator }, items, defer, id)}</>;
  },
};

type MenuEvents = Pick<
  ComponentProps<'div'>,
  'onContextMenu' | 'onTouchStart' | 'onTouchMove' | 'onTouchEnd' | 'onTouchCancel'
>;

/** Base UI's trigger as an empty `display: contents` element: its handlers are kept for the shell to call. */
function MenuEventsTarget({
  handlersRef,
  ...props
}: ComponentProps<'div'> & { handlersRef: RefObject<MenuEvents | null> }) {
  useLayoutEffect(() => {
    handlersRef.current = props;
    return () => {
      handlersRef.current = null;
    };
  }, [handlersRef, props]);
  return <div {...props} />;
}

/**
 * A right-click and long-press menu whose Base UI root mounts on the first right-click or touch inside `shell`, so
 * a list does not set up a menu root per row. The shell element and everything in it (focus, a press under way) stay
 * as they are, and Base UI receives the original event once, with its target, coordinates, modifiers and touch
 * cancellation. Spread `shell` on the element the menu belongs to and render `menu(content)` inside it.
 */
export function useLazyContextMenu(onOpenChange?: (open: boolean) => void) {
  const [ready, setReady] = useState(false);
  const handlers = useRef<MenuEvents | null>(null);
  // Whether a finger is on the shell, and whether the open menu came from that finger. Such a menu may sit under the
  // finger, so it ignores clicks until a new press and lifting the finger runs no item. A right-click menu takes
  // clicks at once.
  const touching = useRef(false);
  const held = useRef(false);
  const events = (event: SyntheticEvent<HTMLElement>) => {
    // Portalled menu interactions do not originate in the shell.
    if (!event.currentTarget.contains(event.target as Node)) return null;
    if (!ready) flushSync(() => setReady(true));
    return handlers.current;
  };
  const finger = (event: SyntheticEvent<HTMLElement>, down: boolean) => {
    const h = events(event);
    if (h) touching.current = down;
    return h;
  };
  const shell = {
    style: { WebkitTouchCallout: 'none' },
    onContextMenu: (event) => events(event)?.onContextMenu?.(event),
    onTouchStart: (event) => finger(event, true)?.onTouchStart?.(event),
    onTouchMove: ready ? (event) => events(event)?.onTouchMove?.(event) : undefined,
    onTouchEnd: ready ? (event) => finger(event, false)?.onTouchEnd?.(event) : undefined,
    onTouchCancel: ready ? (event) => finger(event, false)?.onTouchCancel?.(event) : undefined,
  } satisfies MenuEvents & Pick<ComponentProps<'div'>, 'style'>;
  const release = () => {
    held.current = false;
  };
  const menu = (content: ReactNode) =>
    ready && (
      <ContextMenu.Root
        onOpenChange={(open) => {
          held.current = open && touching.current;
          onOpenChange?.(open);
        }}
      >
        <ContextMenu.Trigger render={<MenuEventsTarget handlersRef={handlers} />} className="contents" />
        <ContextMenu.Content
          onPointerDownCapture={release}
          onKeyDownCapture={release}
          onClickCapture={(event) => {
            if (!held.current) return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {content}
        </ContextMenu.Content>
      </ContextMenu.Root>
    );
  return { shell, menu };
}
