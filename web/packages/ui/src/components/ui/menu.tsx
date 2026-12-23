import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Check, ChevronRight } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/cn';
import { offerContextMenu } from './contextMenu';
import { dangerItemClass, itemClass, labelClass, menuClass, separatorClass, warningItemClass } from './floating';
import { usePopupRoot } from './popupRoot';
import { SwitchFace } from './switchFace';

/** One action row shared by dropdown, context and header menus. */
export interface ActionItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  /** Why it is disabled; shown under the item so the rule is visible, not guessed. */
  reason?: string;
  /** More about the row than its words, for a pointer that rests on it and for a screen reader; nothing is drawn. */
  title?: string;
  /** A few muted words at the row's end: its keyboard shortcut, a count, why it waits. */
  hint?: string;
  /** Opens these beside it instead of an action of its own. A single one takes the row's place, none leaves no row. */
  items?: ActionItem[];
  /** Its words when it stands in the menu alone, without the submenu that names what it is about. */
  alone?: string;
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

/** The rows as they are drawn: a submenu of one entry is that entry, in the submenu's place, and one of none is no row. */
function drawn(items: ActionItem[]): ActionItem[] {
  let separator = false;
  return items.flatMap((item) => {
    separator ||= !!item.separator;
    if (item.items && !item.items.length) return [];
    const [only, more] = item.items ?? [];
    const row = only && !more ? { ...only, label: only.alone ?? only.label } : item;
    const out = { ...row, separator };
    separator = false;
    return [out];
  });
}

/** Items disabled in a row for the same reason (Settle and Archive on a busy Thread) show it once, under the last, and each is described by it. */
function renderActions(parts: MenuParts, given: ActionItem[], defer: Deferred['defer'], id: string) {
  const items = drawn(given);
  const reason = (it?: ActionItem) => (it?.disabled && it.reason) || undefined;
  const shownUnder = (i: number) => {
    let last = i;
    while (reason(items[last + 1]) === reason(items[i])) last++;
    return `${id}-${last}`;
  };
  return items.map((it, i) => (
    <div key={it.key} className="contents">
      {it.separator && <parts.Separator className={separatorClass} />}
      {it.items && (
        <Submenu
          row={
            <>
              {it.icon}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
            </>
          }
        >
          {renderActions(parts, it.items, defer, `${id}-${i}`)}
        </Submenu>
      )}
      {!it.items && (
        <parts.Item
          className={cn(
            itemClass,
            // Two lines: the icon stands beside the first one, the label.
            it.detail && 'items-start [&>svg]:mt-0.5',
            it.danger && dangerItemClass,
            it.warning && warningItemClass,
          )}
          disabled={it.disabled}
          title={it.title}
          aria-describedby={reason(it) ? shownUnder(i) : it.title ? `${id}-title-${i}` : undefined}
          onClick={() => it.onSelect && defer(it.onSelect, it.takesFocus)}
        >
          {it.icon}
          <span className="min-w-0 flex-1 break-words">
            {it.label}
            {it.detail && (
              <>
                {' '}
                <span className="block max-w-64 text-caption text-muted">{it.detail}</span>
              </>
            )}
          </span>
          {it.hint && (
            <>
              {' '}
              <span className="shrink-0 text-caption text-muted">{it.hint}</span>
            </>
          )}
          {it.end && <> {it.end}</>}
        </parts.Item>
      )}
      {it.title && (
        <span id={`${id}-title-${i}`} hidden>
          {it.title}
        </span>
      )}
      {reason(it) && reason(items[i + 1]) !== reason(it) && (
        <p id={`${id}-${i}`} className="max-w-64 px-2 pb-1.5 text-caption text-muted">
          {it.reason}
        </p>
      )}
    </div>
  ));
}

/**
 * A row (`row`, before its chevron) that opens a menu of its own beside it, on hover, a press or the right arrow. Where
 * neither side has the room (a phone) it opens under or over the row, and Back closes it before the menu. One part for
 * both kinds of menu below.
 */
export function Submenu({
  row,
  className,
  children,
}: Readonly<{ row: ReactNode; className?: string; children: ReactNode }>) {
  const root = usePopupRoot<BaseMenu.SubmenuRoot.ChangeEventDetails>({});
  return (
    <BaseMenu.SubmenuRoot {...root}>
      <BaseMenu.SubmenuTrigger className={cn(itemClass, 'data-popup-open:bg-fill')}>
        {row}
        <ChevronRight />
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          side="inline-end"
          align="start"
          sideOffset={4}
          alignOffset={-4}
          collisionPadding={8}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'end' }}
          className="z-50 outline-hidden"
        >
          <BaseMenu.Popup data-popup="" className={cn(menuClass, className)}>
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  );
}

/* ---------- Dropdown menu ---------- */

export const Menu = {
  Root({ onOpenChange, onOpenChangeComplete, ...props }: ComponentProps<typeof BaseMenu.Root>) {
    const root = usePopupRoot(props, onOpenChange);
    const { ctx, onComplete } = useDeferredActions(onOpenChangeComplete);
    return (
      <DeferContext value={ctx}>
        <BaseMenu.Root onOpenChangeComplete={onComplete} {...root} {...props} />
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
  Root({ onOpenChange, onOpenChangeComplete, ...props }: ComponentProps<typeof BaseContextMenu.Root>) {
    const root = usePopupRoot(props, onOpenChange);
    const { ctx, onComplete } = useDeferredActions(onOpenChangeComplete);
    return (
      <DeferContext value={ctx}>
        <BaseContextMenu.Root onOpenChangeComplete={onComplete} {...root} {...props} />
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

offerContextMenu(ContextMenu);
