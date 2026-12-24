// The subagents of the thread on screen: their state, the latest step of each, and the transcript of each one that the
// person opened. Frames that arrive while a transcript is read wait and are applied after it.

import type { Item, Subagent } from '../api';
import type { ActionOf, AgentTranscript, Frame, State } from '../state.ts';
import { withBodyVersion } from './bodies.ts';
import { frameChars, tooManyHeld, type HeldFrame } from './heldFrames.ts';
import { appendDelta, appendToolOutput, trimItems, upsert } from './items.ts';

const withTranscript = (state: State, agentId: string, transcript: AgentTranscript): State => ({
  ...state,
  agents: { ...state.agents, [agentId]: transcript },
});

export function agentLoading(state: State, action: ActionOf<'agent_loading'>): State {
  if (state.selectedId !== action.sessionId || state.detail?.id !== action.sessionId) return state;
  // What was loaded before stays on screen while the fresh copy is on its way (stale while loading).
  return withTranscript(state, action.agentId, {
    loading: true,
    snapshotSeq: state.agents[action.agentId]?.snapshotSeq ?? -1,
    items: state.agents[action.agentId]?.items ?? [],
    buffered: [],
    bufferedChars: 0,
  });
}

export function agentLoaded(state: State, action: ActionOf<'agent_loaded'>): State {
  if (state.selectedId !== action.sessionId || !state.agents[action.agentId]?.loading) return state;
  const detail = state.detail;
  const withAgent = detail ? { ...detail, subagents: upsert(detail.subagents, action.subagent) } : detail;
  const loaded = withTranscript({ ...state, detail: withAgent }, action.agentId, {
    loading: false,
    snapshotSeq: action.seq,
    items: action.items,
    buffered: [],
    bufferedChars: 0,
  });
  // The response and SSE may arrive in either order. Replay only events
  // after the server's snapshot, retaining their original order.
  return (state.agents[action.agentId]?.buffered ?? []).reduce(
    (next, frame) => withAgentFrame(next, action.agentId, frame),
    loaded,
  );
}

export function agentFailed(state: State, action: ActionOf<'agent_failed'>): State {
  if (state.selectedId !== action.sessionId || !state.agents[action.agentId]?.loading) return state;
  return withTranscript(state, action.agentId, failed(action.error));
}

const failed = (error: string): AgentTranscript => ({
  loading: false,
  snapshotSeq: -1,
  error,
  items: [],
  buffered: [],
  bufferedChars: 0,
});

export function agentUnloaded(state: State, action: ActionOf<'agent_unloaded'>): State {
  if (state.selectedId !== action.sessionId || !state.agents[action.agentId]) return state;
  const agents = { ...state.agents };
  delete agents[action.agentId];
  return { ...state, agents };
}

export function subagentsOlder(state: State, action: ActionOf<'subagents_older'>): State {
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

/** Older subagents go before the held ones; a held record is fresher than its recorded copy. */
export function withOlderSubagents(held: Subagent[], older: Subagent[]): Subagent[] {
  const known = new Set(held.map((s) => s.id));
  return [...older.filter((s) => !known.has(s.id)), ...held];
}

/** An item, text or tool output of a subagent. */
export function subagentOutputFrame(state: State, agentId: string, d: Frame<'item' | 'delta' | 'tool_output'>): State {
  const bumped = { ...state, detailSeq: d.seq };
  const next = withAgentFrame(d.name === 'item' ? withBodyVersion(bumped, d) : bumped, agentId, d);
  // A subagent's output that changes nothing here (its transcript is closed and its step the same) leaves the
  // state as it was, so nothing renders. Its seq need not be kept: later frames carry higher ones, and a detail
  // reply it no longer turns away resets every subagent transcript and step, all that such a frame changes.
  return next === bumped ? state : next;
}

/**
 * Routes subagent updates and buffers them during the transcript fetch. Metadata
 * stays live even before the transcript is opened. Frames already in the fetched
 * snapshot are ignored, including those delivered after the response.
 */
export function withAgentFrame(state: State, agentId: string, frame: HeldFrame): State {
  const a = state.agents[agentId];
  if (a && frame.seq <= a.snapshotSeq) return state;
  if (frame.name === 'subagent' && state.detail) {
    state = { ...state, detail: { ...state.detail, subagents: upsert(state.detail.subagents, frame.subagent) } };
  }
  state = withAgentStep(state, agentId, frame);
  if (!a || a.error) return state;
  if (a.loading) {
    const size = frameChars(frame);
    if (tooManyHeld(state, a.buffered, size))
      return withTranscript(
        state,
        agentId,
        failed('Too much output arrived while loading. Retry to load the latest transcript.'),
      );
    const items = frame.name === 'items_trimmed' ? applyFrame(a.items, frame, agentId) : a.items;
    return withTranscript(state, agentId, {
      ...a,
      items,
      buffered: [...a.buffered, frame],
      bufferedChars: a.bufferedChars + size,
    });
  }
  return withTranscript(state, agentId, { ...a, items: applyFrame(a.items, frame, agentId) });
}

/** Records what a subagent is doing now: a new item, or a streamed one whose kind changed. Deltas of the same item change nothing. */
function withAgentStep(state: State, agentId: string, frame: HeldFrame): State {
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

function applyFrame(items: Item[], frame: HeldFrame, agentId: string): Item[] {
  if (frame.name === 'item') return upsert(items, frame.item);
  if (frame.name === 'delta') return appendDelta(items, frame.item_id, frame.kind, frame.text, agentId);
  if (frame.name === 'tool_output') return appendToolOutput(items, frame.item_id, frame.text);
  if (frame.name === 'items_trimmed') return trimItems(items, frame.items, agentId);
  return items;
}
