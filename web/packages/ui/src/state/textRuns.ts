// A fast reply comes as many small frames of text. Those of one message that follow each other are joined into one, so
// that a long transcript is copied once and not for each word.

import type { UpdateData } from '../api';
import type { Frame, State } from '../state.ts';

type Streamed = Frame<'delta' | 'tool_output'>;

/** The frame at `at`, joined with those after it that continue its text; `last` is where the joined run ends. */
export function textRun(state: State, frames: UpdateData[], at: number): { frame: UpdateData; last: number } {
  const first = frames[at];
  let last = at;
  if (streamed(state, first)) while (last + 1 < frames.length && sameStream(frames[last], frames[last + 1])) last++;
  if (last === at) return { frame: first, last };
  // A run of one stream's text applies as one frame: each would be accepted as the first is, so only the text adds up.
  const text = frames
    .slice(at, last + 1)
    .map((f) => (f as Streamed).text)
    .join('');
  return { frame: { ...frames[last], text } as UpdateData, last };
}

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
    (next.name !== 'delta' || next.kind === (a as Frame<'delta'>).kind)
  );
}
