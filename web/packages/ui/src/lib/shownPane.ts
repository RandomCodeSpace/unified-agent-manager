// Which pane is on screen: Home, a new thread, a thread (its own page or, for a moment, the one before it), the loading
// skeleton, or the page that says why there is none. components/app/MainPane.tsx draws it.
import type { SessionDetail } from '../api';
import type { usePaneLoad } from '../components/Panes';
import type { State } from '../state';
import { ALL_ROUTINES } from './useHashRoute';
import type { PageCode } from './usePageCode';
import type { ViewState } from './useViewState';

export type PaneKind = 'blocked' | 'new' | 'thread' | 'gone' | 'failed' | 'loading' | 'home';

export function shownPane({
  state,
  load: { mountedId, held, lateLoad },
  view: { settingsOpen, routinesFor, newTask },
  mismatched,
  code: { views, viewsFailed },
}: {
  state: State;
  load: ReturnType<typeof usePaneLoad>;
  view: ViewState;
  /** The provider signed in as another account: every view but Settings gives way to that. */
  mismatched: object | null;
  /** The code of a Thread: here, or its load failed. */
  code: PageCode;
}) {
  const selected = state.sessions.find((s) => s.id === state.selectedId) ?? null;
  // A cached selected task stays visible through a slow refresh. An unrelated previous task yields to the skeleton after the quiet period.
  let shown: SessionDetail | null = null;
  if (state.detail && selected && state.detail.id === mountedId) shown = state.detail;
  else if (state.selectedId && selected && (state.previousCached || !lateLoad)) shown = state.previous ?? held.detail;
  const stale = !settingsOpen && !mismatched && !routinesFor && !newTask && !!shown && shown !== state.detail;
  // A question that is not on screen yet may ask for a password: nothing typed before it shows is taken, or kept.
  const asks = selected?.state === 'awaiting_answer';
  const own = shown?.id === state.selectedId && (!asks || shown?.state === 'awaiting_answer');
  const draftProject = newTask ? state.projects.find((p) => p.id === newTask.projectId) : undefined;
  // A removed Project, or a `#routines=` link to none, lands on the usual view.
  const routinesKnown = routinesFor === ALL_ROUTINES || state.projects.some((p) => p.id === routinesFor);
  const routinesShown = !!routinesFor && !settingsOpen && state.loaded && routinesKnown;

  let kind: PaneKind = 'home';
  if (mismatched) kind = 'blocked';
  else if (newTask && draftProject && views) kind = 'new';
  else if (shown && views) kind = 'thread';
  else if (state.selectedId && state.snapshotSeq >= 0 && !selected) kind = 'gone';
  else if (viewsFailed && (state.selectedId || draftProject)) kind = 'failed';
  // The Task's detail, its code or the first snapshot is on its way: a skeleton, never the placeholder that says there is nothing.
  else if (state.selectedId || draftProject || !state.loaded) kind = 'loading';
  // Settings, or Routines unless the block stands, lie over the pane.
  const covered = settingsOpen || (routinesShown && !mismatched);
  return {
    kind,
    selected,
    shown,
    stale,
    asks,
    own,
    draftProject,
    /** Routines of a Project that is gone. */
    routinesLost: !!routinesFor && state.loaded && !routinesKnown,
    routinesShown,
    covered,
    /** The pane waits on the stream. Settings, routines and a new Task do not; the skeleton's own loading line is its one ring. */
    streamed: (kind === 'thread' || kind === 'gone' || kind === 'home') && !settingsOpen && !routinesShown && !newTask,
    /** A Thread, with nothing over it. */
    threadOpen: kind === 'thread' && !covered,
  };
}

export type ShownPane = ReturnType<typeof shownPane>;
