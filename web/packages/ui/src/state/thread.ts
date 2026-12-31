// The thread on screen: which one is selected, its whole detail when it arrives, and the facts beside its messages
// (requests, queue, plan, tasks). Its messages as they stream are in transcript.ts.

import { initialWindow } from '../lib/historyState.ts';
import type { Interaction, SessionDetail } from '../api';
import type { ActionOf, Frame, State } from '../state.ts';
import { upsert } from './items.ts';
import { withSession } from './lists.ts';

export function threadSelected(state: State, action: ActionOf<'select'>): State {
  if (action.id === state.selectedId) return action.id ? { ...state, chosen: state.chosen + 1 } : state;
  const cached =
    action.cached?.id === action.id && action.cached.representation === 'compact-v1' && action.cached.epoch
      ? action.cached
      : undefined;
  const previous = action.id ? (cached ?? state.detail ?? state.previous) : null;
  return {
    ...state,
    selectedId: action.id,
    detail: null,
    previous,
    previousCached: !!cached,
    held: previous,
    since: action.since,
    connection: state.connection === 'connected' ? 'connecting' : state.connection,
    detailSeq: -1,
    bodyVersions: {},
    detailGeneration: state.detailGeneration + 1,
    // The thread before stays on screen with what its subagents did, until this one comes.
    agents: cached ? {} : state.agents,
    agentSteps: cached ? {} : state.agentSteps,
    historyRequest: null,
    historyItemSeq: {},
    itemSeq: -1,
  };
}

export function threadArrived(state: State, action: ActionOf<'thread'>): State {
  const { seq, session } = action.data;
  // A frame for a Thread left since: the watch of the selected one follows it on the stream.
  if ((session?.id ?? null) !== state.selectedId) return state;
  // As a snapshot's detail; the workspace and snapshotSeq stay, as every frame up to seq reached them on this stream.
  return {
    ...state,
    detail: session && initialWindow(session, state.detail ?? state.previous),
    previous: null,
    previousCached: false,
    held: null,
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

export function detailLoaded(state: State, action: ActionOf<'detail_loaded'>): State {
  const detail = initialWindow(action.detail, state.detail ?? state.previous);
  if (detail.id !== state.selectedId || detail.seq === undefined || detail.seq <= state.detailSeq) return state;
  // A reply started before navigation cannot activate a cached revisit.
  if (state.previousCached && !state.detail) return state;
  if (state.detail?.epoch && detail.epoch && detail.epoch !== state.detail.epoch) return state;
  return {
    ...withSession(state, detail),
    detail,
    previous: null,
    previousCached: false,
    held: null,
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

/** The service read the recorded history again: the messages and subagents are replaced, the thread's other facts stay. */
export function historyFrame(state: State, detail: SessionDetail, d: Frame<'history'>): State {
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
}

/** The thread on screen with some of its facts replaced. */
export function withFacts(state: State, detail: SessionDetail, facts: Partial<SessionDetail>): State {
  return { ...state, detail: { ...detail, ...facts } };
}

/** A question, permission or plan of the thread on screen, from the answer to an HTTP request. */
export function upsertInteraction(state: State, sessionId: string, interaction: Interaction): State {
  const detail = state.detail;
  if (detail?.id !== sessionId) return state;
  return withFacts(state, detail, { interactions: upsert(detail.interactions, interaction) });
}

/** The same from the stream. */
export function interactionFrame(state: State, detail: SessionDetail, { interaction }: Frame<'interaction'>): State {
  // Match upsertInteractionLocked. Replaying a request after its answer cannot make it actionable again.
  if (
    interaction.state === 'pending' &&
    detail.interactions.some((ix) => ix.id === interaction.id && ix.time === interaction.time && ix.state !== 'pending')
  )
    return state;
  return withFacts(state, detail, { interactions: upsert(detail.interactions, interaction) });
}

/** `v` in a list that has a limit: the service names the entry that leaves for it. */
export function upsertEvicting<T extends { id: string }>(list: T[] | undefined, v: T, evicted?: string): T[] {
  return upsert(
    (list ?? []).filter((x) => x.id !== evicted),
    v,
  );
}
