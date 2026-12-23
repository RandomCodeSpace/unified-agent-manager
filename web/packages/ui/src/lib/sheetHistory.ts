import { useEffect, useEffectEvent } from 'react';

/** Where Back is the way out of a sheet: the phone layout and touch screens (iOS's edge swipe). Desktop dialogs have no entries. */
const TOUCH = '(width < 481px), (pointer: coarse)';

/*
 * Back closes the top sheet or drawer before it leaves the view. Each open sheet has a history entry above the view's,
 * numbered in its state. A sheet closed any other way takes its entry back, so no Back press lands on one that is gone.
 */

/** What closes each open sheet, the top one last. */
const sheets: (() => void)[] = [];
/** Set while a step back of our own is on its way, whose popstate is no press of Back: the timer that ends the wait for one that never comes. */
let step: number | undefined;
/** A step lands within a few frames; past this many ms it does not. */
const STEP_MS = 1000;
/** What the view writes to the history once no entry of a sheet is above its own. */
let pending: (() => void) | null = null;

const entries = () => (history.state as { sheets?: number } | null)?.sheets ?? 0;

function stepBack(count: number) {
  // A duplicated or restored tab can have a sheet's state with no entry before it: the state is corrected where it is.
  const left = entries() - count;
  const stay = () => {
    history.replaceState(left ? { sheets: left } : null, '');
    landed();
  };
  if (history.length <= count) return stay();
  step = window.setTimeout(() => {
    stay();
    settleSheets();
  }, STEP_MS);
  history.go(-count);
}

/** After a step: what waits for the view's entry is written there, once the entries of all sheets are gone. */
function landed() {
  window.clearTimeout(step);
  step = undefined;
  if (!pending) return;
  if (entries()) return stepBack(entries());
  const write = pending;
  pending = null;
  write();
}

/** Gives open sheets their entries and takes back the entries of closed ones: after a reload, too, and when Forward lands on one. */
export function settleSheets() {
  if (step !== undefined) return;
  const spent = entries() - sheets.length;
  if (spent > 0) stepBack(spent);
  else for (let n = spent; n < 0; n++) history.pushState({ sheets: entries() + 1 }, '');
}

/**
 * Runs before the view follows a popstate: closes the sheets whose entries the press of Back left. False while the view
 * has yet to write its own change: the address is still that of the view before, and not to be followed.
 */
export function onSheetsPopstate(): boolean {
  if (step !== undefined) landed();
  else for (const close of sheets.slice(entries()).reverse()) close();
  // A sheet that would not close (its work is not saved) gets its entry again.
  window.setTimeout(settleSheets);
  return !pending;
}

/** Runs `write`, the view's own change to the history, on the view's entry: past those of the sheets that close with it. */
export function writeView(write: () => void) {
  const waits = step !== undefined;
  if (!waits && !entries()) return write();
  const before = pending;
  pending = () => {
    before?.();
    write();
  };
  if (!waits) stepBack(entries());
}

/** Gives a sheet its entry; the result takes it back. */
function hold(close: () => void) {
  sheets.push(close);
  // After every effect of this render: one sheet that gives way to another keeps the entry.
  queueMicrotask(settleSheets);
  return () => {
    sheets.splice(sheets.indexOf(close), 1);
    queueMicrotask(settleSheets);
  };
}

/** While `open`, Back calls `onClose` on a phone instead of leaving the view. */
export function useBackCloses(open: boolean, onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const media = window.matchMedia(TOUCH);
    let release: (() => void) | undefined;
    // A window can become a phone's, or stop being one, while the sheet is open.
    const follow = () => {
      release?.();
      release = media.matches ? hold(() => close()) : undefined;
    };
    follow();
    media.addEventListener('change', follow);
    return () => {
      media.removeEventListener('change', follow);
      release?.();
    };
  }, [open]);
}
