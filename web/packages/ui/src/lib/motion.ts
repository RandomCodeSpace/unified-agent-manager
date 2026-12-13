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

export function applyMotion(motion: Motion): void {
  stopMotionObserver();
  if (motion === 'minimal' && globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
    const root = document.documentElement;
    let resume: number | undefined;
    // A task that starts just after the flag changes is the restyle the change caused, not new work.
    let changed = -Infinity;
    const observer = new PerformanceObserver((list) => {
      if (list.getEntries().every((task) => task.startTime >= changed && task.startTime < changed + 50)) return;
      if (root.dataset.motionBusy === undefined) {
        root.dataset.motionBusy = '';
        changed = performance.now();
      }
      window.clearTimeout(resume);
      resume = window.setTimeout(() => {
        delete root.dataset.motionBusy;
        changed = performance.now();
      }, 1000);
    });
    observer.observe({ type: 'longtask' });
    stopObserving = () => {
      observer.disconnect();
      window.clearTimeout(resume);
      delete root.dataset.motionBusy;
    };
  }
  if (motion !== 'on') document.documentElement.dataset.motion = motion;
  else delete document.documentElement.dataset.motion;
  // index.css turns transitions off under these two: menus and dialogs need not ask the browser for animations
  // (a style flush) before they open or close.
  (globalThis as { BASE_UI_ANIMATIONS_DISABLED?: boolean }).BASE_UI_ANIMATIONS_DISABLED =
    motion === 'minimal' || motion === 'off';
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
