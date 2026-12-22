import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from 'react';

/** How long a request that just appeared ignores Enter and Space: a key already on its way was meant for something else. */
export const ARRIVAL_GUARD_MS = 600;

const typing = (target: EventTarget) => target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;

/**
 * A capture-phase key handler (key down and key up) for the element holding a request: for ARRIVAL_GUARD_MS after
 * `id` appears or changes it swallows Enter, and Space outside a text field, so a key already on its way cannot
 * answer a request nobody has read. `over` narrows it to an arrival that took the place of something (the
 * composer's draft, or another request); a card, which is new on screen, guards every time.
 */
export function useArrivalGuard(id: string | null, over = true) {
  const at = useRef(-Infinity);
  const wasOver = useRef(over);
  const before = useRef<string | null>(null);
  // Declared first: on the commit that brings the request, it still reads what was there before it.
  useLayoutEffect(() => {
    const replaced = before.current !== null && before.current !== id;
    at.current = id && (wasOver.current || replaced) ? performance.now() : -Infinity;
    before.current = id;
  }, [id]);
  useLayoutEffect(() => {
    wasOver.current = over;
  });
  return useCallback((e: KeyboardEvent) => {
    if (performance.now() - at.current >= ARRIVAL_GUARD_MS) return;
    if (e.key === 'Enter' || (e.key === ' ' && !typing(e.target))) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);
}
