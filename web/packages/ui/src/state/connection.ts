// What the page shows when the link to the service goes down and when it is back: first the live facts become unknown,
// then a snapshot brings the projects, the threads, the settings and the thread on screen again.

import { initialWindow } from '../lib/historyState.ts';
import type { Settings } from '../api';
import type { ActionOf, Connection, State } from '../state.ts';
import { inNameOrder } from './lists.ts';
import { keepSame, same, sameEntries } from './same.ts';
import { NO_VERSIONS } from './bodies.ts';
import { newRecord } from './thread.ts';

/** The service's defaults, in force until its snapshot arrives (and on a service too old to send one). */
export const DEFAULT_SETTINGS: Settings = { send_default: 'steer' };

export function connectionChanged(state: State, status: Connection): State {
  if (state.connection === status) return state;
  const detail =
    status !== 'connected' && state.detail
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
  // What the threads do is not known while the link is down.
  const doing = status === 'reconnecting' || status === 'offline' ? {} : state.doing;
  return { ...state, connection: status, detail, doing };
}

export function snapshotArrived(state: State, { data }: ActionOf<'snapshot'>): State {
  const {
    seq,
    sessions,
    session,
    projects,
    settings,
    usage,
    model_calls,
    doing,
    save_error,
    unreadable,
    disk_low,
    next_runs,
  } = data;
  const detail = session?.id === state.selectedId ? initialWindow(session, state.detail ?? state.previous) : null;
  // A stream opened on another Thread than the one selected since: a thread frame brings this one, the pane loads until then.
  const pending = !!state.selectedId && !detail;
  // A fresh snapshot invalidates subagent transcripts loaded under the old stream;
  // expanded blocks reload them (see SubagentBlock).
  return {
    ...state,
    loaded: true,
    // A reopened stream starts with a snapshot; unchanged rows keep their objects, so they do not re-render.
    projects: keepSame(state.projects, inNameOrder(projects ?? [])),
    sessions: keepSame(state.sessions, sessions),
    detail,
    previous: pending ? state.previous : null,
    previousCached: pending && state.previousCached,
    held: pending ? state.held : null,
    snapshotSeq: seq,
    detailSeq: seq,
    bodyVersions: NO_VERSIONS,
    ...newRecord(state),
    historyRequest: null,
    historyItemSeq: {},
    missedSeq: -1,
    connection: pending ? 'connecting' : 'connected',
    agents: {},
    agentSteps: {},
    // Equal workspace fields keep their objects too, so a Thread switch does not wake every context reader.
    settings: same(state.settings, settings ?? DEFAULT_SETTINGS),
    usage: same(state.usage, usage ?? null),
    modelCalls: same(state.modelCalls, model_calls ?? null),
    doing: sameEntries(state.doing, doing ?? {}),
    saveError: save_error ?? '',
    unreadable: unreadable ?? '',
    diskLow: disk_low ?? null,
    nextRuns: same(state.nextRuns, next_runs ?? []),
  };
}
