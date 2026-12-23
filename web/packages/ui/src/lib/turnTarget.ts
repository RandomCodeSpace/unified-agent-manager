// The turn a Thread opens at: a search hit's, as the Copilot CLI's own index has it (GET /api/search). The index knows
// no message ID, so the page finds the message by when its turn ended and how it starts.
import type { Item, SearchTurn } from '../api';

const targets = new Map<string, SearchTurn>();
const listeners = new Set<() => void>();

/** Has the Thread `id` open at `turn`, also when it is on screen already. */
export function openAtTurn(id: string, turn: SearchTurn) {
  targets.set(id, turn);
  listeners.forEach((l) => l());
}
export const turnTarget = (id: string): SearchTurn | undefined => targets.get(id);
/** The Thread goes to its turn now, once, or the reader went elsewhere. */
export function takeTurnTarget(id: string) {
  if (targets.delete(id)) listeners.forEach((l) => l());
}
export function onTurnTarget(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How many messages before the turn's end may be its own: those sent while it ran, and the next, which the CLI can note a moment before the end. */
const NEAR = 4;
const START = 80;

const words = (text = '') => text.replace(/\s+/g, ' ').trim();
function sameStart(a: string, b: string): boolean {
  const n = Math.min(a.length, b.length, START);
  return n > 0 ? a.slice(0, n) === b.slice(0, n) : a === b;
}

/**
 * The message of `items` that began `turn`; else which way to read on, or neither when it is not in the conversation,
 * as after a rewind. `items` are the pages held, oldest first, and `more` says at which ends there are others.
 */
export function findTurn(
  items: readonly Item[],
  turn: SearchTurn,
  more: { older: boolean; newer: boolean },
): { id?: string; read?: 'older' | 'newer' } {
  const end = Date.parse(turn.ended_at);
  if (Number.isNaN(end)) return {};
  const message = words(turn.message);
  // The newest first.
  const near = items
    .filter((i) => i.kind === 'user' && !i.agent_id && Date.parse(i.time) <= end)
    .slice(-NEAR)
    .reverse();
  const found = near.find((i) => sameStart(words(i.text), message));
  if (found) return { id: found.id };
  const last = items.at(-1);
  if (more.newer && last && Date.parse(last.time) <= end) return { read: 'newer' };
  return more.older && near.length < NEAR ? { read: 'older' } : {};
}
