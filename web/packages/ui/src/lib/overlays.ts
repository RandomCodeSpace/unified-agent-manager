import { startTransition } from 'react';

/** The Thread's actions menu in its header: where the focus goes when what opened a panel is gone. */
export const THREAD_ACTIONS = 'thread-actions';

/** Whether it is in a panel beside the Thread. As they close, what is in one of them, in front or behind another, can take no focus. */
export const inPanels = (el: Element | null) => !!el?.closest('[data-panels]');

/** An open popup: UAM's own are marked `data-popup`, Nodaic's `data-nd-popup` (a Nodaic tooltip has no mark). */
export const POPUP = '[data-popup], [data-nd-popup]';
/** A part of the frame that lies over the page as a dialog: the sidebar on a phone, a panel in a narrow window. */
export const FRAME_DIALOG = '.nd-workspace [aria-modal="true"]';
/** What owns the keyboard: a menu, dialog or other popup, and a part of the frame that lies over the page (the sidebar, a panel). An open tooltip (`data-popup="tooltip"`, with no role) does not. */
export const KEYS_POPUP = `[data-popup]:not([data-popup="tooltip"]), [data-nd-popup], ${FRAME_DIALOG}, .nd-workspace [data-place="over"][data-open]`;
/** True while a popup (menu, dialog, tooltip) is open; app-level Esc handlers stand back. */
export const popupOpen = () => !!document.querySelector(POPUP);
export const keysTaken = () => !!document.querySelector(KEYS_POPUP);

/** Typing anywhere (Settings forms, a subagent follow-up) counts as unsent work, like a composer draft. */
export function editing(): boolean {
  const el = document.activeElement;
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable ||
      el.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit])'))
  );
}

/** Task streams render concurrently, without snapshot animations. Open overlays keep their immediate updates. */
export function sessionsUpdate(update: () => void) {
  if (keysTaken()) return update();
  startTransition(update);
}
