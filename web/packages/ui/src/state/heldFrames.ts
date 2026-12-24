// Frames that arrive while the page reads a part of the history (historyPages.ts) or a subagent's transcript
// (subagents.ts) wait there and are applied to what the read brings. Here is how many may wait: with more, the read ends
// with an error and a way to try again.

import type { UpdateData } from '../api';
import type { State } from '../state.ts';

export type HeldFrame = Extract<UpdateData, { name: 'item' | 'delta' | 'tool_output' | 'subagent' | 'items_trimmed' }>;

// A stalled HTTP fetch must not retain an unlimited stream. Retry from a fresh
// snapshot on overflow; dropping individual deltas would corrupt the transcript.
const MAX_HELD_FRAMES = 256;
// Reserve the other 2 MiB for detail-stream page hydration.
const MAX_HELD_CHARS = 2 * 1024 * 1024;

export const frameChars = (frame: HeldFrame) => JSON.stringify(frame).length * 2;

/** Whether one more frame of this size is too much for the read that holds `held`, or for all reads together. */
export function tooManyHeld(state: State, held: HeldFrame[], size: number): boolean {
  const chars =
    (state.historyRequest?.bufferedChars ?? 0) +
    Object.values(state.agents).reduce((sum, agent) => sum + agent.bufferedChars, 0);
  return held.length >= MAX_HELD_FRAMES || chars + size > MAX_HELD_CHARS;
}
