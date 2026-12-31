/**
 * A box for parts that move from one place of the page to another, or out of it for a while, and what puts it there.
 * With `focus`, what has the focus in it has it at its new place too.
 */
export function movable({ focus = false } = {}) {
  const host = Object.assign(document.createElement('div'), { className: 'contents' });
  // A browser sets a box that leaves the page to its start, so the place in it is kept as it scrolls.
  const scrolled = new Map<Element, number>();
  const keep = ({ target }: Event) => target instanceof Element && scrolled.set(target, target.scrollTop);
  host.addEventListener('scroll', keep, { capture: true, passive: true });
  let focused: HTMLElement | null = null;
  if (focus) {
    host.addEventListener('focusin', ({ target }) => (focused = target as HTMLElement));
    // A box on its way loses it too, and is at its new place before this runs.
    host.addEventListener('focusout', () =>
      queueMicrotask(() => host.contains(document.activeElement) || (focused = null)),
    );
  }
  const place = (at: HTMLElement | null) => {
    // Where it is already, it stays: moving it would lay out all of it again.
    if (!at || host.parentNode === at) return;
    at.append(host);
    for (const [box, top] of scrolled)
      if (host.contains(box)) box.scrollTop = top;
      else scrolled.delete(box);
    if (focused?.isConnected && document.activeElement === document.body) focused.focus({ preventScroll: true });
  };
  return { host, place };
}
export type Movable = ReturnType<typeof movable>;
