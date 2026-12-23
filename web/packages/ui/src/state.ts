import {
  initialWindow,
  liveEdge,
  liveWindow,
  recentProjection,
  upsertTranscriptItem,
  windowPage,
} from './lib/historyState.ts';
import { boundItems, idleSteerEcho, itemCursor, mergeItems, TAIL_ITEMS } from './lib/historyWindow.ts';
import type {
  AccountUsage,
  DiskLow,
  HistoryPage,
  MessagePair,
  ModelCalls,
  NextRun,
  PeerMessage,
  Interaction,
  Item,
  ItemKind,
  Project,
  SessionDetail,
  SessionSummary,
  Settings,
  SnapshotData,
  ThreadData,
  Subagent,
  SubagentDetail,
  SubagentPage,
  UpdateData,
} from './api';

export type Connection = 'connecting' | 'connected' | 'reconnecting' | 'offline';
/** Whether this browser is signed in to the service: unknown until its first answer. */
export type Auth = 'checking' | 'in' | 'out';
// Older servers omit `required`; treat absent as true.
export const loggedIn = (r: { authenticated: boolean; required?: boolean }) => r.authenticated || r.required === false;

/** The service's defaults, in force until its snapshot arrives (and on a service too old to send one). */
export const DEFAULT_SETTINGS: Settings = { send_default: 'steer', terminal: false, spec_tools: true };

/** A frame that arrived for a subagent while its transcript fetch was in flight. */
export type Buffered = Extract<UpdateData, { name: 'item' | 'delta' | 'tool_output' | 'subagent' | 'items_trimmed' }>;

// A stalled HTTP fetch must not retain an unlimited stream. Retry from a fresh
// snapshot on overflow; dropping individual deltas would corrupt the transcript.
const MAX_BUFFERED_FRAMES = 256;
// Reserve the other 2 MiB for detail-stream page hydration.
const MAX_BUFFERED_CHARS = 2 * 1024 * 1024;
const frameBytes = (frame: Buffered) => JSON.stringify(frame).length * 2;
const bufferedBytes = (state: State) =>
  (state.historyRequest?.bufferedChars ?? 0) +
  Object.values(state.agents).reduce((sum, agent) => sum + agent.bufferedChars, 0);

/** A subagent transcript, present once its block was expanded. Live frames with that agent_id land here. */
export interface AgentTranscript {
  loading: boolean;
  /** Events through this sequence are already included in the fetched transcript and metadata. */
  snapshotSeq: number;
  error?: string;
  items: Item[];
  buffered: Buffered[];
  bufferedChars: number;
}

export interface HistoryRequest {
  before: string;
  direction?: 'older' | 'newer';
  loading: boolean;
  error?: string;
  buffered: Buffered[];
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
  /** seq of the latest snapshot; updates with seq <= this are ignored. -1 before any snapshot. */
  snapshotSeq: number;
  /** Newest selected-task frame or detail response, used to reject stale reloads. */
  detailSeq: number;
  detailGeneration: number;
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
  /** The pairs of Threads that message each other, from the snapshot and `message_pairs` frames. */
  messagePairs: MessagePair[];
  /** Messages a dropped pair left undelivered, from the snapshot and `message_pairs` frames. */
  messageOutcomes: PeerMessage[];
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
  snapshotSeq: -1,
  detailSeq: -1,
  detailGeneration: 0,
  bodyVersions: {},
  historyRequest: null,
  historyItemSeq: {},
  itemSeq: -1,
  connection: 'connecting',
  agents: {},
  agentSteps: {},
  settings: DEFAULT_SETTINGS,
  usage: null,
  modelCalls: null,
  messagePairs: [],
  messageOutcomes: [],
  saveError: '',
  unreadable: '',
  diskLow: null,
  nextRuns: [],
};

export type Action =
  | { type: 'reset' }
  | { type: 'select'; id: string | null; cached?: SessionDetail }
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

/** Older subagents go before the held ones; a held record is fresher than its recorded copy. */
export function withOlderSubagents(held: Subagent[], older: Subagent[]): Subagent[] {
  const known = new Set(held.map((s) => s.id));
  return [...older.filter((s) => !known.has(s.id)), ...held];
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'reset':
      return { ...initialState };
    case 'select': {
      if (action.id === state.selectedId) return state;
      const cached =
        action.cached?.id === action.id && action.cached.representation === 'compact-v1' && action.cached.epoch
          ? action.cached
          : undefined;
      return {
        ...state,
        selectedId: action.id,
        detail: null,
        previous: action.id ? (cached ?? state.detail ?? state.previous) : null,
        previousCached: !!cached,
        connection: state.connection === 'connected' ? 'connecting' : state.connection,
        detailSeq: -1,
        bodyVersions: {},
        detailGeneration: state.detailGeneration + 1,
        agents: {},
        agentSteps: {},
        historyRequest: null,
        historyItemSeq: {},
        itemSeq: -1,
      };
    }
    case 'connection': {
      if (state.connection === action.status) return state;
      const detail =
        action.status !== 'connected' && state.detail
          ? {
              ...state.detail,
              ...(state.detail.turn_timings
                ? {
                    turn_timings: state.detail.turn_timings.map((timing) =>
                      timing.state === 'working' ? { ...timing, state: 'unknown' as const } : timing,
                    ),
                  }
                : {}),
              ...(state.detail.background_tasks
                ? { background_tasks: { ...state.detail.background_tasks, known: false } }
                : {}),
              ...(state.detail.turn_activity
                ? {
                    turn_activity: {
                      ...state.detail.turn_activity,
                      todos: { ...state.detail.turn_activity.todos, known: false },
                    },
                  }
                : {}),
              ...(state.detail.execution
                ? {
                    execution: {
                      ...state.detail.execution,
                      known: false,
                      disconnected: state.detail.execution.known || !!state.detail.execution.disconnected,
                    },
                  }
                : {}),
              ...(state.detail.schedules ? { schedules: null } : {}),
            }
          : state.detail;
      return { ...state, connection: action.status, detail };
    }
    case 'snapshot': {
      const {
        seq,
        sessions,
        session,
        projects,
        settings,
        usage,
        model_calls,
        message_pairs,
        message_outcomes,
        save_error,
        unreadable,
        disk_low,
        next_runs,
      } = action.data;
      const detail = session?.id === state.selectedId ? initialWindow(session) : null;
      // A stream opened on another Thread than the one selected since: a thread frame brings this one, the pane loads until then.
      const pending = !!state.selectedId && !detail;
      // A fresh snapshot invalidates subagent transcripts loaded under the old stream;
      // expanded blocks reload them (see SubagentBlock).
      return {
        ...state,
        loaded: true,
        // A reopened stream starts with a snapshot; unchanged rows keep their objects, so they do not re-render.
        projects: keepSame(state.projects, projects ?? []),
        sessions: keepSame(state.sessions, sessions),
        detail,
        previous: pending ? state.previous : null,
        previousCached: pending && state.previousCached,
        snapshotSeq: seq,
        detailSeq: seq,
        bodyVersions: {},
        detailGeneration: state.detailGeneration + 1,
        historyRequest: null,
        historyItemSeq: {},
        itemSeq: -1,
        connection: pending ? 'connecting' : 'connected',
        agents: {},
        agentSteps: {},
        // Equal workspace fields keep their objects too, so a Thread switch does not wake every context reader.
        settings: same(state.settings, settings ?? DEFAULT_SETTINGS),
        usage: same(state.usage, usage ?? null),
        modelCalls: same(state.modelCalls, model_calls ?? null),
        messagePairs: same(state.messagePairs, message_pairs ?? []),
        messageOutcomes: same(state.messageOutcomes, message_outcomes ?? []),
        saveError: save_error ?? '',
        unreadable: unreadable ?? '',
        diskLow: disk_low ?? null,
        nextRuns: same(state.nextRuns, next_runs ?? []),
      };
    }
    case 'thread': {
      const { seq, session } = action.data;
      // A frame for a Thread left since: the watch of the selected one follows it on the stream.
      if ((session?.id ?? null) !== state.selectedId) return state;
      // As a snapshot's detail; the workspace and snapshotSeq stay, as every frame up to seq reached them on this stream.
      return {
        ...state,
        detail: session && initialWindow(session),
        previous: null,
        previousCached: false,
        detailSeq: seq,
        bodyVersions: {},
        detailGeneration: state.detailGeneration + 1,
        historyRequest: null,
        historyItemSeq: {},
        itemSeq: -1,
        connection: 'connected',
        agents: {},
        agentSteps: {},
      };
    }
    case 'settings':
      return { ...state, settings: action.settings };
    case 'detail_loaded': {
      const detail = initialWindow(action.detail);
      if (detail.id !== state.selectedId || detail.seq === undefined || detail.seq <= state.detailSeq) return state;
      // A reply started before navigation cannot activate a cached revisit.
      if (state.previousCached && !state.detail) return state;
      if (state.detail?.epoch && detail.epoch && detail.epoch !== state.detail.epoch) return state;
      return {
        ...withSession(state, detail),
        detail,
        previous: null,
        previousCached: false,
        detailSeq: detail.seq,
        bodyVersions: {},
        detailGeneration: state.detailGeneration + 1,
        agents: {},
        agentSteps: {},
        historyRequest: null,
        historyItemSeq: {},
        itemSeq: -1,
      };
    }
    case 'history_latest':
      if (state.detail?.id !== action.sessionId || !state.detail.recent_items) return state;
      return {
        ...state,
        detail: { ...state.detail, ...recentProjection(state.detail), history_index: state.detail.history_index },
        historyRequest: null,
      };
    case 'history_loading':
      if (
        state.detail?.id !== action.sessionId ||
        (action.direction === 'newer' ? state.detail.history_after : state.detail.history_before) !== action.before ||
        !action.before ||
        state.historyRequest?.loading
      )
        return state;
      return {
        ...state,
        historyRequest: {
          before: action.before,
          direction: action.direction,
          loading: true,
          buffered: [],
          bufferedChars: 0,
        },
      };
    case 'history_failed':
      if (
        state.detail?.id !== action.sessionId ||
        !state.historyRequest?.loading ||
        state.historyRequest.before !== action.before
      )
        return state;
      return {
        ...state,
        historyRequest: {
          ...state.historyRequest,
          loading: false,
          error: action.error,
          buffered: [],
          bufferedChars: 0,
        },
      };
    case 'history_loaded': {
      const detail = state.detail;
      const request = state.historyRequest;
      if (
        detail?.id !== action.sessionId ||
        (request?.direction === 'newer' ? detail.history_after : detail.history_before) !== action.before ||
        !request?.loading ||
        request.before !== action.before
      )
        return state;
      if (detail.epoch && action.page.epoch && action.page.epoch !== detail.epoch) return state;
      let older =
        detail.representation === 'compact-v1'
          ? action.page.items
          : action.page.items.filter((item) => !detail.items.some((held) => held.id === item.id));
      for (const frame of request.buffered) {
        if (frame.seq <= action.page.seq) continue;
        if (frame.name === 'items_trimmed') older = trimItems(older, frame.items, '');
        else if (frame.name !== 'subagent' && !frame.agent_id) {
          const id = frame.name === 'item' ? frame.item.id : frame.item_id;
          if (!older.some((i) => i.id === id)) continue;
          if (frame.name === 'item') older = upsert(older, frame.item);
          else if (frame.name === 'delta') older = appendDelta(older, id, frame.kind, frame.text);
          else older = appendToolOutput(older, id, frame.text);
        }
      }
      const historyItemSeq = { ...state.historyItemSeq };
      const held = new Map([...(detail.recent_items ?? []), ...detail.items].map((item) => [item.id, item]));
      const received = new Map(older.map((item) => [item.id, item]));
      const reconciled = detail.items.map((item) => {
        const replacement = received.get(item.id);
        return (historyItemSeq[item.id] ?? -1) > action.page.seq || (replacement && idleSteerEcho(item, replacement))
          ? item
          : (replacement ?? item);
      });
      older = older.map((item) =>
        (historyItemSeq[item.id] ?? -1) > action.page.seq ? (held.get(item.id) ?? item) : item,
      );
      for (const item of older) historyItemSeq[item.id] = Math.max(historyItemSeq[item.id] ?? -1, action.page.seq);
      const refreshed = new Map(older.map((item) => [item.id, item]));
      const recentBase = detail.recent_items?.map((item) => {
        const replacement = refreshed.get(item.id);
        return replacement && idleSteerEcho(item, replacement) ? item : (replacement ?? item);
      });
      const recentIDs = new Set(recentBase?.map((item) => item.id));
      const recent = recentBase
        ? boundItems(
            mergeItems(
              recentBase,
              older.filter((item) => recentIDs.has(item.id)),
              'newer',
            ),
            'newer',
            TAIL_ITEMS,
          )
        : undefined;
      let next = windowPage(
        {
          ...detail,
          items: reconciled,
          recent_items: recent?.items,
          recent_before: recent?.droppedBefore.length ? itemCursor(recent.items[0].id) : detail.recent_before,
        },
        { ...action.page, items: older },
        request.direction ?? 'older',
      );
      if (request.direction === 'newer' && action.page.after === '') {
        const ids = new Set(next.items.map((item) => item.id));
        const newerLive = (recent?.items ?? []).filter(
          (item) => !ids.has(item.id) && (historyItemSeq[item.id] ?? -1) > action.page.seq,
        );
        const latest = boundItems([...next.items, ...newerLive], 'newer', TAIL_ITEMS);
        next = {
          ...next,
          history_after: newerLive.length && next.items.length ? itemCursor(next.items.at(-1)!.id) : next.history_after,
          recent_items: latest.items,
          recent_before:
            latest.items.length && (latest.droppedBefore.length || next.history_before)
              ? itemCursor(latest.items[0].id)
              : '',
        };
      }
      const retained = new Set([...next.items, ...(next.recent_items ?? [])].map((item) => item.id));
      for (const id of Object.keys(historyItemSeq)) if (!retained.has(id)) delete historyItemSeq[id];
      return { ...state, detail: next, historyRequest: null, historyItemSeq };
    }
    case 'upsert_session': {
      // An HTTP reply can land after live frames that already carry a newer state.
      const current = state.sessions.find((s) => s.id === action.session.id);
      if (current && Date.parse(action.session.updated_at) < Date.parse(current.updated_at)) return state;
      return withSession(state, action.session);
    }
    case 'remove_session':
      return withoutSession(state, action.id);
    case 'upsert_project':
      return { ...state, projects: upsert(state.projects, action.project) };
    case 'remove_project':
      return withoutProject(state, action.id);
    case 'upsert_interaction': {
      const detail = state.detail;
      if (detail?.id !== action.sessionId) return state;
      return { ...state, detail: { ...detail, interactions: upsert(detail.interactions, action.interaction) } };
    }
    case 'agent_loading':
      if (state.selectedId !== action.sessionId || state.detail?.id !== action.sessionId) return state;
      // What was loaded before stays on screen while the fresh copy is on its way (stale while loading).
      return {
        ...state,
        agents: {
          ...state.agents,
          [action.agentId]: {
            loading: true,
            snapshotSeq: state.agents[action.agentId]?.snapshotSeq ?? -1,
            items: state.agents[action.agentId]?.items ?? [],
            buffered: [],
            bufferedChars: 0,
          },
        },
      };
    case 'agent_loaded': {
      if (state.selectedId !== action.sessionId || !state.agents[action.agentId]?.loading) return state;
      const detail = state.detail;
      const withAgent = detail ? { ...detail, subagents: upsert(detail.subagents, action.subagent) } : detail;
      const loaded = {
        ...state,
        detail: withAgent,
        agents: {
          ...state.agents,
          [action.agentId]: {
            loading: false,
            snapshotSeq: action.seq,
            items: action.items,
            buffered: [],
            bufferedChars: 0,
          },
        },
      };
      // The response and SSE may arrive in either order. Replay only events
      // after the server's snapshot, retaining their original order.
      return (state.agents[action.agentId]?.buffered ?? []).reduce(
        (next, frame) => withAgentFrame(next, action.agentId, frame),
        loaded,
      );
    }
    case 'subagents_older': {
      const detail = state.detail;
      if (detail?.id !== action.sessionId || !action.before || detail.subagents_before !== action.before) return state;
      return {
        ...state,
        detail: {
          ...detail,
          subagents: withOlderSubagents(detail.subagents, action.page.subagents),
          subagents_before: action.page.before,
        },
      };
    }
    case 'agent_failed':
      if (state.selectedId !== action.sessionId || !state.agents[action.agentId]?.loading) return state;
      return {
        ...state,
        agents: {
          ...state.agents,
          [action.agentId]: {
            loading: false,
            snapshotSeq: -1,
            error: action.error,
            items: [],
            buffered: [],
            bufferedChars: 0,
          },
        },
      };
    case 'agent_unloaded': {
      if (state.selectedId !== action.sessionId || !state.agents[action.agentId]) return state;
      const agents = { ...state.agents };
      delete agents[action.agentId];
      return { ...state, agents };
    }
    case 'updates': {
      const frames = action.data;
      for (let i = 0; i < frames.length; i++) {
        const first = frames[i];
        let last = i;
        if (streamed(state, first))
          while (last + 1 < frames.length && sameStream(frames[last], frames[last + 1])) last++;
        // A run of one stream's text applies as one frame: each would be accepted as the first is, so only the text adds up.
        const data =
          last === i
            ? first
            : ({
                ...frames[last],
                text: frames
                  .slice(i, last + 1)
                  .map((f) => (f as Streamed).text)
                  .join(''),
              } as UpdateData);
        state = reducer(state, { type: 'update', data });
        i = last;
      }
      return state;
    }
    case 'update': {
      const d = action.data;
      if (d.seq <= state.snapshotSeq) return state;
      if (
        (d.name === 'history' || d.name === 'items_trimmed') &&
        state.previousCached &&
        state.previous?.id === d.session_id
      ) {
        state = { ...state, previous: null, previousCached: false };
      }
      switch (d.name) {
        case 'session':
          if (d.session.id === state.selectedId) {
            if (d.seq <= state.detailSeq) return state;
            state = { ...state, detailSeq: d.seq };
          }
          return withSession(state, d.session);
        case 'session_removed':
          return withoutSession(state, d.session_id);
        case 'project':
          return { ...state, projects: upsert(state.projects, d.project) };
        case 'project_removed':
          return withoutProject(state, d.project_id);
        case 'settings':
          return { ...state, settings: d.settings };
        case 'usage':
          return { ...state, usage: d.usage };
        case 'model_calls':
          return { ...state, modelCalls: d.model_calls };
        case 'message_pairs':
          return { ...state, messagePairs: d.message_pairs, messageOutcomes: d.message_outcomes ?? [] };
        case 'save_status':
          return { ...state, saveError: d.save_error ?? '' };
        case 'disk_status':
          return { ...state, diskLow: d.disk_low ?? null };
        case 'next_runs':
          return { ...state, nextRuns: d.next_runs };
        // An open surface card refetches when its version moves; no seq is needed.
        case 'surface':
          if (state.detail?.id !== d.session_id) return state;
          // A version the page already has (a repeated or late frame) changes nothing, so no card refetches or redraws.
          if ((state.detail.surface_versions?.[d.call_id] ?? 0) >= d.version) return state;
          return {
            ...state,
            detail: { ...state.detail, surface_versions: { ...state.detail.surface_versions, [d.call_id]: d.version } },
          };
      }
      const detail = state.detail;
      if (d.session_id !== detail?.id || d.seq <= state.detailSeq) return state;
      const unchanged = state;
      state = { ...state, detailSeq: d.seq };
      const bumped = state;
      // A subagent's output that changes nothing here (its transcript is closed and its step the same) leaves the
      // state as it was, so nothing renders. Its seq need not be kept: later frames carry higher ones, and a detail
      // reply it no longer turns away resets every subagent transcript and step, all that such a frame changes.
      const routed = (next: State) => (next === bumped ? unchanged : next);
      if (
        state.historyRequest?.loading &&
        (d.name === 'items_trimmed' ||
          ((d.name === 'item' || d.name === 'delta' || d.name === 'tool_output') && !d.agent_id))
      ) {
        const request = state.historyRequest;
        const size = frameBytes(d);
        state = {
          ...state,
          historyRequest:
            request.buffered.length >= MAX_BUFFERED_FRAMES || bufferedBytes(state) + size > MAX_BUFFERED_CHARS
              ? {
                  ...request,
                  loading: false,
                  error: `History changed too quickly. Scroll ${request.direction === 'newer' ? 'down' : 'up'} to retry.`,
                  buffered: [],
                  bufferedChars: 0,
                }
              : { ...request, buffered: [...request.buffered, d], bufferedChars: request.bufferedChars + size },
        };
      }
      if (
        d.name === 'items_trimmed' ||
        ((d.name === 'item' || d.name === 'delta' || d.name === 'tool_output') && !d.agent_id)
      )
        state = { ...state, itemSeq: d.seq };
      if ((d.name === 'item' || d.name === 'delta' || d.name === 'tool_output') && !d.agent_id) {
        const id = d.name === 'item' ? d.item.id : d.item_id;
        if (d.seq <= (state.historyItemSeq[id] ?? -1)) return state;
        // Updates to items not fetched yet belong to a future history page.
        if (
          detail.history_before !== undefined &&
          !detail.items.some((i) => i.id === id) &&
          !detail.recent_items?.some((i) => i.id === id) &&
          !(detail.history_index && idsOf(detail.history_index).has(id)) &&
          !(d.name === 'item' && d.append)
        )
          return state;
        state = { ...state, historyItemSeq: { ...state.historyItemSeq, [id]: d.seq } };
      }
      const edge = liveEdge(detail.history_after, state.historyRequest?.loading ? state.historyRequest : undefined);
      switch (d.name) {
        case 'history':
          return {
            ...state,
            bodyVersions: {},
            detailGeneration: state.detailGeneration + 1,
            detail: initialWindow({
              ...detail,
              seq: d.seq,
              history: d.history,
              outline: d.outline,
              history_reason: d.history_reason,
              history_before: d.history_before,
              history_truncated: d.history_truncated,
              items: d.items,
              subagents: d.subagents,
              subagents_before: d.subagents_before,
            }),
            agents: {},
            agentSteps: {},
            historyRequest: null,
            historyItemSeq: {},
            itemSeq: -1,
          };
        case 'item':
          if (d.item.compact)
            state = {
              ...state,
              bodyVersions: { ...state.bodyVersions, [JSON.stringify([d.agent_id ?? '', d.item.id])]: d.seq },
            };
          if (d.agent_id) return routed(withAgentFrame(state, d.agent_id, d));
          return withWindow(
            state,
            liveWindow(
              detail,
              edge,
              detail.representation === 'compact-v1' &&
                !detail.items.some((item) => item.id === d.item.id) &&
                (detail.history_after || !d.append)
                ? detail.items
                : upsertTranscriptItem(detail.items, d.item),
              d.append || detail.recent_items?.some((item) => item.id === d.item.id)
                ? upsertTranscriptItem(detail.recent_items ?? detail.items, d.item)
                : (detail.recent_items ?? detail.items),
              [d.item],
            ),
          );
        case 'delta':
          if (d.agent_id) return routed(withAgentFrame(state, d.agent_id, d));
          return withWindow(
            state,
            liveWindow(
              detail,
              edge,
              detail.representation !== 'compact-v1' || detail.items.some((item) => item.id === d.item_id)
                ? appendDelta(detail.items, d.item_id, d.kind, d.text)
                : detail.items,
              detail.recent_items?.some((item) => item.id === d.item_id)
                ? appendDelta(detail.recent_items, d.item_id, d.kind, d.text)
                : (detail.recent_items ?? detail.items),
            ),
          );
        case 'tool_output':
          if (d.agent_id) return routed(withAgentFrame(state, d.agent_id, d));
          return withWindow(
            state,
            liveWindow(
              detail,
              edge,
              appendToolOutput(detail.items, d.item_id, d.text),
              appendToolOutput(detail.recent_items ?? detail.items, d.item_id, d.text),
            ),
          );
        case 'items_trimmed': {
          const historyItemSeq = { ...state.historyItemSeq };
          const bodyVersions = { ...state.bodyVersions };
          for (const item of d.items) delete bodyVersions[JSON.stringify([item.agent_id ?? '', item.id])];
          for (const item of d.items) if (!item.agent_id) delete historyItemSeq[item.id];
          state = {
            ...state,
            bodyVersions,
            historyItemSeq,
            detail: {
              ...detail,
              history_truncated: detail.history_truncated || !d.replaced,
              items: trimItems(detail.items, d.items, ''),
              recent_items: detail.recent_items ? trimItems(detail.recent_items, d.items, '') : undefined,
              history_index: detail.history_index ? trimItems(detail.history_index, d.items, '') : undefined,
              outline: detail.outline && trimItems(detail.outline, d.items, ''),
            },
          };
          for (const agentId of new Set(d.items.flatMap((it) => (it.agent_id ? [it.agent_id] : [])))) {
            state = withAgentFrame(state, agentId, d);
          }
          return state;
        }
        case 'interaction': {
          // Match upsertInteractionLocked. Replaying a request after its answer cannot make it actionable again.
          const request = d.interaction;
          if (
            request.state === 'pending' &&
            detail.interactions.some((ix) => ix.id === request.id && ix.time === request.time && ix.state !== 'pending')
          )
            return state;
          return { ...state, detail: { ...detail, interactions: upsert(detail.interactions, request) } };
        }
        case 'queue':
          return { ...state, detail: { ...detail, queue: d.queue, queue_paused: d.paused } };
        case 'submission':
          return { ...state, detail: { ...detail, last_submission: d.submission } };
        case 'subagent':
          return withAgentFrame(state, d.subagent.id, d);
        case 'steered_peer':
          return {
            ...state,
            detail: {
              ...detail,
              steered_peers: upsert(
                (detail.steered_peers ?? []).filter((p) => p.id !== d.evicted),
                d.peer,
              ),
            },
          };
        case 'child_thread':
          return {
            ...state,
            detail: {
              ...detail,
              child_threads: upsert(
                (detail.child_threads ?? []).filter((t) => t.id !== d.evicted),
                d.thread,
              ),
            },
          };
        case 'turn_timing':
          return { ...state, detail: { ...detail, turn_timings: upsert(detail.turn_timings ?? [], d.turn_timing) } };
        case 'background_tasks':
          return { ...state, detail: { ...detail, background_tasks: d.background_tasks } };
        case 'turn_activity':
          return { ...state, detail: { ...detail, turn_activity: d.turn_activity } };
        case 'plan_version':
          return {
            ...state,
            detail: { ...detail, plan_version: d.plan_version, plan_path: d.plan_path ?? detail.plan_path },
          };
        case 'schedules':
          return { ...state, detail: { ...detail, schedules: d.schedules } };
        case 'mcp_status':
          return { ...state, detail: { ...detail, mcp_status: d.mcp_status } };
        case 'skills_loaded':
          return { ...state, detail: { ...detail, skills_loaded: d.skills_loaded } };
        case 'gitlab':
          return { ...state, detail: { ...detail, gitlab_version: (detail.gitlab_version ?? 0) + 1 } };
      }
    }
  }
}

type Streamed = Extract<UpdateData, { name: 'delta' | 'tool_output' }>;

/**
 * A text frame the reducer accepts whole: past every seq it is held to, outside a buffering fetch, and for the main
 * transcript or an open subagent one. The later frames of its stream, in wire order, are then accepted the same way.
 */
function streamed(state: State, d: UpdateData): d is Streamed {
  if (
    (d.name !== 'delta' && d.name !== 'tool_output') ||
    d.session_id !== state.detail?.id ||
    d.seq <= state.snapshotSeq ||
    d.seq <= state.detailSeq ||
    state.historyRequest?.loading
  )
    return false;
  if (!d.agent_id) return d.seq > (state.historyItemSeq[d.item_id] ?? -1);
  const agent = state.agents[d.agent_id];
  return !!agent && !agent.loading && !agent.error && d.seq > agent.snapshotSeq;
}

/** `next` continues `prev`'s stream: the same item's text, the frame after it. */
function sameStream(prev: UpdateData, next: UpdateData): boolean {
  const a = prev as Streamed;
  return (
    next.name === a.name &&
    next.session_id === a.session_id &&
    next.item_id === a.item_id &&
    next.agent_id === a.agent_id &&
    next.seq > a.seq &&
    (next.name !== 'delta' || next.kind === (a as Extract<Streamed, { name: 'delta' }>).kind)
  );
}

/** Each identity index's IDs, built once per index: it is replaced, never changed, so live frames reuse one. */
const indexIds = new WeakMap<Item[], Set<string>>();
function idsOf(items: Item[]): Set<string> {
  let ids = indexIds.get(items);
  if (!ids) indexIds.set(items, (ids = new Set(items.map((item) => item.id))));
  return ids;
}

function appendDelta(items: Item[], itemId: string, kind: ItemKind, text: string, agentId?: string): Item[] {
  const out = items.slice();
  const i = out.findIndex((x) => x.id === itemId);
  if (i < 0)
    out.push({
      id: itemId,
      kind,
      text,
      partial: true,
      time: new Date().toISOString(),
      ...(agentId ? { agent_id: agentId } : {}),
    });
  else out[i] = { ...out[i], text: (out[i].text ?? '') + text };
  return out;
}

function appendToolOutput(items: Item[], itemId: string, text: string): Item[] {
  const i = items.findIndex((item) => item.id === itemId);
  const item = items[i];
  if (!item?.tool || !text) return items;
  const out = items.slice();
  out[i] = { ...item, tool: { ...item.tool, output: (item.tool.output ?? '') + text } };
  return out;
}

/**
 * Routes subagent updates and buffers them during the transcript fetch. Metadata
 * stays live even before the transcript is opened. Frames already in the fetched
 * snapshot are ignored, including those delivered after the response.
 */
function withAgentFrame(state: State, agentId: string, frame: Buffered): State {
  const a = state.agents[agentId];
  if (a && frame.seq <= a.snapshotSeq) return state;
  if (frame.name === 'subagent' && state.detail) {
    state = { ...state, detail: { ...state.detail, subagents: upsert(state.detail.subagents, frame.subagent) } };
  }
  state = withAgentStep(state, agentId, frame);
  if (!a || a.error) return state;
  if (a.loading) {
    const size = frameBytes(frame);
    const bufferedChars = a.bufferedChars + size;
    if (a.buffered.length >= MAX_BUFFERED_FRAMES || bufferedBytes(state) + size > MAX_BUFFERED_CHARS) {
      return {
        ...state,
        agents: {
          ...state.agents,
          [agentId]: {
            loading: false,
            snapshotSeq: -1,
            items: [],
            buffered: [],
            bufferedChars: 0,
            error: 'Too much output arrived while loading. Retry to load the latest transcript.',
          },
        },
      };
    }
    const items = frame.name === 'items_trimmed' ? applyFrame(a.items, frame, agentId) : a.items;
    return {
      ...state,
      agents: { ...state.agents, [agentId]: { ...a, items, buffered: [...a.buffered, frame], bufferedChars } },
    };
  }
  return { ...state, agents: { ...state.agents, [agentId]: { ...a, items: applyFrame(a.items, frame, agentId) } } };
}

/** Records what a subagent is doing now: a new item, or a streamed one whose kind changed. Deltas of the same item change nothing. */
function withAgentStep(state: State, agentId: string, frame: Buffered): State {
  const prev = state.agentSteps[agentId];
  let step: Item | undefined;
  if (frame.name === 'item') {
    const { id, kind, time, tool } = frame.item;
    step = {
      id,
      kind,
      time,
      agent_id: agentId,
      ...(tool
        ? { tool: { name: tool.name, title: tool.title, status: tool.status, input: tool.input?.slice(0, 500) } }
        : {}),
    };
    if (prev?.id === id && prev.kind === kind && prev.tool?.status === step.tool?.status) return state;
  } else if (frame.name === 'delta') {
    if (prev?.id === frame.item_id && prev.kind === frame.kind) return state;
    step = { id: frame.item_id, kind: frame.kind, time: new Date().toISOString(), agent_id: agentId };
  }
  return step ? { ...state, agentSteps: { ...state.agentSteps, [agentId]: step } } : state;
}

function applyFrame(items: Item[], frame: Buffered, agentId: string): Item[] {
  if (frame.name === 'item') return upsert(items, frame.item);
  if (frame.name === 'delta') return appendDelta(items, frame.item_id, frame.kind, frame.text, agentId);
  if (frame.name === 'tool_output') return appendToolOutput(items, frame.item_id, frame.text);
  if (frame.name === 'items_trimmed') return trimItems(items, frame.items, agentId);
  return items;
}

function trimItems<T extends { id: string }>(
  items: T[],
  removed: { id: string; agent_id?: string }[],
  agentId: string,
): T[] {
  const ids = new Set(removed.filter((it) => (it.agent_id ?? '') === agentId).map((it) => it.id));
  return ids.size ? items.filter((it) => !ids.has(it.id)) : items;
}

/** `next`, with each entry equal to the one of the same ID in `prev` replaced by that one; `prev` itself when nothing changed. */
function keepSame<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const old = new Map(prev.map((v) => [v.id, v]));
  const out = next.map((v) => {
    const o = old.get(v.id);
    return o && sameJSON(o, v) ? o : v;
  });
  return out.length === prev.length && out.every((v, i) => v === prev[i]) ? prev : out;
}

/** `prev` when it equals `next`, else `next`. */
function same<T>(prev: T, next: T): T {
  return sameJSON(prev, next) ? prev : next;
}

/** Deep equality of JSON values: what the stream sends. */
function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every(
    (k) => Object.hasOwn(b, k) && sameJSON((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

function upsert<T extends { id: string }>(list: T[], v: T): T[] {
  const i = list.findIndex((x) => x.id === v.id);
  if (i < 0) return [...list, v];
  const out = list.slice();
  out[i] = v;
  return out;
}

/**
 * Every SessionSummary field, checked by the compiler both ways: a field added to the type must be
 * listed here. The service omits empty ones (omitempty), so the open Task takes each from the
 * frame, and an absent key clears the old value.
 */
export const SUMMARY_KEYS = Object.keys({
  id: 1,
  project_id: 1,
  provider: 1,
  name: 1,
  title: 1,
  title_pending: 1,
  title_job: 1,
  title_kept: 1,
  workdir: 1,
  real_workdir: 1,
  branch: 1,
  branch_link_url: 1,
  branch_link_branch: 1,
  worktree: 1,
  git_pending: 1,
  conversation_id: 1,
  model: 1,
  last_model: 1,
  subagents_running: 1,
  background_tasks_running: 1,
  effort: 1,
  context_size: 1,
  agent: 1,
  output_style: 1,
  skills: 1,
  context: 1,
  usage: 1,
  models_used: 1,
  budget: 1,
  handoff: 1,
  mode: 1,
  mode_unknown: 1,
  execution: 1,
  sandbox: 1,
  stage: 1,
  settled_at: 1,
  archived_at: 1,
  settled_by: 1,
  spawned_by: 1,
  routine_id: 1,
  pinned: 1,
  spec_rev: 1,
  no_settle_suggestion: 1,
  ship: 1,
  ship_base: 1,
  diff: 1,
  rerun_of: 1,
  issue: 1,
  fork_of: 1,
  fork_user_item_id: 1,
  not_started: 1,
  rewind: 1,
  outcome: 1,
  unread: 1,
  merge_request: 1,
  settle_suggestion: 1,
  settle_check: 1,
  compacting: 1,
  compacting_background: 1,
  compact_threshold: 1,
  compact_first_at: 1,
  setup_started_at: 1,
  stop_reason: 1,
  failure_kind: 1,
  retry: 1,
  queued: 1,
  queue_paused: 1,
  sending: 1,
  waiting: 1,
  state: 1,
  state_detail: 1,
  interrupted_at: 1,
  open: 1,
  pending: 1,
  messages_held: 1,
  artifacts: 1,
  artifacts_revision: 1,
  ask: 1,
  denied: 1,
  grants_cleared_at: 1,
  event_at: 1,
  created_at: 1,
  updated_at: 1,
  capabilities: 1,
} satisfies Record<keyof SessionSummary, 1>) as (keyof SessionSummary)[];

/** The same Task apart from its transcript rows: the window, the latest rows and the index are new arrays on every streamed frame. */
export function sameOutsideTranscript(a: SessionDetail, b: SessionDetail): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof SessionDetail)[]);
  for (const k of ['items', 'recent_items', 'history_index'] as const) keys.delete(k);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

function withSession(state: State, s: SessionSummary): State {
  const detail = state.detail;
  let merged = detail;
  if (detail?.id === s.id) {
    const next: Record<string, unknown> = { ...detail };
    for (const key of SUMMARY_KEYS) next[key] = s[key];
    if (!s.open && detail.mcp_status)
      next.mcp_status = { supported: detail.mcp_status.supported, ready: false, servers: [] };
    merged = next as unknown as SessionDetail;
  }
  return { ...state, sessions: upsert(state.sessions, s), detail: merged };
}

function withoutSession(state: State, id: string): State {
  const sessions = state.sessions.filter((s) => s.id !== id);
  const previous = state.previous?.id === id ? null : state.previous;
  if (state.selectedId === id)
    return {
      ...state,
      sessions,
      selectedId: null,
      detail: null,
      previous: null,
      previousCached: false,
      agents: {},
      historyRequest: null,
      historyItemSeq: {},
    };
  return { ...state, sessions, previous, previousCached: !!previous && state.previousCached };
}

function withoutProject(state: State, id: string): State {
  // The server also sends session_removed for each of its tasks; dropping them here keeps
  // the rail consistent if those frames were coalesced away.
  const gone = state.sessions.filter((s) => s.project_id === id).map((s) => s.id);
  const next = gone.reduce((st, sid) => withoutSession(st, sid), state);
  return { ...next, projects: next.projects.filter((p) => p.id !== id) };
}

const MAX_BODY_VERSIONS = 2000;

/** Drop the seqs of items that left the window and the oldest body versions; each map stays as it is when nothing goes. */
function withWindow(state: State, detail: SessionDetail): State {
  if (detail.representation !== 'compact-v1') return { ...state, detail };
  const retained = new Set([...detail.items, ...(detail.recent_items ?? [])].map((item) => item.id));
  const ids = Object.keys(state.historyItemSeq);
  const historyItemSeq = ids.every((id) => retained.has(id))
    ? state.historyItemSeq
    : Object.fromEntries(ids.flatMap((id) => (retained.has(id) ? [[id, state.historyItemSeq[id]]] : [])));
  const bodyVersions =
    Object.keys(state.bodyVersions).length > MAX_BODY_VERSIONS
      ? Object.fromEntries(Object.entries(state.bodyVersions).slice(-MAX_BODY_VERSIONS))
      : state.bodyVersions;
  return { ...state, detail, historyItemSeq, bodyVersions };
}
