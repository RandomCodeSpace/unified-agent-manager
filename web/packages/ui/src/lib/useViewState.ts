// What is open over or in place of the selected thread: Settings and where in it, Routines, the page of a project, one of
// the thread's subagents, or the draft of a new thread. useViewOpeners.ts has what a press does.
import { useCallback, useMemo, useRef, useState, type SetStateAction } from 'react';
import { readJSON } from './storage';
import { USAGE_HASH, hashAgent, hashProject, hashRoutines, hashSettings } from './useHashRoute';
import type { NewTaskDraft } from './useNewTask';

/** Room for the list of the pages of Settings beside the open page. A smaller window shows the list first, then a page. */
export const SETTINGS_WIDE = '(min-width: 821px)';
/** The page of Settings that was open last in this browser. */
export const SETTINGS_PAGE_KEY = 'uam.settingsPage';

/** Where Settings is open. */
export interface SettingsPlace {
  /** The last part of its address, which can be the name of a page from before (SettingsNav.tsx `settingsPlace`); '' for the list on a phone. */
  page: string;
  /** The setting that is shown and gets the focus. */
  setting?: string;
}

/** Without a page, the one that was open last; a phone starts with the list. */
function placeIn({ page, setting }: SettingsPlace): SettingsPlace {
  if (page || !window.matchMedia(SETTINGS_WIDE).matches) return { page, setting };
  const last = readJSON<unknown>(SETTINGS_PAGE_KEY, '');
  return { page: typeof last === 'string' && last ? last : 'features' };
}

export function useViewState() {
  const [settingsOpen, setSettingsOpen] = useState(() => hashSettings() !== null);
  const [settingsAt, setSettingsAt] = useState(() => placeIn({ page: hashSettings() ?? '' }));
  // The subagent open in the Conversation pane of a Thread; it belongs to that Thread, so selecting another leaves it (`agentOf`).
  const [agentView, setAgentView] = useState(() => hashAgent());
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
  const covered = useRef(false);

  const putSettings = useCallback((at: SettingsPlace, open: SetStateAction<boolean>) => {
    setSettingsAt(placeIn(at));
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
    settingsAt,
    usageOpen,
    routinesFor,
    newRoutineRequest,
    projectPage,
    agentView,
    newTask,
    /** Settings, Routines or the page of a project is open; `viewShown` is the same, as of the last commit. */
    viewOpen,
    viewShown,
    /** Whether anything hides the Thread, as of the last commit: one of these, the search or the wrong account. */
    covered,
    set,
  };
}

export type ViewState = ReturnType<typeof useViewState>;

/** The subagent that stands in the place of the conversation of the Thread `id`. */
export const agentOf = ({ agentView }: Pick<ViewState, 'agentView'>, id: string | null) =>
  agentView?.task === id ? agentView.agent : null;
