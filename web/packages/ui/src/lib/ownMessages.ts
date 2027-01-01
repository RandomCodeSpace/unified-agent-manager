// The user's messages, for the rail beside the conversation (components/task/OwnMessagesRail.tsx): pure, so the unit
// tests run in node.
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
): OwnMessage[] {
  const sent = new Set(others);
  const texts = new Map(said.map((item) => [item.id, item.text]));
  const list: OwnMessage[] = [];
  for (const item of mergeOutline(outline?.filter(isRealUserTurn), loaded.filter(isRealUserTurn))) {
    // A damaged message has its own line in the conversation. It has no preview on the rail.
    const text = item.text || texts.get(item.id);
    if (text !== undefined && typeof text !== 'string') continue;
    if (!sent.has(item.id) && !uamSaid(text))
      list.push({
        id: item.id,
        time: item.time,
        text: item.text || (startOf(texts.get(item.id))?.slice(0, 160) ?? ''),
      });
  }
  return list;
}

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
