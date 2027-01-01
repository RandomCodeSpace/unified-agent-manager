// A second click that was meant for the first button does nothing. After "Allow once", "Settle" or "Revert" the page draws
// again, and another button can stand where the pressed one was: a double click then allows, settles or reverts what
// nobody looked at. So a control that comes under a pointer at rest right after a click takes no click for a moment.

/** Longer than the pause of a double click and of a second click by a person who saw no answer yet. */
const QUIET_MS = 700;
/** How long after a click the browser can still be too busy to tell what came under the pointer. */
const BUSY_MS = 3 * QUIET_MS;
/** The pointer rests while it stays this near to the last click, in px: what systems allow for a double click. */
const NEAR = 5;
/** A finger does not come down on the same point again. */
const NEAR_TOUCH = 24;

/** Who scrolls or types after a click has seen the new page: the next click is a new one. */
const OTHER_ACTS = ['wheel', 'keydown', 'input'] as const;

const CONTROL =
  'button, a[href], input, select, summary, label, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="radio"], [role="tab"], [role="option"], [role^="menuitem"], [role="treeitem"]';

const controlOf = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target.closest(CONTROL) : null;

/**
 * When a control came: the buttons of a request take no pointer at first (lib/arrivalGuard), so the browser tells of them
 * only later. Both times together would be longer than a person waits.
 */
function cameAt(control: Element | null, after: number): number {
  const at = Number(control?.closest<HTMLElement>('[data-arrived-at]')?.dataset.arrivedAt ?? Number.NaN);
  return at > after ? at : Number.POSITIVE_INFINITY;
}

interface Press {
  control: Element;
  x: number;
  y: number;
  /** A finger rests nowhere: only the time since its press counts. */
  touch: boolean;
  at: number;
  /** What stands under the pointer now, and since when. */
  under: Element | null;
  since: number;
}

/** Guards all controls of the page. Returns how to stop. */
export function guardPresses(): () => void {
  let last: Press | undefined;
  /** The click that just came did nothing. */
  let stopped = false;

  const far = (e: MouseEvent, press: Press) =>
    Math.hypot(e.clientX - press.x, e.clientY - press.y) > (press.touch ? NEAR_TOUCH : NEAR);

  // The browser tells what came under a pointer that did not move, also when the page needed long to change.
  const over = (e: MouseEvent) => {
    if (!last || last.touch) return;
    if (far(e, last)) return forget();
    const under = controlOf(e.target);
    if (under === last.under) return;
    // The first control that comes starts the time. One that is only drawn again in its place does not start it once more.
    if (!last.under || last.under === last.control) last.since = Math.min(e.timeStamp, cameAt(under, last.at));
    last.under = under;
  };
  function forget() {
    last = undefined;
    document.removeEventListener('mouseover', over, true);
    for (const other of OTHER_ACTS) document.removeEventListener(other, forget, true);
  }

  const click = (e: MouseEvent) => {
    stopped = false;
    // The keyboard, a screen reader and a script press a control that they name, not a place.
    if (!e.detail || (!e.clientX && !e.clientY)) return;
    const control = controlOf(e.target);
    // A click on nothing, for example where the row just went: what comes there next is guarded still.
    if (!control) return;
    // A slow page: the click is here before the word that this control came.
    if (last && e.timeStamp - last.at < BUSY_MS) over(e);
    if (
      last &&
      control !== last.control &&
      !far(e, last) &&
      e.timeStamp - last.since < QUIET_MS &&
      // Two controls beside each other: the first one still stands where it was pressed.
      controlOf(document.elementFromPoint(last.x, last.y)) !== last.control
    ) {
      stopped = true;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    forget();
    const touch = (e as PointerEvent).pointerType === 'touch';
    const at = e.timeStamp;
    last = { control, x: e.clientX, y: e.clientY, touch, at, under: control, since: at };
    document.addEventListener('mouseover', over, true);
    for (const other of OTHER_ACTS) document.addEventListener(other, forget, { capture: true, passive: true });
  };

  /** Its second click did nothing, so the double click does nothing: on a choice it would answer. */
  const doubled = (e: MouseEvent) => stopped && e.stopImmediatePropagation();

  // On the window, so before each handler of the page.
  window.addEventListener('click', click, true);
  window.addEventListener('dblclick', doubled, true);
  return () => {
    forget();
    window.removeEventListener('click', click, true);
    window.removeEventListener('dblclick', doubled, true);
  };
}
