// The sidebar of the page: open or closed, and what this browser remembers of it. Nodaic's `Workspace` draws it: beside
// the content or over it (below 760px), and it closes it for as long as the window is narrow. A phone has none: there Home
// is the list.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { WorkspaceChange } from '@nodaic/ui';
import type { Auth } from '../state';
import { inReach } from './behind';
import { FRAME_DIALOG, popupOpen } from './overlays';
import { readJSON, writeJSON } from './storage';
import type { PageSize } from './usePageSize';

const SIDEBAR_KEY = 'uam.sidebar';
const saved = () => readJSON<boolean>(SIDEBAR_KEY, true);

export function useSidebar({ auth, size: { phone, narrow, over } }: { auth: Auth; size: PageSize }) {
  const [open, setOpen] = useState(() => !narrow && saved());
  // Nodaic does the same, but not while Home has the list in the full width: then there is no sidebar for it to close.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- It must come after what Nodaic says of the same new width.
    setOpen(!narrow && saved());
  }, [narrow]);

  // Focus on the sidebar or the rail moves to the other's toggle, so a keyboard user is never left on a part that is
  // now inert or gone.
  const followFocus = useCallback((next: boolean) => {
    if (!document.activeElement?.closest('nav[aria-label="Threads"], nav[aria-label="Sidebar"]')) return;
    requestAnimationFrame(() => inReach(next ? 'sidebar-hide' : 'sidebar-show')?.focus());
  }, []);

  /** Remembered in a wide window only: in a narrow one the sidebar starts closed. */
  const change = useCallback(
    (next: boolean, reason: WorkspaceChange['reason'] = 'press') => {
      if (reason === 'escape') followFocus(next);
      setOpen(next);
      if (reason !== 'window' && !narrow) writeJSON(SIDEBAR_KEY, next);
    },
    [narrow, followFocus],
  );
  const toggle = useCallback(() => {
    followFocus(!open);
    change(!open);
  }, [change, open, followFocus]);
  /** As another view opens, a sidebar that covers the content closes. */
  const closeSidebar = useCallback(() => {
    if (over) change(false);
  }, [over, change]);

  // Ctrl/Cmd+B. An open menu, dialog or panel over the page keeps the key, a menu in the sidebar too.
  useEffect(() => {
    if (auth !== 'in') return;
    const onKey = (e: KeyboardEvent) => {
      const modifier = navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey;
      if (!modifier || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'b' || e.defaultPrevented) return;
      if (popupOpen() || document.querySelector(`${FRAME_DIALOG}:not(.nd-workspace-sidebar)`)) return;
      e.preventDefault();
      // The start of the head of a view: its way to the list.
      if (phone) inReach('home')?.click();
      else toggle();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [auth, phone, toggle]);

  const toggleActions = useMemo(() => ({ sidebarOpen: open, onToggleSidebar: toggle }), [open, toggle]);
  return { open, change, closeSidebar, toggleActions };
}

export type PageSidebar = ReturnType<typeof useSidebar>;
