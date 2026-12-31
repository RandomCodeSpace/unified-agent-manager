// Stored per browser. Nothing moves unless the owner chooses it: without a graphics card each step costs a picture, also
// while nobody looks. "On" moves only Nodaic's spinner, in steps, three times a second, and only in view.
export type Motion = 'on' | 'off' | 'system';

export const MOTION_KEY = 'uam.motion';

export const DEFAULT_MOTION: Motion = 'off';

/** Anything else uses the default, also "minimal" from before the one spinner. */
export const parseMotion = (raw: string | null): Motion =>
  raw === 'off' || raw === 'system' || raw === 'on' ? raw : DEFAULT_MOTION;

export function loadMotion(): Motion {
  try {
    return parseMotion(localStorage.getItem(MOTION_KEY));
  } catch {
    return DEFAULT_MOTION;
  }
}

/** What Nodaic does for each choice (`data-nd-motion` on `html`). Without a value it follows the system. */
const ND_MOTION: Record<Motion, 'none' | 'full' | undefined> = { on: 'full', off: 'none', system: undefined };

export function applyMotion(motion: Motion): void {
  const root = document.documentElement;
  const value = ND_MOTION[motion];
  if (value) root.dataset.ndMotion = value;
  else delete root.dataset.ndMotion;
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
 * Whether Settings → Motion carries its one-time dot: the OS asks for reduced motion, "On" was chosen, and the page has
 * not been seen since.
 */
export function motionNoticeDue(): boolean {
  try {
    return (
      localStorage.getItem(MOTION_KEY) === 'on' &&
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
