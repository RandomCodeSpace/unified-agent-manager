// The sidebar of the page: open or closed, and what this browser remembers of it. Nodaic's `Workspace` draws it: beside
// the content, over it (below 760px) or as the drawer of a phone, and it closes it for as long as the window is narrow.
import { startTransition, useCallback, useEffect, useMemo, useState } from 'react';
import type { WorkspaceChange } from '@nodaic/ui';
import type { Auth } from '../state';
import { FRAME_DIALOG, popupOpen } from './overlays';
import { readJSON, writeJSON } from './storage';
import type { PageSize } from './usePageSize';

const SIDEBAR_KEY = 'uam.sidebar';
const saved = () => readJSON<boolean>(SIDEBAR_KEY, true);

export function useSidebar({
  auth,
  size: { phone, narrow, over },
  emptyWorkspace,
  loaded,
}: {
  auth: Auth;
  size: PageSize;
  /** No thread yet: Home alone shows. */
  emptyWorkspace: boolean;
  loaded: boolean;
}) {
  const [sidebar, setSidebar] = useState(() => ({ emptyWorkspace, open: saved() }));
  // Closed only as the workspace becomes empty: a press after that counts. The choice of before comes back with a thread.
  if (sidebar.emptyWorkspace !== emptyWorkspace)
    setSidebar({ emptyWorkspace, open: !emptyWorkspace && !narrow && saved() });
  const { open } = sidebar;

  // On a phone the list of threads mounts in the closed drawer once the first snapshot is in and the page is idle, in
  // parts: the first opening then only shows it, as later ones do.
  const [kept, setKept] = useState(!phone);
  if (!phone && !kept) setKept(true);
  useEffect(() => {
    if (kept || !loaded) return;
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1000));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => startTransition(() => setKept(true)));
    return () => cancel(handle);
  }, [kept, loaded]);

  // Focus on the sidebar or the rail moves to the other's toggle, so a keyboard user is never left on a part that is
  // now inert or gone. The phone's drawer takes and gives back the focus itself.
  const followFocus = useCallback(
    (next: boolean) => {
      if (phone || !document.activeElement?.closest('nav[aria-label="Threads"], nav[aria-label="Sidebar"]')) return;
      requestAnimationFrame(() => document.getElementById(next ? 'sidebar-hide' : 'sidebar-show')?.focus());
    },
    [phone],
  );

  /** Remembered in a wide window only: in a narrow one the sidebar starts closed. */
  const change = useCallback(
    (next: boolean, reason: WorkspaceChange['reason'] = 'press') => {
      if (reason === 'escape') followFocus(next);
      if (next && reason !== 'window') setKept(true);
      setSidebar((current) => (current.open === next ? current : { ...current, open: next }));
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
    if (over || phone) change(false);
  }, [over, phone, change]);

  // Ctrl/Cmd+B. An open menu, dialog or panel over the page keeps the key, a menu in the sidebar too.
  useEffect(() => {
    if (auth !== 'in') return;
    const onKey = (e: KeyboardEvent) => {
      const modifier = navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey;
      if (!modifier || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'b' || e.defaultPrevented) return;
      if (popupOpen() || document.querySelector(`${FRAME_DIALOG}:not(.nd-workspace-sidebar)`)) return;
      e.preventDefault();
      toggle();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [auth, toggle]);

  const toggleActions = useMemo(() => ({ sidebarOpen: open, onToggleSidebar: toggle }), [open, toggle]);
  return { open, covers: open && (over || phone), kept, change, closeSidebar, toggleActions };
}

export type PageSidebar = ReturnType<typeof useSidebar>;
