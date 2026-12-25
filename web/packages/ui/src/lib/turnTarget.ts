// The turn a Thread opens at: a search hit's, as the Copilot CLI's own index has it (GET /api/search). The index knows
// no message ID, so the page finds the message by when its turn ended and how it starts.
import type { Item, SearchResults, SearchTurn } from '../api';
import { isRealUserTurn } from './turnState.ts';

/** What a search shows of a hit: a piece of the conversation as plain text, with its own words marked. */
export type Passage = SearchResults['hits'][number]['snippet'];

/** The search for a turn: which way the pages are read, once one was, and how many were. */
export interface TurnSearch {
  turn: SearchTurn;
  /** What the search found in it. */
  found: Passage;
  way?: 'older' | 'newer';
  pages: number;
}

const targets = new Map<string, TurnSearch>();
const listeners = new Set<() => void>();
function set(id: string, search: TurnSearch) {
  targets.set(id, search);
  listeners.forEach((l) => l());
}

/** Has the Thread `id` open at `turn`, where the search `found` this, also when it is on screen already. */
export const openAtTurn = (id: string, turn: SearchTurn, found: Passage = []) => set(id, { turn, found, pages: 0 });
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

/** Only the words of a text: the index has it without the marks of its Markdown. */
const bare = (text = '') => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

/**
 * Where in the turn of message `id` the search `found` its passage: the message, or what the main agent or another said,
 * that has the passage as it is, else the one with the most of its words. It has all words of the search.
 */
export function foundIn(items: readonly Item[], id: string, found: Passage): Item | undefined {
  const marked = found.flatMap((part) => (part.match ? [bare(part.text)] : []));
  if (!marked.length) return undefined;
  const passage = bare(found.map((part) => part.text).join(''));
  const main = items.filter((i) => !i.agent_id);
  const at = main.findIndex((i) => i.id === id);
  const next = main.findIndex((i, n) => n > at && isRealUserTurn(i));
  let best: { item: Item; words: number } | undefined;
  for (const item of main.slice(at, next < 0 ? undefined : next)) {
    const text = item.kind === 'tool' || item.kind === 'reasoning' ? '' : bare(item.text);
    if (!marked.every((words) => text.includes(words))) continue;
    if (text.includes(passage)) return item;
    const words = passage.split(' ').filter((word) => text.includes(word)).length;
    if (!best || words > best.words) best = { item, words };
  }
  return best?.item;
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
