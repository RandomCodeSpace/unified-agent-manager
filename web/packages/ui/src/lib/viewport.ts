/** Keyboard taller than this (CSS px) counts as open; smaller differences are browser chrome. */
const KEYBOARD_MIN = 100;

/** One passive listener covers nested panes and portals. The browser owns scrolling and dragging. */
export function trackScrollThumbs() {
  if (!globalThis.CSS?.supports?.('selector(::-webkit-scrollbar)')) return;
  const timers = new Map<HTMLElement, number>();
  const update = (target: HTMLElement) => {
    const height = target.clientHeight;
    const content = target.scrollHeight;
    const range = content - height;
    if (range <= 0) return;
    // The native thumb already moves. Correct the mark's position within it
    // in 2px steps (at most 1px off), skipping updates at its 28px minimum.
    const travel = Math.max(0, Math.round((height * height) / content) - 28);
    const steps = Math.ceil(travel / 2);
    const progress = Math.max(0, Math.min(1, target.scrollTop / range));
    const position = steps ? `${(Math.round(progress * steps) / steps) * 100}%` : '0%';
    if (target.style.getPropertyValue('--scroll-thumb-y') !== position) {
      target.style.setProperty('--scroll-thumb-y', position);
    }
    if (!timers.has(target)) target.dataset.scrollActive = '';
    window.clearTimeout(timers.get(target));
    timers.set(
      target,
      window.setTimeout(() => {
        delete target.dataset.scrollActive;
        timers.delete(target);
      }, 600),
    );
  };
  // Scroll events can outnumber frames, and the reads above force layout: read each target once per frame.
  const pending = new Set<HTMLElement>();
  let frame = 0;
  const flush = () => {
    frame = 0;
    for (const target of pending) update(target);
    pending.clear();
  };
  const scroll = ({ target }: Event) => {
    if (!(target instanceof HTMLElement)) return;
    pending.add(target);
    frame ||= requestAnimationFrame(flush);
  };
  document.addEventListener('scroll', scroll, { capture: true, passive: true });
  return () => {
    document.removeEventListener('scroll', scroll, true);
    cancelAnimationFrame(frame);
    pending.clear();
    for (const [target, timer] of timers) {
      window.clearTimeout(timer);
      delete target.dataset.scrollActive;
    }
  };
}

/**
 * Keeps the app shell on the visible part of the page. Mobile browsers (iOS WebKit always,
 * Chrome by default) open the on-screen keyboard over the page without resizing it or `dvh`,
 * then pan or scroll the page by their own guess, which can leave the composer far above the
 * keyboard. Here the shell takes the visual viewport's height (`--app-height`) and its top in
 * the page (`--app-top`, the window's scroll included), fixed overlays stand on the keyboard
 * (`--app-bottom`, the room it covers at the foot of the layout viewport), and `data-keyboard`
 * on <html> marks an open keyboard, which covers the bottom safe area. Once the keyboard closes,
 * the page (which never scrolls by itself) goes back to its top: iOS can leave it scrolled, the
 * header under the status bar and a gap under the composer. While pinch-zoomed nothing is
 * touched, so zooming still magnifies and pans.
 */
export function trackViewport(win: Window = window): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const root = win.document.documentElement;
  const sync = () => {
    if (Math.abs(vv.scale - 1) > 0.01) return;
    if (win.innerHeight - vv.height > KEYBOARD_MIN) {
      root.style.setProperty('--app-height', `${vv.height}px`);
      root.style.setProperty('--app-top', `${vv.pageTop}px`);
      root.style.setProperty('--app-bottom', `${Math.max(0, win.innerHeight - vv.height - vv.offsetTop)}px`);
      root.dataset.keyboard = '';
      return;
    }
    root.style.removeProperty('--app-height');
    root.style.removeProperty('--app-top');
    root.style.removeProperty('--app-bottom');
    delete root.dataset.keyboard;
    if (win.scrollY !== 0 || win.scrollX !== 0) win.scrollTo(0, 0);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  win.addEventListener('scroll', sync);
  sync();
  return () => {
    vv.removeEventListener('resize', sync);
    vv.removeEventListener('scroll', sync);
    win.removeEventListener('scroll', sync);
  };
}
