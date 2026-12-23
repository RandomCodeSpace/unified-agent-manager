import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  type TouchEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { useCodeLost } from '../common/primitives';
import type { ActionItem, ContextMenu } from './menu';

/** The parts on Base UI (./menu.tsx), once their code is here. */
type Parts = typeof ContextMenu;
let parts: Parts | null = null;
export const offerContextMenu = (p: Parts): void => {
  parts = p;
};

/** Rows of a context menu: a group of its own under a `label`, or after a `separator`. */
export function ContextActions({
  items,
  label,
  separator = false,
}: Readonly<{ items: ActionItem[]; label?: string; separator?: boolean }>) {
  if (!parts || !items.length) return null;
  const { Actions, Group, Label, Separator } = parts;
  return (
    <>
      {separator && <Separator />}
      {label ? (
        <Group>
          <Label className="pt-1 text-warning">{label}</Label>
          <Actions items={items} />
        </Group>
      ) : (
        <Actions items={items} />
      )}
    </>
  );
}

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

/** What the owner does next, while a right-click waits: the menu would open over something else. */
const NEXT = ['pointerdown', 'keydown', 'popstate', 'hashchange'];

/**
 * A right-click before the code is here waits for it and is then made again at the same place, unless the owner went on
 * meanwhile. `onLost`: the code did not come, asked for twice.
 */
function loadFor(event: SyntheticEvent<HTMLElement>, onLost: () => void) {
  const { target, nativeEvent } = event;
  event.preventDefault();
  const { clientX, clientY, button } = nativeEvent as MouseEvent;
  const again = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY, button });
  const over = new AbortController();
  const { signal } = over;
  for (const next of NEXT) window.addEventListener(next, () => over.abort(), { capture: true, signal });
  void import('./menu')
    .catch(() => import('./menu'))
    .then(
      () => signal.aborted || target.dispatchEvent(again),
      () => signal.aborted || onLost(),
    )
    .finally(() => over.abort());
}

/**
 * A right-click and long-press menu whose Base UI root mounts on the first right-click or touch inside `shell`, so
 * a list does not set up a menu root per row. The shell element and everything in it (focus, a press under way) stay
 * as they are, and Base UI receives the original event once, with its target, coordinates, modifiers and touch
 * cancellation. Spread `shell` on the element the menu belongs to and render `menu(content)` inside it, with
 * `ContextActions` for the rows.
 */
export function useLazyContextMenu(onOpenChange?: (open: boolean) => void) {
  const onLost = useCodeLost();
  const [ready, setReady] = useState(false);
  const handlers = useRef<MenuEvents | null>(null);
  // Whether a finger is on the shell, and whether the open menu came from that finger. Lifting it is no press: not of
  // the row it is on, and not of an item where the menu sits under it, so such a menu ignores clicks until a new press.
  // A right-click menu takes clicks at once.
  const touching = useRef(false);
  const held = useRef(false);
  // A finger that came before the code: its start and its last move, for Base UI once the code is here.
  const early = useRef<TouchEvent<HTMLDivElement>[]>([]);
  // Portalled menu interactions do not originate in the shell.
  const inside = (event: SyntheticEvent<HTMLElement>) => event.currentTarget.contains(event.target as Node);
  const mounted = () => {
    if (!ready) flushSync(() => setReady(true));
    return handlers.current;
  };
  const lift = (event: TouchEvent<HTMLDivElement>) => {
    if (!inside(event)) return;
    touching.current = false;
    early.current = [];
    // The browser then sends no click for the lifted finger.
    if (event.type === 'touchend' && held.current && event.cancelable) event.preventDefault();
    handlers.current?.onTouchEnd?.(event);
  };
  const shell = {
    style: { WebkitTouchCallout: 'none' },
    onContextMenu: (event) => {
      if (!inside(event)) return;
      if (parts) mounted()?.onContextMenu?.(event);
      else loadFor(event, onLost);
    },
    onTouchStart: (event) => {
      if (!inside(event)) return;
      touching.current = true;
      if (parts) return mounted()?.onTouchStart?.(event);
      early.current = [event];
      void import('./menu').then(
        () => {
          const [start, move] = early.current;
          if (start !== event) return;
          mounted()?.onTouchStart?.(start);
          if (move) handlers.current?.onTouchMove?.(move);
        },
        () => {},
      );
    },
    onTouchMove: (event) => {
      if (!inside(event)) return;
      if (early.current.length) early.current[1] = event;
      handlers.current?.onTouchMove?.(event);
    },
    onTouchEnd: lift,
    onTouchCancel: lift,
  } satisfies MenuEvents & Pick<ComponentProps<'div'>, 'style'>;
  const release = () => {
    held.current = false;
  };
  const menu = (content: ReactNode) => {
    if (!ready || !parts) return null;
    const { Root, Trigger, Content } = parts;
    return (
      <Root
        onOpenChange={(open) => {
          held.current = open && touching.current;
          onOpenChange?.(open);
        }}
      >
        <Trigger render={<MenuEventsTarget handlersRef={handlers} />} className="contents" />
        <Content
          onPointerDownCapture={release}
          onKeyDownCapture={release}
          onClickCapture={(event) => {
            if (!held.current) return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {content}
        </Content>
      </Root>
    );
  };
  return { shell, menu };
}
