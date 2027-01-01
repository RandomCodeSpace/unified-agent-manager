// What stays in the page behind another view: a thread under Settings, the list beside a thread behind Home, and Home
// behind a thread. The browser shows nothing of it and lets no pointer, no key and no screen reader into it, but keeps
// its styles and its places, so that it comes back without work.

import type { FocusEvent, HTMLAttributes } from 'react';

/**
 * The styles of a box that can be behind another view. The box itself can lie over that view: the clip takes it out of
 * the way of the pointer. Older browsers hide it, with some more work.
 */
export const BEHIND =
  'data-behind:[clip-path:inset(50%)] data-behind:[content-visibility:hidden] not-supports-[content-visibility:hidden]:data-behind:invisible';

/** An attribute, not a class and not `inert`: with these the browser computes the styles of all that is inside again. */
export const behind = (yes: boolean) =>
  ({ 'data-behind': yes ? '' : undefined, 'aria-hidden': yes || undefined }) as HTMLAttributes<HTMLElement>;

/**
 * For a box that is covered for a short time only, as the view below a search: the browser keeps its picture too, and has
 * nothing to draw as it comes back. What covers it keeps the pointer out, and `keepOut` the focus.
 */
export const below = (yes: boolean) =>
  ({ 'data-below': yes ? '' : undefined, 'aria-hidden': yes || undefined }) as HTMLAttributes<HTMLElement>;

/** Nobody can reach it now: it is behind another view, or in a part that takes no input. */
export const isBehind = (part: Element) => !!part.closest('[inert], [data-behind], [data-below]');

/** The focus that a key or a script brings into a covered box goes back to where it was above it, or to `first`. */
export function keepOut({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>, first: string) {
  const above = relatedTarget instanceof HTMLElement && currentTarget.parentElement?.contains(relatedTarget);
  const back = above && !isBehind(relatedTarget) ? relatedTarget : inReach(first);
  back?.focus({ preventScroll: true });
}

/** The control with this id that can be used now: the list beside a thread and the one of Home have the same ids. */
export const inReach = (id: string) =>
  [...document.querySelectorAll<HTMLElement>(`#${CSS.escape(id)}`)].find((el) => !isBehind(el));

/**
 * Takes the focus out of a box that went behind another view: WebKit would leave it there, and the keys go on to it.
 * After the frame, for at once it would cost a layout. What comes to the front has mostly taken it by then.
 */
export function leaveFocus(box: HTMLElement | null) {
  requestAnimationFrame(() =>
    setTimeout(() => {
      const focus = document.activeElement;
      if (focus instanceof HTMLElement && box?.contains(focus) && isBehind(box)) focus.blur();
    }),
  );
}
