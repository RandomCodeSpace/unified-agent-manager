import { useLayoutEffect, useRef, useState } from 'react';

type Handler = (...args: never[]) => unknown;

/**
 * Functions that keep their identity across renders and call the latest of `handlers`, so a memoized child can skip
 * a keystroke's render without calling a stale closure. The set of names is fixed at the first render.
 */
export function useStableHandlers<T extends Record<string, Handler>>(handlers: T): T {
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  const [stable] = useState(() => {
    const out: Record<string, Handler> = {};
    for (const name of Object.keys(handlers)) out[name] = (...args: never[]) => latest.current[name](...args);
    return out as T;
  });
  return stable;
}
