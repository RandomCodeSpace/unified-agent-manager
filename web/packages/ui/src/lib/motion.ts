import { useSyncExternalStore } from 'react';

// Stored per browser. Explicit preferences, including older "on" and "system" choices, win.
export type Motion = 'minimal' | 'off' | 'on' | 'system';

export const MOTION_KEY = 'uam.motion';

export function defaultMotion(): Motion {
  try {
    return globalThis.matchMedia?.('(pointer: coarse)').matches ? 'system' : 'minimal';
  } catch {
    return 'minimal';
  }
}

/** Unknown preferences use the platform default. */
export function parseMotion(raw: string | null, fallback: Motion = 'minimal'): Motion {
  return raw === 'minimal' || raw === 'off' || raw === 'system' || raw === 'on' ? raw : fallback;
}

export function loadMotion(): Motion {
  try {
    return parseMotion(localStorage.getItem(MOTION_KEY), defaultMotion());
  } catch {
    return defaultMotion();
  }
}

// Long tasks already exceed a 30 fps frame budget. Resume after a quiet second.
// Browsers without the Long Tasks API keep just the inexpensive foreground mark.
let stopObserving: (() => void) | undefined;

export function stopMotionObserver(): void {
  stopObserving?.();
  stopObserving = undefined;
}

/** What Nodaic does for each choice (`data-nd-motion` on `html`). Without a value it follows the system. */
const ND_MOTION: Record<Motion, 'steps' | 'none' | 'full' | undefined> = {
  minimal: 'steps',
  off: 'none',
  on: 'full',
  system: undefined,
};

/** The choice that the page follows, and who hears of a change. */
let shown: Motion | undefined;
const watchers = new Set<() => void>();
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => void watchers.delete(changed);
};

/**
 * What `data-nd-marks` says on a mark that stands in many places, as the ring of a Thread in the list. With "Minimal", the
 * default, only the live line moves, so a remote desktop or a computer without a graphics card does not draw the others
 * again and again.
 */
export const useStillMarks = () =>
  useSyncExternalStore(watch, () => (shown === 'minimal' ? ('still' as const) : undefined));

export function applyMotion(motion: Motion): void {
  stopMotionObserver();
  shown = motion;
  for (const changed of watchers) changed();
  const root = document.documentElement;
  const show = (value = ND_MOTION[motion]) => {
    if (value) root.dataset.ndMotion = value;
    else delete root.dataset.ndMotion;
  };
  if (motion === 'minimal' && globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
    let resume: number | undefined;
    // A task that starts just after the change is the restyle the change caused, not new work.
    let changed = -Infinity;
    const observer = new PerformanceObserver((list) => {
      if (list.getEntries().every((task) => task.startTime >= changed && task.startTime < changed + 50)) return;
      if (resume === undefined) {
        show('none');
        changed = performance.now();
      }
      window.clearTimeout(resume);
      resume = window.setTimeout(() => {
        resume = undefined;
        show();
        changed = performance.now();
      }, 1000);
    });
    observer.observe({ type: 'longtask' });
    stopObserving = () => {
      observer.disconnect();
      window.clearTimeout(resume);
    };
  }
  show();
}

/** Stores the choice and applies it at once; storage that refuses still changes this page. */
export function saveMotion(motion: Motion): void {
  try {
    localStorage.setItem(MOTION_KEY, motion);
  } catch {
    // Private mode or a full quota: the page still follows the choice until it reloads.
  }
  applyMotion(motion);
}

/** Set once Settings → Motion has been on screen; the reduced-motion dot never comes back after that. */
export const MOTION_NOTICED_KEY = 'uam.motion.noticed';

/** What the one-time Settings dot says. */
export const MOTION_NOTICE = 'Your system asks for reduced motion; Motion can match it';

/**
 * Whether Settings → Motion carries its one-time dot: the OS asks for reduced motion, Motion is Always on, and the
 * page has not been seen since.
 */
export function motionNoticeDue(): boolean {
  try {
    return (
      loadMotion() === 'on' &&
      !localStorage.getItem(MOTION_NOTICED_KEY) &&
      !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

export function markMotionNoticed(): void {
  try {
    localStorage.setItem(MOTION_NOTICED_KEY, '1');
  } catch {
    // Storage refused: the dot shows again on the next visit, which is harmless.
  }
}
