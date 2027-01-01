// The thread on screen: which one is selected, its whole detail when it arrives, and the facts beside its messages
// (requests, queue, plan, tasks). Its messages as they stream are in transcript.ts.

import { initialWindow } from '../lib/historyState.ts';
import type { Interaction, SessionDetail } from '../api';
import type { ActionOf, Frame, State } from '../state.ts';
import { NO_VERSIONS } from './bodies.ts';
import { upsert } from './items.ts';
import { withSession } from './lists.ts';
import { newSince, resumed } from './resume.ts';

/** What is empty is always the same object, so that nothing is drawn for it. */
const NOTHING = {};

/** A record that the page did not have before has a number of its own: what was read for another one is not for it. */
export const newRecord = ({ generations }: State) => ({
  generations: generations + 1,
  detailGeneration: generations + 1,
});

export function threadSelected(state: State, action: ActionOf<'select'>): State {
  if (action.id === state.selectedId) return action.id ? { ...state, chosen: state.chosen + 1 } : state;
  const kept = action.cached;
  const cached =
    kept?.detail.id === action.id && kept?.detail.representation === 'compact-v1' && kept.detail.epoch
      ? kept.detail
      : undefined;
  const previous = action.id ? (cached ?? state.detail ?? state.previous) : null;
  return {
    ...state,
    selectedId: action.id,
    chosen: state.chosen + 1,
    detail: null,
    previous,
    previousCached: !!cached,
    held: previous,
    since: action.since,
    connection: state.connection === 'connected' ? 'connecting' : state.connection,
    detailSeq: -1,
    bodyVersions: NO_VERSIONS,
    ...newRecord(state),
    ...(cached && kept?.generation !== undefined ? { detailGeneration: kept.generation } : {}),
    // The thread before stays on screen with what its subagents did, until this one comes.
    agents: cached ? NOTHING : state.agents,
    agentSteps: cached ? (kept?.agentSteps ?? NOTHING) : state.agentSteps,
    historyRequest: null,
    historyItemSeq: {},
    missedSeq: -1,
  };
}

/** The latest steps of the subagents of which nothing new came while another thread was on screen. */
const stillTrue = ({ agentSteps, previous }: State, { subagents }: SessionDetail) => {
  const all = Object.entries(agentSteps);
  const still = all.filter(([id]) => {
    const now = subagents.find((one) => one.id === id);
    return now && previous?.subagents.includes(now);
  });
  return still.length === all.length ? agentSteps : Object.fromEntries(still);
};

export function threadArrived(state: State, action: ActionOf<'thread'>): State {
  const { seq, session } = action.data;
  // A frame for a Thread left since: the watch of the selected one follows it on the stream.
  if ((session?.id ?? null) !== state.selectedId) return state;
  const back = session && state.previousCached && state.previous && resumed(state.previous, session);
  // As a snapshot's detail; the workspace and snapshotSeq stay, as every frame up to seq reached them on this stream.
  return {
    ...state,
    detail: back || (session && initialWindow(session, state.detail ?? state.previous)),
    previous: null,
    previousCached: false,
    held: null,
    detailSeq: seq,
    bodyVersions: back ? newSince(state.previous!, back, seq) : NO_VERSIONS,
    ...(back ? {} : newRecord(state)),
    historyRequest: null,
    historyItemSeq: {},
    missedSeq: -1,
    connection: 'connected',
    agents: NOTHING,
    agentSteps: back ? stillTrue(state, back) : NOTHING,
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
    bodyVersions: NO_VERSIONS,
    ...newRecord(state),
    agents: NOTHING,
    agentSteps: NOTHING,
    historyRequest: null,
    historyItemSeq: {},
    missedSeq: -1,
  };
}

/** The service read the recorded history again: the messages and subagents are replaced, the thread's other facts stay. */
export function historyFrame(state: State, detail: SessionDetail, d: Frame<'history'>): State {
  return {
    ...state,
    bodyVersions: NO_VERSIONS,
    ...newRecord(state),
    detail: initialWindow({
      ...detail,
      seq: d.seq,
      history: d.history,
      outline: d.outline,
      history_reason: d.history_reason,
      history_before: d.history_before,
      history_truncated: d.history_truncated,
      items: d.items,
      interactions: d.interactions ?? detail.interactions,
      subagents: d.subagents,
      subagents_before: d.subagents_before,
    }),
    agents: NOTHING,
    agentSteps: NOTHING,
    historyRequest: null,
    historyItemSeq: {},
    missedSeq: -1,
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
