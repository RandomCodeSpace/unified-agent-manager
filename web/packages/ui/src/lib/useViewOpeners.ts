// What opens Settings, Routines and the page of a project (the gear, a link to one setting, a project's routines), what
// closes them, and where the focus goes back to then.
import { startTransition, useCallback, useLayoutEffect, useMemo, type RefObject } from 'react';
import type { Project } from '../api';
import { ADD_PROJECT } from './useHashRoute';
import type { PageCode } from './usePageCode';
import { useViewFocus } from './useViewFocus';
import type { OpenPage, SettingsPlace, ViewState } from './useViewState';

export function useViewOpeners({
  view: { page: open, viewOpen, viewShown: viewShownRef, set },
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
  const { putPage, toggleSettings, putRoutines, closePage } = set;
  const settingsOpen = open?.kind === 'settings';
  useLayoutEffect(() => {
    viewShownRef.current = viewOpen;
  });
  const { noteOpener: noteView, closeView } = useViewFocus({
    viewOpen,
    viewShown: viewShownRef,
    pushView: pushViewRef,
    closePage,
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
  /** Opens a page over the workspace, keeping the selected Thread or new Thread draft mounted. */
  const showPage = useCallback(
    (page: OpenPage, opener?: Element | null) => show(() => putPage(page), opener),
    [show, putPage],
  );
  const openSettings = useCallback((at: SettingsPlace) => showPage({ kind: 'settings', at }), [showPage]);
  /** Settings at the provider's account; `providers` is the provider with models of the owner whose key is missing. */
  const openAccount = useCallback(
    (name: string) =>
      openSettings(name === 'providers' ? { page: 'models' } : { page: 'accounts', setting: `account-${name}` }),
    [openSettings],
  );
  /** Settings at Models, where the menus' models are shown or hidden. */
  const openModels = useCallback(() => openSettings({ page: 'models' }), [openSettings]);
  /** Settings on `page`, at `setting` when it is given. */
  const openSettingsPage = useCallback(
    (page: string, setting?: string) => openSettings({ page, setting }),
    [openSettings],
  );
  /** Settings at the prices of the tokens. */
  const openPrices = useCallback(() => openSettings({ page: 'models', setting: 'token-prices' }), [openSettings]);
  /** Another page of the open Settings. A step from the list of a phone to a page (`step`) is one that Back takes back. */
  const turnSettings = useCallback(
    (page: string, step = false) => {
      pushViewRef.current = step;
      putPage({ kind: 'settings', at: { page } });
    },
    [pushViewRef, putPage],
  );
  /** Routines in the main pane, one Project's or `all` (like Settings, it keeps the selected Task behind it). */
  const showRoutines = useCallback(
    (projectId: string, create = false, opener?: Element | null) => show(() => putRoutines(projectId, create), opener),
    [show, putRoutines],
  );
  /** The page of a Project, or the one that adds a Project (`ADD_PROJECT`). */
  const showProject = useCallback(
    (project: string, opener?: Element | null) => showPage({ kind: 'project', project }, opener),
    [showPage],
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
        show(() => (at ? putPage({ kind: 'settings', at }) : toggleSettings()), searchOpener.current ?? undefined),
      onRoutines: (project: Project) => showRoutines(project.id, false, searchOpener.current ?? undefined),
    }),
    [settingsOpen, show, putPage, toggleSettings, showRoutines, searchOpener],
  );
  return {
    closeView,
    showPage,
    turnSettings,
    openAccount,
    openModels,
    openSettingsPage,
    openPrices,
    showRoutines,
    showProject,
    projectActions,
    viewActions,
  };
}

export type ViewOpeners = ReturnType<typeof useViewOpeners>;
