// Which pane is on screen: Home, a new thread, a thread (its own page or, for a moment, the one before it), the loading
// skeleton, or the page that says why there is none. components/app/MainPane.tsx draws it.
import { createContext, useContext } from 'react';
import { readOnly, type Meta, type SessionDetail } from '../api';
import type { Connection, State } from '../state';
import { usePage } from './page';
import { ADD_PROJECT, ALL_ROUTINES } from './useHashRoute';
import type { ViewState } from './useViewState';

export type PaneKind = 'blocked' | 'new' | 'thread' | 'gone' | 'failed' | 'loading' | 'home';

/** What the pane shows besides the state of the page: what the owner opened, and the waits that last (Panes.tsx PaneView). */
export interface PaneView extends Pick<ViewState, 'settingsOpen' | 'routinesFor' | 'projectPage' | 'newTask'> {
  usageOpen?: boolean;
  /** The search has the page (components/Home.tsx). */
  searchOpen: boolean;
  /** The provider signed in as another account: every view but Settings gives way to that. */
  mismatched: Meta['providers'][number] | null;
  /** The code of a Thread: here, or its load failed. */
  codeHere: boolean;
  codeFailed: boolean;
  /** The selected Thread is not here yet, and that has lasted. */
  lateLoad: boolean;
  /** The stream opens, and that has lasted. */
  loading: boolean;
  /** As the page tells it: a short loss is not told. */
  connection: Connection;
}

export const PaneContext = createContext<PaneView>({
  settingsOpen: false,
  routinesFor: null,
  projectPage: null,
  newTask: null,
  searchOpen: false,
  mismatched: null,
  codeHere: true,
  codeFailed: false,
  lateLoad: false,
  loading: false,
  connection: 'connected',
});

export function shownPane(
  state: State,
  {
    settingsOpen,
    usageOpen,
    routinesFor,
    projectPage,
    newTask,
    searchOpen,
    mismatched,
    codeHere,
    codeFailed,
    lateLoad,
  }: PaneView,
) {
  const selected = state.sessions.find((s) => s.id === state.selectedId) ?? null;
  // A cached selected task stays visible through a slow refresh. An unrelated previous task yields to the skeleton after the quiet period.
  let shown: SessionDetail | null = null;
  if (selected && state.detail) shown = state.detail;
  else if (selected && (state.previousCached || !lateLoad)) shown = state.previous ?? state.held;
  const stale =
    !settingsOpen &&
    !usageOpen &&
    !mismatched &&
    !routinesFor &&
    !projectPage &&
    !newTask &&
    !!shown &&
    shown !== state.detail;
  // A question that is not on screen yet may ask for a password: nothing typed before it shows is taken, or kept.
  const asks = selected?.state === 'awaiting_answer';
  const own = shown?.id === state.selectedId && (!asks || shown?.state === 'awaiting_answer');
  const draftProject = newTask ? state.projects.find((p) => p.id === newTask.projectId) : undefined;
  // A removed Project, or a `#routines=` link to none, lands on the usual view.
  const routinesKnown = routinesFor === ALL_ROUTINES || state.projects.some((p) => p.id === routinesFor);
  const routinesShown = !!routinesFor && !settingsOpen && state.loaded && routinesKnown;
  const projectKnown = projectPage === ADD_PROJECT || state.projects.some((p) => p.id === projectPage);
  const projectShown = !!projectPage && !settingsOpen && !routinesFor && state.loaded && projectKnown;

  let kind: PaneKind = 'home';
  if (mismatched) kind = 'blocked';
  else if (newTask && draftProject && codeHere) kind = 'new';
  else if (shown && codeHere) kind = 'thread';
  else if (state.selectedId && state.snapshotSeq >= 0 && !selected) kind = 'gone';
  else if (codeFailed && (state.selectedId || draftProject)) kind = 'failed';
  // The Task's detail, its code or the first snapshot is on its way: a skeleton, never the placeholder that says there is nothing.
  else if (state.selectedId || draftProject || !state.loaded) kind = 'loading';
  // Settings, or Routines, Usage or the page of a Project unless the block stands, lie over the pane.
  const under = settingsOpen || ((routinesShown || !!usageOpen || projectShown) && !mismatched);
  /** Home, also while the threads are on their way, and for a thread that is gone. */
  const home =
    !under && !draftProject && (kind === 'gone' || (!state.selectedId && (kind === 'home' || kind === 'loading')));
  const covered = under || searchOpen;
  /** A Thread, with nothing over it. */
  const threadOpen = kind === 'thread' && !covered;
  const early = selected && !covered && !newTask && !mismatched && !asks && !(threadOpen && own) && !readOnly(selected);
  return {
    kind,
    shown,
    stale,
    own,
    draftProject,
    /** Routines of a Project that is gone. */
    routinesLost: !!routinesFor && state.loaded && !routinesKnown,
    routinesShown,
    /** The page of a Project that is gone. */
    projectLost: !!projectPage && state.loaded && !projectKnown,
    projectShown,
    /** Routines, Usage or the page of a Project. */
    pageShown: under && !settingsOpen,
    /** Settings or another page lies over the pane. */
    under,
    covered,
    home,
    /** The list of threads has the full width of the page: on Home, and for a search. */
    listShown: home || searchOpen,
    /** The pane waits on the stream. Settings, routines, the page of a Project and a new Task do not; Home has its own words for it. */
    streamed: kind === 'thread' && !covered && !newTask,
    threadOpen,
    /** The selected Thread while it has no message box on the screen: what is typed for it goes to its draft. */
    early: early ? selected.id : null,
    /** The last copy of the selected Thread shows while the present one comes. */
    refreshing: stale && state.previousCached,
  };
}

export type ShownPane = ReturnType<typeof shownPane>;

/** One fact of the pane, as `usePage` reads one of the state. */
export function usePane<T>(pick: (pane: ShownPane) => T): T {
  const view = useContext(PaneContext);
  return usePage((state) => pick(shownPane(state, view)));
}
