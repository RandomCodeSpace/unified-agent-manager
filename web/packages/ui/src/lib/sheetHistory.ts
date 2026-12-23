import { useEffect, useEffectEvent } from 'react';

/** Where Back is the way out of a sheet: the phone layout and touch screens (iOS's edge swipe). Desktop dialogs have no entries. */
const TOUCH = '(width < 481px), (pointer: coarse)';

/*
 * Back closes the top sheet or drawer before it leaves the view. Each open sheet has a history entry above the view's,
 * numbered in its state. A sheet closed any other way takes its entry back, so no Back press lands on one that is gone.
 */

/** What closes each open sheet, the top one last. */
const sheets: (() => void)[] = [];
/** A step back of our own is on its way: its popstate is no press of Back. */
let stepping = false;
/** What the view writes to the history once that step has landed. */
let pending: (() => void) | null = null;

const entries = () => (history.state as { sheets?: number } | null)?.sheets ?? 0;

function stepBack(count: number) {
  stepping = true;
  history.go(-count);
}

/** Gives open sheets their entries and takes back the entries of closed ones: after a reload, too, and when Forward lands on one. */
export function settleSheets() {
  if (stepping) return;
  const spent = entries() - sheets.length;
  if (spent > 0) stepBack(spent);
  else for (let n = spent; n < 0; n++) history.pushState({ sheets: entries() + 1 }, '');
}

/** Runs before the view follows a popstate: closes the sheets whose entries the press of Back left. */
export function onSheetsPopstate() {
  if (stepping) {
    stepping = false;
    pending?.();
    pending = null;
  } else for (const close of sheets.slice(entries()).reverse()) close();
  // A sheet that would not close (its work is not saved) gets its entry again.
  window.setTimeout(settleSheets);
}

/** Runs `write`, the view's own change to the history, on the view's entry: past those of the sheets that close with it. */
export function writeView(write: () => void) {
  if (!stepping && !entries()) return write();
  const before = pending;
  pending = () => {
    before?.();
    write();
  };
  if (!stepping) stepBack(entries());
}

/** While `open`, Back calls `onClose` on a phone instead of leaving the view. */
export function useBackCloses(open: boolean, onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open || !window.matchMedia(TOUCH).matches) return;
    const sheet = () => close();
    sheets.push(sheet);
    // After every effect of this render: one sheet that gives way to another keeps the entry.
    queueMicrotask(settleSheets);
    return () => {
      sheets.splice(sheets.indexOf(sheet), 1);
      queueMicrotask(settleSheets);
    };
  }, [open]);
}
