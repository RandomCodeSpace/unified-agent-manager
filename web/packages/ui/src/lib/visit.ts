// A thread that left the screen stays ready behind the others (components/ThreadPanes.tsx) and comes back as it was. Its
// effects end as it leaves and begin again as it comes back.
import { createContext, useContext, useEffect, useEffectEvent, useRef } from 'react';

/** Counts how often the thread around a part came on screen: what has to start anew with a visit starts with a new number. */
export const Visit = createContext(0);
export const useVisit = () => useContext(Visit);

/**
 * Calls `leave` as the thread leaves the screen: what was open for this visit only closes, and is not open at the next
 * one. It sets state only where something is open: each change draws the thread that nobody sees.
 */
export function useLeave(leave: () => unknown) {
  const left = useEffectEvent(leave);
  useEffect(() => () => void left(), []);
}

/** An effect that acts once for each new `cause`, and not again for the same one as the thread comes back. */
export function useOnce<T>(cause: T, act: (cause: T & {}) => void | (() => void)) {
  const done = useRef<T>(undefined);
  const run = useEffectEvent(act);
  useEffect(() => {
    if (cause === undefined || cause === null || done.current === cause) return;
    done.current = cause;
    return run(cause);
  }, [cause]);
}
