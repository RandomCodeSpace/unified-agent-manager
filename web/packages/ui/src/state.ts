// What the page knows (`State`), and by name each event that changes it: `reducer` lists the events of the page itself,
// `update` and `threadUpdate` the frames that the service streams. Each calls one function in state/, which does it.

import type {
  AccountUsage,
  DiskLow,
  HistoryPage,
  Doing,
  ModelCalls,
  NextRun,
  Interaction,
  Item,
  Project,
  SessionDetail,
  SessionSummary,
  Settings,
  SnapshotData,
  ThreadData,
  SubagentDetail,
  SubagentPage,
  UpdateData,
} from './api';
import { NO_VERSIONS } from './state/bodies.ts';
import { DEFAULT_SETTINGS, connectionChanged, snapshotArrived } from './state/connection.ts';
import type { KeptThread } from './lib/recentTasks.ts';
import type { HeldFrame } from './state/heldFrames.ts';
import { historyCancelled, historyFailed, historyLatest, historyLoaded, historyLoading } from './state/historyPages.ts';
import { removeProject, removeSession, sessionFrame, upsertProject, upsertSession } from './state/lists.ts';
import { upsert } from './state/items.ts';
import {
  agentFailed,
  agentLoaded,
  agentLoading,
  agentUnloaded,
  subagentOutputFrame,
  subagentsOlder,
  withAgentFrame,
} from './state/subagents.ts';
import { sameEntries } from './state/same.ts';
import { textRun } from './state/textRuns.ts';
import {
  detailLoaded,
  historyFrame,
  interactionFrame,
  threadArrived,
  threadSelected,
  upsertEvicting,
  upsertInteraction,
  withFacts,
} from './state/thread.ts';
import { deltaFrame, itemFrame, itemsTrimmedFrame, toolOutputFrame } from './state/transcript.ts';

export type Connection = 'connecting' | 'connected' | 'reconnecting' | 'offline';
/** Whether this browser is signed in to the service: unknown until its first answer. */
export type Auth = 'checking' | 'in' | 'out';
// Older servers omit `required`; treat absent as true.
export const loggedIn = (r: { authenticated: boolean; required?: boolean }) => r.authenticated || r.required === false;

/** A subagent transcript, present once its block was expanded. Live frames with that agent_id land here. */
export interface AgentTranscript {
  loading: boolean;
  /** Events through this sequence are already included in the fetched transcript and metadata. */
  snapshotSeq: number;
  error?: string;
  items: Item[];
  buffered: HeldFrame[];
  bufferedChars: number;
}

export interface HistoryRequest {
  before: string;
  direction?: 'older' | 'newer';
  loading: boolean;
  error?: string;
  buffered: HeldFrame[];
  bufferedChars: number;
}

export interface State {
  /** Whether a snapshot has arrived at least once: until then the Projects and Tasks are unknown, not absent (loading, never the empty state). */
  loaded: boolean;
  projects: Project[];
  sessions: SessionSummary[];
  selectedId: string | null;
  /** Detail of the selected session, from the latest snapshot; null until it arrives. */
  detail: SessionDetail | null;
  /** Frozen presentation while detail loads: the selected task's cached page, or the previous task. */
  previous: SessionDetail | null;
  /** A cache hit can remain visible through a slow refresh; it never confirms detail or permits actions. */
  previousCached: boolean;
  /** What the pane shows until the chosen thread has come: `previous` as it was at the choice, also when that is dropped before. */
  held: SessionDetail | null;
  /** When the owner last had the selected thread on screen, before this visit: "Since you left" counts from it. */
  since: string | undefined;
  /** How often the selected thread was chosen again while it was on screen: its message box takes the focus each time. */
  chosen: number;
  /** seq of the latest snapshot; updates with seq <= this are ignored. -1 before any snapshot. */
  snapshotSeq: number;
  /** Newest selected-task frame or detail response, used to reject stale reloads. */
  detailSeq: number;
  /** The number of the record on screen: with another one, what was read for it before is void. */
  detailGeneration: number;
  /** The numbers given so far. */
  generations: number;
  bodyVersions: Record<string, number>;
  historyRequest: HistoryRequest | null;
  /** Older-page items already include frames through their HTTP snapshot. */
  historyItemSeq: Record<string, number>;
  /** Newest frame that changed the main transcript's items: a page read before it may lack what that frame changed. */
  itemSeq: number;
  connection: Connection;
  agents: Record<string, AgentTranscript>;
  /** Each subagent's latest step, kept from live frames even while its transcript is not open: kind and call only, never output. */
  agentSteps: Record<string, Item>;
  /** The service's settings, from the snapshot and `settings` frames; the defaults until the first snapshot. */
  settings: Settings;
  /** The account quotas, from the snapshot and `usage` frames; null until a snapshot carries them (#188). */
  usage: AccountUsage | null;
  /** Model calls in flight across the service's Threads, from the snapshot and `model_calls` frames; null until a snapshot carries them. */
  modelCalls: ModelCalls | null;
  /** What each Thread at work does now, by its ID; a Thread that does the same keeps its object. */
  doing: Readonly<Record<string, Doing>>;
  /** Why the service's latest save of the Threads failed, from the snapshot and `save_status` frames; "" while saves succeed. */
  saveError: string;
  /** Saved entries this UAM version keeps but cannot use, counted for the owner, from the snapshot; "" for none. */
  unreadable: string;
  /** The disk that is nearly full; null while there is space. */
  diskLow: DiskLow | null;
  /** The routines' coming runs, soonest first. */
  nextRuns: NextRun[];
}

export const initialState: State = {
  loaded: false,
  projects: [],
  sessions: [],
  selectedId: null,
  detail: null,
  previous: null,
  previousCached: false,
  held: null,
  since: undefined,
  chosen: 0,
  snapshotSeq: -1,
  detailSeq: -1,
  detailGeneration: 0,
  generations: 0,
  bodyVersions: NO_VERSIONS,
  historyRequest: null,
  historyItemSeq: {},
  itemSeq: -1,
  connection: 'connecting',
  agents: {},
  agentSteps: {},
  settings: DEFAULT_SETTINGS,
  usage: null,
  modelCalls: null,
  doing: {},
  saveError: '',
  unreadable: '',
  diskLow: null,
  nextRuns: [],
};

export type Action =
  | { type: 'reset' }
  | { type: 'select'; id: string | null; cached?: KeptThread; since?: string }
  /** The owner saw what came since they left. */
  | { type: 'since_read' }
  | { type: 'connection'; status: Connection }
  | { type: 'snapshot'; data: SnapshotData }
  /** The Thread the stream follows now (watchEvents): its detail, the workspace left as it is. */
  | { type: 'thread'; data: ThreadData }
  | { type: 'update'; data: UpdateData }
  /** Frames batched by the stream handler (deltas, one animation frame's worth), applied in order in one render. */
  | { type: 'updates'; data: UpdateData[] }
  | { type: 'settings'; settings: Settings }
  | { type: 'detail_loaded'; detail: SessionDetail }
  | { type: 'history_loading'; sessionId: string; before: string; direction?: 'older' | 'newer' }
  | { type: 'history_latest'; sessionId: string }
  | { type: 'history_loaded'; sessionId: string; before: string; page: HistoryPage }
  | { type: 'history_failed'; sessionId: string; before: string; error: string }
  /** The read under way was given up: nothing of it stays, so the same page can be asked for again. */
  | { type: 'history_cancelled'; sessionId: string }
  /** A session from an HTTP reply; ignored when the live state is already newer (by updated_at). */
  | { type: 'upsert_session'; session: SessionSummary }
  | { type: 'remove_session'; id: string }
  | { type: 'upsert_project'; project: Project }
  | { type: 'remove_project'; id: string }
  | { type: 'upsert_interaction'; sessionId: string; interaction: Interaction }
  | { type: 'agent_loading'; sessionId: string; agentId: string }
  | ({ type: 'agent_loaded'; sessionId: string; agentId: string } & SubagentDetail)
  | { type: 'agent_failed'; sessionId: string; agentId: string; error: string }
  | { type: 'agent_unloaded'; sessionId: string; agentId: string }
  /** A page of older subagents, read with the detail's `subagents_before`. */
  | { type: 'subagents_older'; sessionId: string; before: string; page: SubagentPage };

/** The action, or the streamed frame, of this name. */
export type ActionOf<T extends Action['type']> = Extract<Action, { type: T }>;
export type Frame<N extends UpdateData['name']> = Extract<UpdateData, { name: N }>;
/** A frame about one thread; the page takes only those of the thread on screen. */
type ThreadFrame = Exclude<Extract<UpdateData, { session_id: string }>, { name: 'session_removed' }>;

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'reset':
      return { ...initialState };
    case 'select':
      return threadSelected(state, action);
    case 'since_read':
      return state.since ? { ...state, since: undefined } : state;
    case 'connection':
      return connectionChanged(state, action.status);
    case 'snapshot':
      return snapshotArrived(state, action);
    case 'thread':
      return threadArrived(state, action);
    case 'settings':
      return { ...state, settings: action.settings };
    case 'detail_loaded':
      return detailLoaded(state, action);
    case 'history_latest':
      return historyLatest(state, action);
    case 'history_loading':
      return historyLoading(state, action);
    case 'history_failed':
      return historyFailed(state, action);
    case 'history_cancelled':
      return historyCancelled(state, action);
    case 'history_loaded':
      return historyLoaded(state, action);
    case 'upsert_session':
      return upsertSession(state, action.session);
    case 'remove_session':
      return removeSession(state, action.id);
    case 'upsert_project':
      return upsertProject(state, action.project);
    case 'remove_project':
      return removeProject(state, action.id);
    case 'upsert_interaction':
      return upsertInteraction(state, action.sessionId, action.interaction);
    case 'agent_loading':
      return agentLoading(state, action);
    case 'agent_loaded':
      return agentLoaded(state, action);
    case 'subagents_older':
      return subagentsOlder(state, action);
    case 'agent_failed':
      return agentFailed(state, action);
    case 'agent_unloaded':
      return agentUnloaded(state, action);
    case 'updates':
      return updates(state, action.data);
    case 'update':
      return update(state, action.data);
  }
}

function updates(state: State, frames: UpdateData[]): State {
  for (let i = 0; i < frames.length; i++) {
    const { frame, last } = textRun(state, frames, i);
    state = update(state, frame);
    i = last;
  }
  return state;
}

/** One streamed frame: about the workspace here, about a thread in `threadUpdate`. */
function update(state: State, d: UpdateData): State {
  if (d.seq <= state.snapshotSeq) return state;
  switch (d.name) {
    case 'session':
      return sessionFrame(state, d);
    case 'session_removed':
      return removeSession(state, d.session_id);
    case 'project':
      return upsertProject(state, d.project);
    case 'project_removed':
      return removeProject(state, d.project_id);
    case 'settings':
      return { ...state, settings: d.settings };
    case 'usage':
      return { ...state, usage: d.usage };
    case 'model_calls':
      return { ...state, modelCalls: d.model_calls };
    case 'doing':
      return { ...state, doing: sameEntries(state.doing, d.doing) };
    case 'save_status':
      return { ...state, saveError: d.save_error ?? '' };
    case 'disk_status':
      return { ...state, diskLow: d.disk_low ?? null };
    case 'next_runs':
      return { ...state, nextRuns: d.next_runs };
    default:
      return threadUpdate(state, d);
  }
}

function threadUpdate(state: State, d: ThreadFrame): State {
  if (
    (d.name === 'history' || d.name === 'items_trimmed') &&
    state.previousCached &&
    state.previous?.id === d.session_id
  )
    state = { ...state, previous: null, previousCached: false };
  const detail = state.detail;
  if (d.session_id !== detail?.id || d.seq <= state.detailSeq) return state;
  if ((d.name === 'item' || d.name === 'delta' || d.name === 'tool_output') && d.agent_id)
    return subagentOutputFrame(state, d.agent_id, d);
  state = { ...state, detailSeq: d.seq };
  switch (d.name) {
    case 'history':
      return historyFrame(state, detail, d);
    case 'item':
      return itemFrame(state, detail, d);
    case 'delta':
      return deltaFrame(state, detail, d);
    case 'tool_output':
      return toolOutputFrame(state, detail, d);
    case 'items_trimmed':
      return itemsTrimmedFrame(state, detail, d);
    case 'interaction':
      return interactionFrame(state, detail, d);
    case 'queue':
      return withFacts(state, detail, { queue: d.queue, queue_paused: d.paused });
    case 'submission':
      return withFacts(state, detail, { last_submission: d.submission });
    case 'subagent':
      return withAgentFrame(state, d.subagent.id, d);
    case 'steered_peer':
      return withFacts(state, detail, { steered_peers: upsertEvicting(detail.steered_peers, d.peer, d.evicted) });
    case 'child_thread':
      return withFacts(state, detail, { child_threads: upsertEvicting(detail.child_threads, d.thread, d.evicted) });
    case 'turn_timing':
      return withFacts(state, detail, { turn_timings: upsert(detail.turn_timings ?? [], d.turn_timing) });
    case 'background_tasks':
      return withFacts(state, detail, { background_tasks: d.background_tasks });
    case 'turn_activity':
      return withFacts(state, detail, { turn_activity: d.turn_activity });
    case 'plan_version':
      return withFacts(state, detail, { plan_version: d.plan_version, plan_path: d.plan_path ?? detail.plan_path });
    case 'schedules':
      return withFacts(state, detail, { schedules: d.schedules });
    case 'mcp_status':
      return withFacts(state, detail, { mcp_status: d.mcp_status });
    case 'skills_loaded':
      return withFacts(state, detail, { skills_loaded: d.skills_loaded });
    case 'files':
      return withFacts(state, detail, { files_at: d.files_at });
    case 'gitlab':
      return withFacts(state, detail, { gitlab_version: (detail.gitlab_version ?? 0) + 1 });
  }
}
