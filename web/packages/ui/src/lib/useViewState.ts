// What is open over or in place of the selected thread: one page (Settings and where in it, Usage, Routines, the page of a
// project), one of the thread's subagents, or the draft of a new thread. useViewOpeners.ts has what a press does.
import { useCallback, useMemo, useRef, useState } from 'react';
import { same } from '../state/same';
import { readJSON } from './storage';
import { hashAgent, hashPage } from './useHashRoute';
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

/** A page over the Thread, the draft of a new Thread or Home, which stays as it is behind it. */
export type OpenPage =
  | { kind: 'settings'; at: SettingsPlace }
  | { kind: 'usage' }
  | {
      kind: 'routines';
      /** The Project's id, or ALL_ROUTINES. */
      project: string;
      /** Another number for each press that asks for a new routine; 0 for none. */
      request: number;
    }
  | {
      kind: 'project';
      /** The Project's id, or ADD_PROJECT. */
      project: string;
    };

/** The Project that the page is of, or what stands for none (ALL_ROUTINES, ADD_PROJECT). */
export const projectOf = (page: OpenPage | null) => (page && 'project' in page ? page.project : null);

const placed = (page: OpenPage | null): OpenPage | null =>
  page?.kind === 'settings' ? { ...page, at: placeIn(page.at) } : page;

export function useViewState() {
  const [page, setPage] = useState(() => placed(hashPage()));
  // The next two are beside the page: each stays behind it and shows again as it closes.
  // The subagent open in the Conversation pane of a Thread; it belongs to that Thread, so selecting another leaves it (`agentOf`).
  const [agentView, setAgentView] = useState(() => hashAgent());
  // New task opens a draft for a Project on its defaults; nothing exists on the service until its first Send.
  // `tick` refocuses its composer when New task is chosen again.
  const [newTask, setNewTask] = useState<NewTaskDraft | null>(null);
  // A page over the selected Task: the owner is not looking at it, as if the browser's page were hidden.
  const viewOpen = !!page;
  const viewShown = useRef(false);
  const covered = useRef(false);
  const requests = useRef(0);

  const putPage = useCallback((next: OpenPage) => {
    const to = placed(next);
    // Settings that open once more at the same place show the setting again; the others have nothing new to draw.
    setPage((now) => (to?.kind === 'settings' ? to : same(now, to)));
  }, []);
  const toggleSettings = useCallback(() => {
    const open = placed({ kind: 'settings', at: { page: '' } });
    setPage((now) => (now?.kind === 'settings' ? null : open));
  }, []);
  const putRoutines = useCallback(
    (project: string, create: boolean) =>
      putPage({ kind: 'routines', project, request: create ? ++requests.current : 0 }),
    [putPage],
  );
  /** The open Routines turn to another Project, or to ALL_ROUTINES. */
  const turnRoutines = useCallback(
    (project: string) => setPage((now) => (now?.kind === 'routines' ? same(now, { ...now, project }) : now)),
    [],
  );
  /** Closes `gone`, and not a page that opened meanwhile. */
  const dropPage = useCallback((gone: OpenPage | null) => setPage((now) => (now === gone ? null : now)), []);
  const closePage = useCallback(() => setPage(null), []);
  /** Everything here gives way to the Thread `id`, or to Home. */
  const leaveFor = useCallback((id: string | null) => {
    // Another Thread leaves the subagent for good: coming back shows the Thread. A click on its own row keeps it.
    setAgentView((view) => (view?.task === id ? view : null));
    setPage(null);
    setNewTask(null);
  }, []);
  const set = useMemo(
    () => ({
      setAgentView,
      setNewTask,
      putPage,
      toggleSettings,
      putRoutines,
      turnRoutines,
      dropPage,
      closePage,
      leaveFor,
    }),
    [putPage, toggleSettings, putRoutines, turnRoutines, dropPage, closePage, leaveFor],
  );
  return {
    page,
    agentView,
    newTask,
    /** A page is open; `viewShown` is the same, as of the last commit. */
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
