// What is open over or in place of the selected thread: Settings and where in it, Routines, the page of a project, one of
// the thread's subagents, or the draft of a new thread. useViewOpeners.ts has what a press does.
import { useCallback, useMemo, useRef, useState, type SetStateAction } from 'react';
import type { SettingsPage } from '../components/SettingsNav';
import { SETTINGS_HASH, USAGE_HASH, hashAgent, hashProject, hashRoutines } from './useHashRoute';
import type { NewTaskDraft } from './useNewTask';

/** Where Settings opens; nothing named is its usual page. */
interface SettingsPlace {
  tokenPrices?: boolean;
  account?: string;
  models?: boolean;
  page?: { page: SettingsPage; setting?: string };
}

export function useViewState() {
  const [settingsOpen, setSettingsOpen] = useState(() => window.location.hash === SETTINGS_HASH);
  // The subagent open in the Conversation pane of a Thread; it belongs to that Thread, so selecting another leaves it (`agentOf`).
  const [agentView, setAgentView] = useState(() => hashAgent());
  const [tokenPricesRequest, setTokenPricesRequest] = useState(0);
  // The provider whose account Settings opens on (the blocked app's Open Settings), or null.
  const [accountFocus, setAccountFocus] = useState<string | null>(null);
  // Settings opens on Models (the model menu's Manage), else on its usual page.
  const [modelsFocus, setModelsFocus] = useState(false);
  // Settings opens on this page (the full disk line's link), at a setting the search found, or null.
  const [pageFocus, setPageFocus] = useState<{ page: SettingsPage; setting?: string } | null>(null);
  const [usageOpen, setUsageOpen] = useState(() => window.location.hash === USAGE_HASH);
  const [routinesFor, setRoutinesFor] = useState<string | null>(() => hashRoutines());
  const [newRoutineRequest, setNewRoutineRequest] = useState(0);
  // The Project whose page is open, or ADD_PROJECT.
  const [projectPage, setProjectPage] = useState<string | null>(() => hashProject());
  // New task opens a draft for a Project on its defaults; nothing exists on the service until its first Send.
  // `tick` refocuses its composer when New task is chosen again.
  const [newTask, setNewTask] = useState<NewTaskDraft | null>(null);
  // One of these over the selected Task: the owner is not looking at it, as if the page were hidden.
  const viewOpen = settingsOpen || usageOpen || !!routinesFor || !!projectPage;
  const viewShown = useRef(false);

  const putSettings = useCallback((at: SettingsPlace, open: SetStateAction<boolean>) => {
    setTokenPricesRequest((request) => (at.tokenPrices ? request + 1 : 0));
    setAccountFocus(at.account ?? null);
    setModelsFocus(!!at.models);
    setPageFocus(at.page ?? null);
    setSettingsOpen(open);
    setUsageOpen(false);
    setRoutinesFor(null);
    setProjectPage(null);
  }, []);
  const putRoutines = useCallback((projectId: string, create: boolean) => {
    setUsageOpen(false);
    setRoutinesFor(projectId);
    setNewRoutineRequest((request) => (create ? request + 1 : 0));
    setSettingsOpen(false);
    setProjectPage(null);
  }, []);
  const putProject = useCallback((page: string) => {
    setProjectPage(page);
    setSettingsOpen(false);
    setUsageOpen(false);
    setRoutinesFor(null);
  }, []);
  /** Everything here gives way to the Thread `id`, or to Home. */
  const leaveFor = useCallback((id: string | null) => {
    // Another Thread leaves the subagent for good: coming back shows the Thread. A click on its own row keeps it.
    setAgentView((view) => (view?.task === id ? view : null));
    setSettingsOpen(false);
    setUsageOpen(false);
    setRoutinesFor(null);
    setProjectPage(null);
    setNewTask(null);
  }, []);
  const set = useMemo(
    () => ({
      setSettingsOpen,
      setUsageOpen,
      setRoutinesFor,
      setProjectPage,
      setAgentView,
      setNewTask,
      putSettings,
      putRoutines,
      putProject,
      leaveFor,
    }),
    [putSettings, putRoutines, putProject, leaveFor],
  );
  return {
    settingsOpen,
    usageOpen,
    settingsAt: { tokenPricesRequest, accountFocus, modelsFocus, pageFocus },
    routinesFor,
    newRoutineRequest,
    projectPage,
    agentView,
    newTask,
    /** Settings, Routines or the page of a project is open; `viewShown` is the same, as of the last commit. */
    viewOpen,
    viewShown,
    set,
  };
}

export type ViewState = ReturnType<typeof useViewState>;

/** The subagent that stands in the place of the conversation of the Thread `id`. */
export const agentOf = ({ agentView }: Pick<ViewState, 'agentView'>, id: string | null) =>
  agentView?.task === id ? agentView.agent : null;
