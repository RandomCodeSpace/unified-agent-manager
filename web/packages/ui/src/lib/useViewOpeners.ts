// What opens Settings and Routines (the gear, a link to one setting, a project's routines), what closes them, and where
// the focus goes back to then.
import { startTransition, useCallback, useLayoutEffect, useMemo, type RefObject } from 'react';
import type { Project } from '../api';
import type { PageCode } from './usePageCode';
import { useViewFocus } from './useViewFocus';
import type { SettingsPlace, ViewState } from './useViewState';

export function useViewOpeners({
  view: { settingsOpen, viewOpen, viewShown: viewShownRef, set },
  pushView: pushViewRef,
  code: { views, dropDialogs },
  closeSidebar,
  sidebarOpener,
}: {
  view: ViewState;
  /** Set by a move between views (see useHashRoute). */
  pushView: RefObject<boolean>;
  code: PageCode;
  closeSidebar: () => void;
  /** The control that opened the New palette or the search, which is gone by the time one of their rows is chosen. */
  sidebarOpener: RefObject<Element | null>;
}) {
  const { setUsageOpen, setSettingsOpen, setRoutinesFor, putSettings, putRoutines } = set;
  useLayoutEffect(() => {
    viewShownRef.current = viewOpen;
  });
  const { noteOpener: noteView, closeView } = useViewFocus({
    viewOpen,
    viewShown: viewShownRef,
    pushView: pushViewRef,
    setUsageOpen,
    setSettingsOpen,
    setRoutinesFor,
  });
  // The view itself may come later, with its own code: a dialog that waits is dropped at the press.
  const noteOpener = useCallback(
    (el?: Element | null) => {
      if (!views) dropDialogs();
      noteView(el);
    },
    [views, dropDialogs, noteView],
  );
  const openUsage = useCallback(() => {
    noteOpener();
    closeSidebar();
    startTransition(() => {
      setSettingsOpen(false);
      setRoutinesFor(null);
      setUsageOpen(true);
    });
  }, [noteOpener, closeSidebar, setSettingsOpen, setRoutinesFor, setUsageOpen]);
  /** Opens Settings over the workspace, keeping the selected Thread or new Thread draft mounted. */
  const openSettings = useCallback(
    (at: SettingsPlace) => {
      noteOpener();
      closeSidebar();
      // In a transition, like a Thread switch: what is on screen stays until the view (and its code, on the first open) is ready.
      startTransition(() => putSettings(at, true));
    },
    [noteOpener, closeSidebar, putSettings],
  );
  const showSettings = useCallback((page: string) => openSettings({ page }), [openSettings]);
  /** Settings at the provider's account; `providers` is the provider with models of the owner whose key is missing. */
  const openAccount = useCallback(
    (name: string) =>
      openSettings(name === 'providers' ? { page: 'models' } : { page: 'accounts', setting: `account-${name}` }),
    [openSettings],
  );
  /** Settings at Models, where the menus' models are shown or hidden. */
  const openModels = useCallback(() => openSettings({ page: 'models' }), [openSettings]);
  /** Settings on `page`, at `setting` when it is given. */
  const openSettingsPage = (page: string, setting?: string) => openSettings({ page, setting });
  /** Another page of the open Settings. A step from the list of a phone to a page (`step`) is one that Back takes back. */
  const turnSettings = useCallback(
    (page: string, step = false) => {
      pushViewRef.current = step;
      putSettings({ page }, true);
    },
    [pushViewRef, putSettings],
  );
  /** Routines in the main pane, one Project's or `all` (like Settings, it keeps the selected Task behind it). */
  const showRoutines = useCallback(
    (projectId: string, create = false, opener = document.activeElement) => {
      noteOpener(opener);
      closeSidebar();
      startTransition(() => putRoutines(projectId, create));
    },
    [noteOpener, closeSidebar, putRoutines],
  );
  /** The sidebar's own: its gear opens and closes Settings, its search opens them at what it found. */
  const viewActions = useMemo(
    () => ({
      settingsOpen,
      onSettings: (at?: SettingsPlace) => {
        noteOpener();
        // Close the drawer and enter Settings together. Otherwise Back from the drawer
        // can arrive after the new address and take the user out of Settings again.
        startTransition(() => {
          closeSidebar();
          putSettings(at ?? { page: '' }, (o) => (at ? true : !o));
        });
      },
      onRoutines: (project: Project) => showRoutines(project.id, false, sidebarOpener.current),
    }),
    [settingsOpen, noteOpener, closeSidebar, putSettings, showRoutines, sidebarOpener],
  );
  return {
    closeView,
    openUsage,
    showSettings,
    turnSettings,
    openAccount,
    openModels,
    openSettingsPage,
    showRoutines,
    viewActions,
  };
}

export type ViewOpeners = ReturnType<typeof useViewOpeners>;
