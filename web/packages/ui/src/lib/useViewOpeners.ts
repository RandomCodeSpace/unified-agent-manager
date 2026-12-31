// What opens Settings, Routines and the page of a project (the gear, a link to one setting, a project's routines), what
// closes them, and where the focus goes back to then.
import { startTransition, useCallback, useLayoutEffect, useMemo, type RefObject } from 'react';
import type { Project } from '../api';
import type { SettingsPage } from '../components/SettingsNav';
import { ADD_PROJECT } from './useHashRoute';
import type { PageCode } from './usePageCode';
import { useViewFocus } from './useViewFocus';
import type { ViewState } from './useViewState';

export function useViewOpeners({
  view: { settingsOpen, viewOpen, viewShown: viewShownRef, set },
  pushView,
  code: { views, dropDialogs },
  closeSidebar,
  searchOpener,
}: {
  view: ViewState;
  /** Set by a move between views (see useHashRoute). */
  pushView: RefObject<boolean>;
  code: PageCode;
  closeSidebar: () => void;
  /** The control that opened the search, whose place the search has by the time one of its rows is chosen. */
  searchOpener: RefObject<Element | null>;
}) {
  const { setUsageOpen, setSettingsOpen, setRoutinesFor, setProjectPage, putSettings, putRoutines, putProject } = set;
  useLayoutEffect(() => {
    viewShownRef.current = viewOpen;
  });
  const { noteOpener: noteView, closeView } = useViewFocus({
    viewOpen,
    viewShown: viewShownRef,
    pushView,
    setUsageOpen,
    setSettingsOpen,
    setRoutinesFor,
    setProjectPage,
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
      setProjectPage(null);
      setUsageOpen(true);
    });
  }, [noteOpener, closeSidebar, setSettingsOpen, setRoutinesFor, setProjectPage, setUsageOpen]);
  /** Open Settings over the workspace, keeping the selected Thread or new Thread draft mounted. */
  const showSettings = useCallback(() => {
    noteOpener();
    closeSidebar();
    // In a transition, like a Thread switch: what is on screen stays until the view (and its code, on the first open) is ready.
    startTransition(() => putSettings({}, true));
  }, [noteOpener, closeSidebar, putSettings]);
  /** Settings on the provider's account section, its title focused. */
  const openAccount = useCallback(
    (name: string) => {
      noteOpener();
      closeSidebar();
      startTransition(() => putSettings({ account: name }, true));
    },
    [noteOpener, closeSidebar, putSettings],
  );
  /** Settings on Models, where the menus' models are shown or hidden. */
  const openModels = useCallback(() => {
    noteOpener();
    closeSidebar();
    startTransition(() => putSettings({ models: true }, true));
  }, [noteOpener, closeSidebar, putSettings]);
  /** Settings on `page`, at `setting` when it is given. */
  const openSettingsPage = (page: SettingsPage, setting?: string) => {
    noteOpener();
    closeSidebar();
    startTransition(() => putSettings({ page: { page, setting } }, true));
  };
  /** Routines in the main pane, one Project's or `all` (like Settings, it keeps the selected Task behind it). */
  const showRoutines = useCallback(
    (projectId: string, create = false, opener = document.activeElement) => {
      noteOpener(opener);
      closeSidebar();
      startTransition(() => putRoutines(projectId, create));
    },
    [noteOpener, closeSidebar, putRoutines],
  );
  /** The page of a Project, or the one that adds a Project (`ADD_PROJECT`). */
  const showProject = useCallback(
    (page: string, opener = document.activeElement) => {
      noteOpener(opener);
      closeSidebar();
      startTransition(() => putProject(page));
    },
    [noteOpener, closeSidebar, putProject],
  );
  const projectActions = useMemo(
    () => ({
      showProject,
      onAddProject: () => showProject(ADD_PROJECT),
      onEditProject: (project: Project) => showProject(project.id, searchOpener.current ?? undefined),
    }),
    [showProject, searchOpener],
  );
  /** The sidebar's own: its gear opens and closes Settings, its search opens them at what it found. */
  const viewActions = useMemo(
    () => ({
      settingsOpen,
      onSettings: (target?: 'token-prices' | { page: SettingsPage; setting?: string }) => {
        noteOpener(searchOpener.current ?? undefined);
        const page = typeof target === 'object' ? target : undefined;
        // Close the drawer and enter Settings together. Otherwise Back from the drawer
        // can arrive after the new address and take the user out of Settings again.
        startTransition(() => {
          closeSidebar();
          putSettings({ tokenPrices: target === 'token-prices', page }, (o) => (target ? true : !o));
        });
      },
      onRoutines: (project: Project) => showRoutines(project.id, false, searchOpener.current ?? undefined),
    }),
    [settingsOpen, noteOpener, closeSidebar, putSettings, showRoutines, searchOpener],
  );
  return {
    closeView,
    openUsage,
    showSettings,
    openAccount,
    openModels,
    openSettingsPage,
    showRoutines,
    showProject,
    projectActions,
    viewActions,
  };
}

export type ViewOpeners = ReturnType<typeof useViewOpeners>;
