import { AlertDialog as BaseAlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { X } from 'lucide-react';
import { useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { useBackCloses } from '../../lib/sheetHistory';
import { ScrollSentinel, useScrolled } from '../common/primitives';
import { Button, corner } from './button';
import { PanelHead } from './panel';
import { floatClass, popupClass as floatingClass } from './floating';

/**
 * Modal surfaces on Base UI (Level 3 in DESIGN.md, Tactile: the `float` fill, 20px continuous corners, modal
 * shadow with its 1px ring, on the plain backdrop; they scale in from 0.97 over `slow`).
 * Focus is trapped, Esc closes, focus returns to the opener. `data-popup` marks every
 * popup so app-level Esc handlers stand back while one is open.
 */

/** The phone-width column, where readers and pickers become bottom sheets: the app's `max-sm`, so it is index.css's `--breakpoint-sm` (theme.test.ts holds the two together). */
export const PHONE = '(width < 481px)';

// `starting:` (CSS @starting-style) repeats each `data-starting-style` value: Base UI sets that attribute only when a mounted Root opens, so a popup that mounts open enters through it.
// Stacking ladder: Sheets (drawer / overlay side panels) sit at z-40/z-45; Dialogs and Readers sit at z-50;
// Confirmations (AlertDialog) sit at z-55 so their backdrop always dims side panels and dialogs beneath them.
const backdropBase =
  'fixed inset-0 bg-backdrop transition-opacity duration-150 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:opacity-0 data-ending-style:opacity-0 starting:opacity-0';

export const backdropClass = `z-50 ${backdropBase}`;
const sheetBackdropClass = `z-40 ${backdropBase}`;
const alertBackdropClass = `z-55 ${backdropBase}`;

/** An anchored reader's popup (DESIGN.md Floating panels): the modal surface scaling from 0.98 and fading (`base`); the caller gives its size. */
export const readerPopupClass =
  'origin-(--transform-origin) flex-col overflow-hidden text-body shadow-modal outline-hidden transition-[opacity,scale] duration-140 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 starting:scale-[0.98] starting:opacity-0 ' +
  `${corner.lg} ${floatClass}`;

// On a phone the bottom sheet rests on the on-screen keyboard (`--app-bottom`, lib/viewport), not behind it.
const viewportClass =
  'fixed inset-0 z-50 grid place-items-center overflow-y-auto overflow-x-hidden p-4 max-sm:items-end max-sm:p-0 max-sm:pb-[var(--app-bottom,0px)]';

// Capped at the visible viewport (the keyboard's room left out) less its 16px gutters: the title row stays and the body scrolls (Dialog) when the content is taller.
const popupClass =
  `${corner.xl} ${floatClass} ` +
  'relative flex max-h-[calc(var(--app-height,100dvh)-32px)] w-full min-w-0 max-w-sheet flex-col p-5 text-body shadow-modal outline-hidden transition-[opacity,scale,translate] duration-160 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:translate-y-1 data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:translate-y-0.5 data-ending-style:scale-[0.97] data-ending-style:opacity-0 starting:translate-y-1 starting:scale-[0.97] starting:opacity-0 max-sm:max-w-none max-sm:rounded-b-none max-sm:pb-[max(20px,env(safe-area-inset-bottom))]';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the exit transition has finished; the owner unmounts the dialog then. */
  onClosed?: () => void;
  /** The control that takes focus when the dialog opens (default: the first field or the close button). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Where focus goes when it closes (Base UI's; default: the control that opened it). */
  finalFocus?: ComponentProps<typeof BaseDialog.Popup>['finalFocus'];
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Rendered after the body, right-aligned. */
  footer?: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  onClosed,
  initialFocus,
  finalFocus,
  title,
  description,
  children,
  footer,
  className,
}: Readonly<DialogProps>) {
  useBackCloses(open, () => onOpenChange(false));
  // The head fades into the body once the body scrolls beneath it (DESIGN.md Floating panels).
  const [scrolled, setScrolled] = useState(false);
  // And into its foot while more of it lies below, which a low window can cut between two fields.
  const [more, endRef] = useScrolled();
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(o) => !o && onClosed?.()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop forceRender className={backdropClass} />
        <BaseDialog.Viewport className={viewportClass}>
          <BaseDialog.Popup
            data-popup=""
            className={cn(popupClass, 'px-0 pb-0 max-sm:pb-0', className)}
            initialFocus={initialFocus}
            finalFocus={finalFocus}
          >
            <PanelHead scrolled={scrolled} className="px-5 pb-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <BaseDialog.Title className="text-display-sm text-ink">{title}</BaseDialog.Title>
                  {description && (
                    <BaseDialog.Description className="mt-1 text-ui text-muted">{description}</BaseDialog.Description>
                  )}
                </div>
                <BaseDialog.Close render={<Button size="icon" aria-label="Close" className="-mt-1 -mr-1 text-muted" />}>
                  <X />
                </BaseDialog.Close>
              </div>
            </PanelHead>
            {/* The body scrolls between the head and the foot; its padding keeps focus rings at the edges whole. */}
            <div
              className={cn(
                'min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-5 py-1',
                footer ? 'pb-4' : 'pb-5 max-sm:pb-[max(20px,env(safe-area-inset-bottom))]',
              )}
              onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 4)}
            >
              {children}
              {footer && <ScrollSentinel sentinelRef={endRef} />}
            </div>
            {footer && (
              <div
                data-more={more || undefined}
                className="panel-foot flex shrink-0 flex-wrap justify-end gap-2 px-5 pt-4 pb-5 max-sm:pb-[max(20px,env(safe-area-inset-bottom))] max-sm:[&>button]:flex-1"
              >
                {footer}
              </div>
            )}
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/**
 * An image viewer: the content on a raised surface over a dark see-through scrim, the title and
 * close above it inside the surface and `footer` right-aligned under it. A press outside the surface closes it.
 */
export function ViewerDialog({
  open,
  onOpenChange,
  onClosed,
  title,
  description,
  children,
  footer,
}: Readonly<Omit<DialogProps, 'initialFocus' | 'className'>>) {
  useBackCloses(open, () => onOpenChange(false));
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(o) => !o && onClosed?.()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop forceRender className={cn(backdropClass, 'bg-scrim')} />
        <BaseDialog.Viewport className="fixed inset-0 z-50 grid place-items-center p-4">
          <BaseDialog.Popup
            data-popup=""
            className={cn(
              'flex max-h-[calc(100dvh-32px)] max-w-[min(94vw,1400px)] min-w-0 flex-col gap-3 p-3 text-body shadow-modal outline-hidden transition-[opacity,scale] duration-160 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 starting:scale-[0.98] starting:opacity-0',
              corner.lg,
              floatClass,
            )}
          >
            <div className="flex min-w-0 items-start gap-3">
              <div className="min-w-0 flex-1">
                <BaseDialog.Title className="truncate text-title text-ink">{title}</BaseDialog.Title>
                {description && (
                  <BaseDialog.Description className="truncate text-caption text-muted">
                    {description}
                  </BaseDialog.Description>
                )}
              </div>
              <BaseDialog.Close render={<Button size="icon" aria-label="Close" className="-mt-1 -mr-1 text-muted" />}>
                <X />
              </BaseDialog.Close>
            </div>
            {children}
            {footer && <div className="flex justify-end">{footer}</div>}
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/**
 * A command palette: the modal surface near the top of the screen, without the title row
 * or padding, so the body lays out its own search row, list and footer. `label` names it.
 * `finalFocus` follows Base UI: `false` leaves focus where the chosen action put it. `routed`: a view with an address of
 * its own, which Back leaves by that.
 */
export function CommandDialog({
  open,
  onOpenChange,
  onClosed,
  initialFocus,
  finalFocus,
  centered,
  routed,
  label,
  className,
  children,
}: Omit<DialogProps, 'title' | 'description' | 'footer'> & {
  label: string;
  centered?: boolean;
  routed?: boolean;
  finalFocus?: ComponentProps<typeof BaseDialog.Popup>['finalFocus'];
}) {
  useBackCloses(open && !routed, () => onOpenChange(false));
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(o) => !o && onClosed?.()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop forceRender className={backdropClass} />
        <BaseDialog.Viewport className={cn(viewportClass, !centered && 'sm:items-start sm:pt-[12dvh]')}>
          <BaseDialog.Popup
            data-popup=""
            aria-label={label}
            className={cn(popupClass, !centered && 'max-w-sheet-wide', 'p-0', className)}
            initialFocus={initialFocus}
            finalFocus={finalFocus}
          >
            {children}
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export interface AlertDialogProps extends Omit<DialogProps, 'footer' | 'initialFocus'> {
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
  cancelLabel?: string;
  /** A quieter action leading the buttons row (the unsaved-work confirmation's Open Changes). */
  aside?: ReactNode;
  /** Where it anchors when the asking control may be gone by the time it opens (`rowAnchor`); otherwise the last activated control. */
  anchor?: Element | null;
}

/**
 * The state of one confirmation over a target (DESIGN.md Confirmations): `ask(target)` opens
 * it, `close()` starts its exit, and the target stays until the exit has run, so the copy
 * never changes while the dialog is still on screen. Spread `props` onto the AlertDialog.
 */
export function useConfirm<T>() {
  const [target, setTarget] = useState<T | null>(null);
  const [open, setOpen] = useState(false);
  return {
    target,
    ask: (t: T) => {
      setTarget(t);
      setOpen(true);
    },
    close: () => setOpen(false),
    props: { open, onOpenChange: (o: boolean) => !o && setOpen(false), onClosed: () => setTarget(null) },
  };
}

/**
 * The element whose activation asked for a confirmation: the last pointer, context-menu or
 * keyboard target. A menu item's menu closes before the confirmation opens, so the menu's
 * trigger stands for the item; a context menu's row (its `contextmenu` target) stays.
 */
let lastActivated: Element | null = null;
function remember(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const menu = target.closest('[role="menu"]');
  if (!menu) {
    lastActivated = target;
    return;
  }
  const trigger =
    (menu.id && document.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`)) ||
    document.querySelector('[aria-haspopup="menu"][aria-expanded="true"]');
  if (trigger) lastActivated = trigger;
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => remember(e.target), true);
  document.addEventListener('contextmenu', (e) => remember(e.target), true);
  document.addEventListener('keydown', () => remember(document.activeElement), true);
}

const onScreen = (el: Element | null | undefined): el is Element => !!el?.isConnected && el.getClientRects().length > 0;

/** Where a confirmation anchors: the last activated element while it is on screen and the screen is not a phone's, else nowhere (the centred dialog). */
function confirmAnchor(): Element | null {
  if (window.matchMedia(PHONE).matches) return null;
  return onScreen(lastActivated) ? lastActivated : null;
}

/**
 * The anchor for a confirmation that opens after a request: read when its control is activated,
 * as the whole sidebar row that control is in (a row's hover Settle leaves the DOM while the row is
 * busy; the row stays), else the control itself, such as a header menu's trigger.
 */
export function rowAnchor(): Element | null {
  return lastActivated?.closest('[data-task-row]') ?? lastActivated;
}

/**
 * Confirmation with the safe action focused first (DESIGN.md Confirmations: initial focus on
 * the least destructive button). It opens beside the control that asked for it, so the pointer
 * has nowhere to travel; on a phone, or when that control has left the screen, it is the
 * centred dialog. The anchor is read once per opening and kept through the exit.
 */
export function AlertDialog(props: Readonly<AlertDialogProps>) {
  const [anchor, setAnchor] = useState<Element | null | undefined>(undefined);
  // The anchor is read as the dialog opens (state adjusted during render, so the first paint is in place).
  const [wasOpen, setWasOpen] = useState(false);
  useBackCloses(props.open, () => props.onOpenChange(false));
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open && props.anchor === undefined) setAnchor(confirmAnchor());
    else if (props.open) setAnchor(!window.matchMedia(PHONE).matches && onScreen(props.anchor) ? props.anchor : null);
  }
  const onClosed = () => {
    setAnchor(undefined);
    props.onClosed?.();
  };
  if (anchor === undefined) return null;
  return anchor ? (
    <AnchoredAlert {...props} anchor={anchor} onClosed={onClosed} />
  ) : (
    <CentredAlert {...props} onClosed={onClosed} />
  );
}

function AnchoredAlert({
  open,
  onOpenChange,
  onClosed,
  title,
  description,
  children,
  className,
  confirmLabel,
  danger = true,
  busy = false,
  disabled = false,
  onConfirm,
  cancelLabel = 'Cancel',
  aside,
  anchor,
}: Readonly<AlertDialogProps & { anchor: Element }>) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <BasePopover.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(o) => !o && onClosed?.()}
      modal="trap-focus"
    >
      <BasePopover.Portal>
        <BasePopover.Positioner
          anchor={anchor}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-55 outline-hidden"
        >
          {/* Modal like the centred one (focus trapped, the page aria-hidden), so it says so. */}
          <BasePopover.Popup
            data-popup=""
            role="alertdialog"
            aria-modal="true"
            initialFocus={cancel}
            className={cn(floatingClass, 'flex w-max max-w-80 flex-col gap-1 p-3 text-ui text-body', className)}
          >
            <BasePopover.Title className="text-ui font-medium text-ink">{title}</BasePopover.Title>
            {description && (
              <BasePopover.Description className="text-caption text-muted">{description}</BasePopover.Description>
            )}
            {children}
            <div className="fade-rule mt-2" aria-hidden="true" />
            <div className="mt-2 flex justify-end gap-2">
              {aside}
              <BasePopover.Close render={<Button size="sm" variant="secondary" ref={cancel} />}>
                {cancelLabel}
              </BasePopover.Close>
              <Button
                size="sm"
                variant={danger ? 'destructive' : 'primary'}
                loading={busy}
                disabled={disabled}
                onClick={onConfirm}
              >
                {confirmLabel}
              </Button>
            </div>
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

function CentredAlert({
  open,
  onOpenChange,
  onClosed,
  title,
  description,
  children,
  className,
  confirmLabel,
  danger = true,
  busy = false,
  disabled = false,
  onConfirm,
  cancelLabel = 'Cancel',
  aside,
}: Readonly<AlertDialogProps>) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <BaseAlertDialog.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(o) => !o && onClosed?.()}>
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Backdrop forceRender className={alertBackdropClass} />
        <BaseAlertDialog.Viewport className={cn(viewportClass, 'z-55')}>
          <BaseAlertDialog.Popup data-popup="" className={cn(popupClass, className)} initialFocus={cancel}>
            <BaseAlertDialog.Title className="text-display-sm text-ink">{title}</BaseAlertDialog.Title>
            {description && (
              <BaseAlertDialog.Description className="mt-2 text-ui text-body">
                {description}
              </BaseAlertDialog.Description>
            )}
            {children}
            <div className="mt-5 flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
              {aside}
              <BaseAlertDialog.Close render={<Button size="lg" variant="secondary" ref={cancel} />}>
                {cancelLabel}
              </BaseAlertDialog.Close>
              <Button
                size="lg"
                variant={danger ? 'destructive' : 'primary'}
                loading={busy}
                disabled={disabled}
                onClick={onConfirm}
              >
                {confirmLabel}
              </Button>
            </div>
          </BaseAlertDialog.Popup>
        </BaseAlertDialog.Viewport>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
  );
}

/** A panel sliding in from one edge: the narrow-layout drawer and the overlay side panels. `onClosed` fires after the exit. */
export function Sheet({
  open,
  onOpenChange,
  onClosed,
  side = 'left',
  label,
  className,
  backdropClassName,
  keepMounted = false,
  children,
  ...props
}: Omit<ComponentProps<typeof BaseDialog.Popup>, 'render'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  side?: 'left' | 'right';
  label: string;
  backdropClassName?: string;
  /** Keep the closed sheet's content in the page, skipped but laid out, so opening it only slides it in. */ keepMounted?: boolean;
}) {
  useBackCloses(open, () => onOpenChange(false));
  // On screen, or on its way out: it counts as an open popup (`popupOpen`) until its exit has run.
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(o) => {
        if (o) return;
        setPresent(false);
        onClosed?.();
      }}
    >
      <BaseDialog.Portal keepMounted={keepMounted}>
        <BaseDialog.Backdrop className={cn(sheetBackdropClass, backdropClassName)} />
        <BaseDialog.Popup
          data-popup={present ? '' : undefined}
          aria-label={label}
          // A kept sheet is never `hidden` (display: none), inert or invisible while closed: showing it again would
          // restyle all of it. Its content is skipped instead (`content-visibility: hidden`: not drawn, focusable or
          // read), which keeps the rendering state it had on screen.
          {...(keepMounted && { hidden: false, 'aria-hidden': !present || undefined })}
          className={cn(
            'fixed inset-y-0 z-45 flex w-drawer max-w-[calc(100vw-44px)] flex-col bg-rail pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-modal outline-hidden transition-transform duration-160 ease-app data-ending-style:duration-120 data-ending-style:ease-exit',
            side === 'left'
              ? 'left-0 pl-[env(safe-area-inset-left)] data-starting-style:-translate-x-full data-ending-style:-translate-x-full starting:-translate-x-full'
              : 'right-0 pr-[env(safe-area-inset-right)] data-starting-style:translate-x-full data-ending-style:translate-x-full starting:translate-x-full',
            keepMounted &&
              !present &&
              cn(
                'shadow-none',
                side === 'left' ? '-translate-x-full' : 'translate-x-full',
                '[content-visibility:hidden]',
              ),
            className,
          )}
          {...props}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
