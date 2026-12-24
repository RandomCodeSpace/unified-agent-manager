// What opens Settings and Routines (the gear, a link to one setting, a project's routines), what closes them, and where
// the focus goes back to then.
import {
  startTransition,
  useCallback,
  useLayoutEffect,
  useMemo,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { Project } from '../api';
import type { SettingsPage } from '../components/SettingsNav';
import type { PageCode } from './usePageCode';
import { useViewFocus } from './useViewFocus';
import type { ViewState } from './useViewState';

export function useViewOpeners({
  view: { settingsOpen, viewOpen, viewShown: viewShownRef, set },
  pushView,
  code: { views, dropDialogs },
  setDrawerOpen,
  sidebarOpener,
}: {
  view: ViewState;
  /** Set by a move between views (see useHashRoute). */
  pushView: RefObject<boolean>;
  code: PageCode;
  setDrawerOpen: Dispatch<SetStateAction<boolean>>;
  /** The control that opened the New palette or the search, which is gone by the time one of their rows is chosen. */
  sidebarOpener: RefObject<Element | null>;
}) {
  const { setSettingsOpen, setRoutinesFor, putSettings, putRoutines } = set;
  useLayoutEffect(() => {
    viewShownRef.current = viewOpen;
  });
  const { noteOpener: noteView, closeView } = useViewFocus({
    viewOpen,
    viewShown: viewShownRef,
    pushView,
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
  /** Open Settings over the workspace, keeping the selected Thread or new Thread draft mounted. */
  const showSettings = useCallback(() => {
    noteOpener();
    setDrawerOpen(false);
    // In a transition, like a Thread switch: what is on screen stays until the view (and its code, on the first open) is ready.
    startTransition(() => putSettings({}, true));
  }, [noteOpener, setDrawerOpen, putSettings]);
  /** Settings on the provider's account section, its title focused. */
  const openAccount = useCallback(
    (name: string) => {
      noteOpener();
      setDrawerOpen(false);
      startTransition(() => putSettings({ account: name }, true));
    },
    [noteOpener, setDrawerOpen, putSettings],
  );
  /** Settings on Models, where the menus' models are shown or hidden. */
  const openModels = useCallback(() => {
    noteOpener();
    setDrawerOpen(false);
    startTransition(() => putSettings({ models: true }, true));
  }, [noteOpener, setDrawerOpen, putSettings]);
  /** Settings on `page`, at `setting` when it is given. */
  const openSettingsPage = (page: SettingsPage, setting?: string) => {
    noteOpener();
    setDrawerOpen(false);
    startTransition(() => putSettings({ page: { page, setting } }, true));
  };
  /** Routines in the main pane, one Project's or `all` (like Settings, it keeps the selected Task behind it). */
  const showRoutines = useCallback(
    (projectId: string, create = false, opener = document.activeElement) => {
      noteOpener(opener);
      setDrawerOpen(false);
      startTransition(() => putRoutines(projectId, create));
    },
    [noteOpener, setDrawerOpen, putRoutines],
  );
  /** The sidebar's own: its gear opens and closes Settings, its search opens them at what it found. */
  const viewActions = useMemo(
    () => ({
      settingsOpen,
      onSettings: (target?: 'token-prices' | { page: SettingsPage; setting?: string }) => {
        noteOpener();
        setDrawerOpen(false);
        const page = typeof target === 'object' ? target : undefined;
        startTransition(() =>
          putSettings({ tokenPrices: target === 'token-prices', page }, (o) => (target ? true : !o)),
        );
      },
      onRoutines: (project: Project) => showRoutines(project.id, false, sidebarOpener.current),
    }),
    [settingsOpen, noteOpener, setDrawerOpen, putSettings, showRoutines, sidebarOpener],
  );
  return { closeView, showSettings, openAccount, openModels, openSettingsPage, showRoutines, viewActions };
}

export type ViewOpeners = ReturnType<typeof useViewOpeners>;
