// The user's messages, for the rail beside the conversation (components/task/MessageRail.tsx), and where the rail's
// marks stand: pure, so the unit tests run in node.
import type { Item, OutlineItem, SessionDetail, TurnTiming } from '../api';
import { splitSpecKit } from './specKit.ts';
import { mergeOutline } from './subagents.ts';
import { isRealUserTurn } from './turnState.ts';

export interface OwnMessage {
  id: string;
  time: string;
  /** How it starts; empty when it has no text. */
  text: string;
}

export interface OwnMessages {
  list: readonly OwnMessage[];
  /** For each turn, by its message's id, the place in `list` of the user's last message up to it: -1 before the first. */
  place: ReadonlyMap<string, number>;
}

/** What UAM sent on its own, by its first words: its note after a restart in every wording it has had, the failures of the check gate, the next try of a failed turn, and the end of a budget. */
const UAM_SAID: [RegExp, NonNullable<TurnTiming['uam_prompt']> | 'check' | 'retry'][] = [
  [/^UAM restarted while you were waiting for my answer\./, 'resume_answer'],
  [/^UAM restarted while you were waiting for permission\./, 'resume_permission'],
  [/^UAM restarted during your last turn\./, 'resume'],
  [/^UAM restarted while your background work was running\./, 'resume'],
  [/^\[uam\] check gate: /, 'check'],
  [/^uam: this Thread reached the spending limit its owner set\./, 'wrap'],
  [/^Continue where you stopped; the last turn hit (?:a rate|the context) limit\.$/, 'retry'],
];
/** What a message is for that UAM sent on its own, when its turn is not marked (`uam_prompt`). */
export const uamSaid = (text = '') => UAM_SAID.find(([words]) => words.test(text))?.[1];

/** The messages that UAM or another thread started a turn with, by id. */
export const othersMessages = (timings: SessionDetail['turn_timings'] = []): string[] =>
  timings.flatMap((t) => (t.user_item_id && (t.peer || t.woke || t.ci || t.uam_prompt) ? [t.user_item_id] : []));

/**
 * The messages the user started a turn with, oldest first: the loaded ones, and those the service lists before their
 * page is loaded. What UAM or another thread sent (`others`) is no message of the user's, and a steer joined a running
 * turn. `loaded` may be the index, which has no text: `said` are the loaded messages themselves.
 */
export function ownMessages(
  outline: readonly OutlineItem[] | undefined,
  loaded: readonly Item[],
  others: readonly string[] = [],
  said: readonly Item[] = loaded,
): OwnMessages {
  const sent = new Set(others);
  const texts = new Map(said.map((item) => [item.id, item.text]));
  const list: OwnMessage[] = [];
  const place = new Map<string, number>();
  for (const item of mergeOutline(outline?.filter(isRealUserTurn), loaded.filter(isRealUserTurn))) {
    if (!sent.has(item.id) && !uamSaid(item.text || texts.get(item.id)))
      list.push({
        id: item.id,
        time: item.time,
        text: item.text || (startOf(texts.get(item.id))?.slice(0, 160) ?? ''),
      });
    place.set(item.id, list.length - 1);
  }
  return { list, place };
}

/** The drawn turns, in order: each message by its id, and "reply" where something stands under it. */
export function drawnTurns(items: readonly Item[]): string[] {
  const turns: string[] = [];
  for (const item of items)
    if (isRealUserTurn(item)) turns.push(item.id);
    else if (item.kind !== 'notice' && turns.at(-1) !== REPLY) turns.push(REPLY);
  return turns;
}
const REPLY = 'reply';

/**
 * The start of a message and of the reply that ends its turn, from the items that are loaded; undefined for what they
 * do not hold. A message whose page is loaded has more than the outline's first line.
 */
export function messageStart(items: readonly Item[], id: string): { text?: string; reply?: string } {
  const at = items.findIndex((item) => item.id === id);
  if (at < 0) return {};
  let reply: string | undefined;
  for (let i = at + 1; i < items.length && !isRealUserTurn(items[i]); i++)
    if (items[i].kind === 'assistant' && items[i].text?.trim()) reply = items[i].text;
  return { text: startOf(items[at].text), reply: startOf(reply) };
}

/** The start of `text` in one line, without the part for Spec Kit and the marks of Markdown that only mean something drawn. */
const startOf = (text: string | undefined) =>
  (text && (splitSpecKit(text)?.own ?? text))
    ?.slice(0, 600)
    .replace(/^\s*(?:#{1,6}|[-*>]|```\w*)\s*/gm, '')
    .replace(/[*`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim() || undefined;

/** The most px between two marks, and the fewest: below it, neighbours share one. */
const PITCH = 10;
const TIGHT = 4;

/** How many marks stand for `count` messages in `room` px, and the px from one to the next. */
export function railMarks(count: number, room: number): { marks: number; pitch: number } {
  const pitch = Math.max(TIGHT, Math.min(PITCH, Math.floor(room / Math.max(1, count))));
  return { marks: Math.min(count, Math.max(0, Math.floor(room / pitch))), pitch };
}

/** The mark message `index` of `count` shares with its neighbours. */
export const markOf = (index: number, count: number, marks: number) => Math.floor((index * marks) / count);

/** The message at `y` px of a rail `length` px long: each has its own part of it, however few marks there are. */
export const messageAt = (y: number, count: number, length: number) =>
  Math.max(0, Math.min(count - 1, Math.floor((y / length) * count)));
