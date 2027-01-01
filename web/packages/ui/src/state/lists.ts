// The projects and threads in the sidebar and on Home: one comes, changes or goes. What a thread's row says is also
// put into the thread on screen.

import type { Project, SessionDetail, SessionSummary } from '../api';
import type { Frame, State } from '../state.ts';
import { upsert } from './items.ts';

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
  thread_group: 1,
  routine_id: 1,
  pinned: 1,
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
  setup_spec_kit: 1,
  stop_reason: 1,
  failure_kind: 1,
  retry: 1,
  queued: 1,
  queue_paused: 1,
  sending: 1,
  waiting: 1,
  computer: 1,
  state: 1,
  state_detail: 1,
  interrupted_at: 1,
  open: 1,
  pending: 1,
  artifacts: 1,
  artifacts_revision: 1,
  ask: 1,
  denied: 1,
  grants_cleared_at: 1,
  event_at: 1,
  created_at: 1,
  updated_at: 1,
  owner_at: 1,
  capabilities: 1,
} satisfies Record<keyof SessionSummary, 1>) as (keyof SessionSummary)[];

/** A thread's row, also taken into the thread on screen when it is that one. */
export function withSession(state: State, s: SessionSummary): State {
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

export function sessionFrame(state: State, d: Frame<'session'>): State {
  if (d.session.id === state.selectedId) {
    if (d.seq <= state.detailSeq) return state;
    state = { ...state, detailSeq: d.seq };
  }
  return withSession(state, d.session);
}

export function upsertSession(state: State, session: SessionSummary): State {
  // An HTTP reply can land after live frames that already carry a newer state.
  const current = state.sessions.find((s) => s.id === session.id);
  if (current && Date.parse(session.updated_at) < Date.parse(current.updated_at)) return state;
  return withSession(state, session);
}

export function removeSession(state: State, id: string): State {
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
      held: null,
      agents: {},
      historyRequest: null,
      historyItemSeq: {},
    };
  return { ...state, sessions, previous, previousCached: !!previous && state.previousCached };
}

const NAMES = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** The order of every list of Projects: No Project first, then by name. */
export function inNameOrder<P extends Pick<Project, 'id' | 'name' | 'dir' | 'scratch'>>(projects: readonly P[]): P[] {
  return [...projects].sort(
    (a, b) =>
      Number(!!b.scratch) - Number(!!a.scratch) ||
      NAMES.compare(a.name, b.name) ||
      NAMES.compare(a.dir, b.dir) ||
      (a.id < b.id ? -1 : 1),
  );
}

export function upsertProject(state: State, project: Project): State {
  return { ...state, projects: inNameOrder(upsert(state.projects, project)) };
}

export function removeProject(state: State, id: string): State {
  // The server also sends session_removed for each of its tasks; dropping them here keeps
  // the rail consistent if those frames were coalesced away.
  const gone = state.sessions.filter((s) => s.project_id === id).map((s) => s.id);
  const next = gone.reduce((st, sid) => removeSession(st, sid), state);
  return { ...next, projects: next.projects.filter((p) => p.id !== id) };
}
