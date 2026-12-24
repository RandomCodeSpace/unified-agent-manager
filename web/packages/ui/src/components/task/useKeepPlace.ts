// The conversation keeps the reader's place when its width changes: the work column or a panel opens or closes.

import { useEffect } from 'react';

/** How long a scroll rests before the place is read: reading it for each picture took a fifth of a slow machine's time. */
const REST_MS = 100;

/** The first item in view stays where it was. A view pinned to the bottom stays there (useTaskHistory). */
export function useKeepPlace(scrollerRef: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let anchor: { node: Element; offset: number } | null = null;
    let width = el.clientWidth;
    /** Where the view was when the place was read. */
    let at = 0;
    let rest = 0;
    const pinned = () => el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    const pick = () => {
      window.clearTimeout(rest);
      anchor = null;
      at = el.scrollTop;
      // At the bottom nothing is measured: the view stays there, and a streaming reply scrolls it on every line.
      if (pinned()) return;
      const view = el.getBoundingClientRect();
      for (const node of el.querySelectorAll('[data-history-anchor], [data-history-items], [id^="item-"]')) {
        const r = node.getBoundingClientRect();
        if (!r.height || r.bottom <= view.top) continue;
        if (r.top < view.bottom) anchor = { node, offset: r.top - view.top };
        break;
      }
    };
    const onScroll = () => {
      // The view's own move after a new width comes as a scroll too: the place just read stays, for the next width of a drag.
      if (el.scrollTop === at) return;
      anchor = null;
      window.clearTimeout(rest);
      rest = window.setTimeout(pick, REST_MS);
    };
    pick();
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (anchor?.node.isConnected)
        el.scrollTop += anchor.node.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
      pick();
    });
    observer.observe(el);
    return () => {
      window.clearTimeout(rest);
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [scrollerRef]);
}
