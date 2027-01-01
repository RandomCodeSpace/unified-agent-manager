import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

/** How long a request that just appeared takes no answer: a key or a press already on its way was meant for something else. */
export const ARRIVAL_GUARD_MS = 600;

const typing = (target: EventTarget) => target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement;

/**
 * A capture-phase key handler (key down and key up) for the element holding a request: for ARRIVAL_GUARD_MS after
 * `id` appears or changes, and after its thread comes to the screen, it swallows Enter, and Space outside a text field,
 * so a key already on its way cannot answer a request nobody has read. Its `form` says so (`data-arrived`), and takes no
 * press meanwhile. `data-arrived-at` keeps when it came (lib/pressGuard).
 */
export function useArrivalGuard(id: string | null, form: RefObject<HTMLFormElement | null>) {
  const at = useRef(-Infinity);
  useLayoutEffect(() => {
    at.current = id ? performance.now() : -Infinity;
    const box = form.current;
    if (!id || !box) return;
    box.toggleAttribute('data-arrived', true);
    box.setAttribute('data-arrived-at', String(at.current));
    const read = setTimeout(() => box.toggleAttribute('data-arrived', false), ARRIVAL_GUARD_MS);
    return () => {
      clearTimeout(read);
      box.toggleAttribute('data-arrived', false);
    };
  }, [id, form]);
  return useCallback((e: KeyboardEvent) => {
    if (performance.now() - at.current >= ARRIVAL_GUARD_MS) return;
    if (e.key === 'Enter' || (e.key === ' ' && !typing(e.target))) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);
}
