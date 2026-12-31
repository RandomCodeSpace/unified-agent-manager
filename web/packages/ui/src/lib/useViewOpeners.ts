// What opens Settings, Routines and the page of a project (the gear, a link to one setting, a project's routines), what
// closes them, and where the focus goes back to then.
import { startTransition, useCallback, useLayoutEffect, useMemo, type RefObject } from 'react';
import type { Project } from '../api';
import { ADD_PROJECT } from './useHashRoute';
import type { PageCode } from './usePageCode';
import { useViewFocus } from './useViewFocus';
import type { SettingsPlace, ViewState } from './useViewState';

export function useViewOpeners({
  view: { settingsOpen, viewOpen, viewShown: viewShownRef, set },
  pushView: pushViewRef,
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
    pushView: pushViewRef,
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
  /**
   * Opens a view. In a transition, like a Thread switch: what is on screen stays until the view (and its code, on the
   * first open) is ready. The drawer closes together with it: its step back in the history, on its own, can arrive after
   * the new address and take the user out of the view again.
   */
  const show = useCallback(
    (put: () => void, opener?: Element | null) => {
      noteOpener(opener);
      startTransition(() => {
        closeSidebar();
        put();
      });
    },
    [noteOpener, closeSidebar],
  );
  const openUsage = useCallback(
    () =>
      show(() => {
        setSettingsOpen(false);
        setRoutinesFor(null);
        setProjectPage(null);
        setUsageOpen(true);
      }),
    [show, setSettingsOpen, setRoutinesFor, setProjectPage, setUsageOpen],
  );
  /** Opens Settings over the workspace, keeping the selected Thread or new Thread draft mounted. */
  const openSettings = useCallback((at: SettingsPlace) => show(() => putSettings(at, true)), [show, putSettings]);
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
    (projectId: string, create = false, opener = document.activeElement) =>
      show(() => putRoutines(projectId, create), opener),
    [show, putRoutines],
  );
  /** The page of a Project, or the one that adds a Project (`ADD_PROJECT`). */
  const showProject = useCallback(
    (page: string, opener = document.activeElement) => show(() => putProject(page), opener),
    [show, putProject],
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
      onSettings: (at?: SettingsPlace) =>
        show(() => putSettings(at ?? { page: '' }, (o) => (at ? true : !o)), searchOpener.current ?? undefined),
      onRoutines: (project: Project) => showRoutines(project.id, false, searchOpener.current ?? undefined),
    }),
    [settingsOpen, show, putSettings, showRoutines, searchOpener],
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
    showProject,
    projectActions,
    viewActions,
  };
}

export type ViewOpeners = ReturnType<typeof useViewOpeners>;
