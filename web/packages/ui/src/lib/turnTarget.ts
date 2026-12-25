// The turn a Thread opens at: a search hit's, as the Copilot CLI's own index has it (GET /api/search). The index knows
// no message ID, so the page finds the message by when its turn ended and how it starts.
import type { Item, SearchTurn } from '../api';
import { isRealUserTurn } from './turnState.ts';

/** The search for a turn: which way the pages are read, once one was, and how many were. */
export interface TurnSearch {
  turn: SearchTurn;
  /** The words that the search found in it. */
  found: readonly string[];
  way?: 'older' | 'newer';
  pages: number;
}

const targets = new Map<string, TurnSearch>();
const listeners = new Set<() => void>();
function set(id: string, search: TurnSearch) {
  targets.set(id, search);
  listeners.forEach((l) => l());
}

/** Has the Thread `id` open at `turn`, where the search `found` these words, also when it is on screen already. */
export const openAtTurn = (id: string, turn: SearchTurn, found: readonly string[] = []) =>
  set(id, { turn, found, pages: 0 });
export const turnTarget = (id: string): TurnSearch | undefined => targets.get(id);
/** A page is read for it, in the direction `way`. */
export function turnPage(id: string, way: 'older' | 'newer') {
  const search = targets.get(id);
  if (search) set(id, { ...search, way, pages: search.pages + 1 });
}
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
/** What the index keeps of a message (internal/web/search): a longer one ends in "…" after so many characters. */
const KEPT = 200;
/** The most pages read for one turn: 2000 items. */
export const MAX_PAGES = 40;

const words = (text = '') => text.replace(/\s+/g, ' ').trim();
/** Whether `text` is the message the index has: all of it, or the start of a long one. */
const isMessage = (text: string, message: string) =>
  message.length > KEPT && message.endsWith('…') ? text.startsWith(message.slice(0, -1)) : text === message;

/** The message `id` and what the main agent and others said in its turn, that hold all the words that a search `found`. */
export function foundIn(items: readonly Item[], id: string, found: readonly string[]): Item[] {
  if (!found.length) return [];
  const main = items.filter((i) => !i.agent_id);
  const at = main.findIndex((i) => i.id === id);
  const next = main.findIndex((i, n) => n > at && isRealUserTurn(i));
  return main.slice(at, next < 0 ? undefined : next).filter((i) => {
    const text = i.kind === 'tool' || i.kind === 'reasoning' ? '' : (i.text ?? '').toLowerCase();
    return found.every((word) => text.includes(word.toLowerCase()));
  });
}

/**
 * The message of `items` that began the turn `search` is for; else which way to read on. Neither when it is not in the
 * conversation, as after a rewind. The way never turns: a turn longer than the pages held would be read to and fro. When
 * pages were read and the search ends without the message, `near` is the item held that is nearest to the turn's end.
 * `items` are the pages held, oldest first, and `more` says at which ends there are others.
 */
export function findTurn(
  items: readonly Item[],
  { turn, way, pages }: Omit<TurnSearch, 'found'>,
  more: { older: boolean; newer: boolean },
): { id?: string; read?: 'older' | 'newer'; near?: string } {
  const end = Date.parse(turn.ended_at);
  if (Number.isNaN(end)) return {};
  const message = words(turn.message);
  const main = items.filter((i) => !i.agent_id);
  const before = main.filter((i) => Date.parse(i.time) <= end);
  // The newest first.
  const near = before
    .filter((i) => i.kind === 'user')
    .slice(-NEAR)
    .reverse();
  const found = near.find((i) => isMessage(words(i.text), message));
  if (found) return { id: found.id };
  const last = items.at(-1);
  if (pages < MAX_PAGES) {
    if (way !== 'older' && more.newer && last && Date.parse(last.time) <= end) return { read: 'newer' };
    if (way !== 'newer' && more.older && near.length < NEAR) return { read: 'older' };
  }
  return way ? { near: (before.at(-1) ?? main[0])?.id } : {};
}
