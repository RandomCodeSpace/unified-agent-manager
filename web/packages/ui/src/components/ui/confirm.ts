import { useState } from 'react';
import { useLeave } from '../../lib/visit';

/**
 * What a confirmation (Nodaic's `ConfirmDialog`) needs from UAM: the target it asks about, and the control that asked.
 * Nodaic hangs it at that control, and puts it in the middle of the window on a phone or when the control cannot be seen.
 */

/**
 * The element whose activation asked for a confirmation: the last pointer, context-menu or keyboard target. A menu
 * closes before the action of its item runs, so the menu's button (`data-nd-menu`) stands for the item; the row of a
 * context menu (`data-nd-area`), which has no such button, stays.
 */
let lastActivated: Element | null = null;

function remember(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const item = target.closest('[role="menu"]');
  const next = item ? document.querySelector('[data-nd-menu][aria-expanded="true"]') : target;
  if (next) lastActivated = next;
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => remember(e.target), true);
  document.addEventListener('contextmenu', (e) => remember(e.target), true);
  document.addEventListener('keydown', () => remember(document.activeElement), true);
}

/**
 * The anchor for a confirmation that opens after a request: read when its control is activated,
 * as the whole sidebar row that control is in (a row's hover Settle leaves the DOM while the row is
 * busy; the row stays), else the control itself, such as a header menu's button.
 */
export function rowAnchor(): Element | null {
  // A row's box holds its button and, beside it, its small ones.
  return lastActivated?.closest('li') ?? lastActivated;
}

/** The press that `anchor` stands for, or the last one, was in a row of a list. */
export const inRow = (anchor: Element | null = lastActivated) => !!anchor?.closest('.nd-items');

/** The anchor of a confirmation without `useConfirm`: read as it opens, and kept through the exit. */
export function useOpenAnchor(open: boolean): Element | null {
  const [was, setWas] = useState(false);
  const [anchor, setAnchor] = useState<Element | null>(null);
  if (open !== was) {
    setWas(open);
    if (open) setAnchor(lastActivated);
  }
  return anchor;
}

/**
 * The state of one confirmation over a target (DESIGN.md Confirmations): `ask(target)` opens
 * it, `close()` starts its exit, and the target stays until the exit has run, so the copy
 * never changes while the dialog is still on screen. Spread `props` onto the `ConfirmDialog`.
 */
export function useConfirm<T>() {
  const [target, setTarget] = useState<T | null>(null);
  const [anchor, setAnchor] = useState<Element | null>(null);
  const [open, setOpen] = useState(false);
  useLeave(() => {
    if (target === null) return;
    setOpen(false);
    setTarget(null);
  });
  return {
    target,
    ask: (t: T) => {
      setTarget(t);
      setAnchor(lastActivated);
      setOpen(true);
    },
    close: () => setOpen(false),
    props: {
      open,
      anchor,
      onOpenChange: (o: boolean) => {
        if (!o) setOpen(false);
      },
      onClosed: () => setTarget(null),
    },
  };
}
