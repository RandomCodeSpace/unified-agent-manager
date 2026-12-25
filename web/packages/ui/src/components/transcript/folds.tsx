// What of a turn goes into its details once it ended: the agent's short remarks, the answer to another Thread, a visual's
// caption, and a failure that a later try made good. And the turn itself, as its block is told of it.
import { useState } from 'react';
import type { Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import { plainWords, proseOnly } from '../../lib/richMarkdown';
import { sameData, sameProps, type SameRules } from '../../lib/sameProps';
import { callProduct, type Entry, type TurnRecord } from '../../lib/transcript';
import { askedBy, type Began } from './news';
import { sameEntries, sameList, type ReplyEnd, type TurnEnding } from './shared';

/** One turn of a block: what a message started, with what the provider went on with on its own after it. */
export interface BlockTurn {
  /** Its message's id, "start" before any. */
  key: string;
  /** What the service recorded of it, also while its message is on an earlier page. */
  record?: TurnRecord;
  entries: Entry[];
  timing?: TurnTiming;
  /** It has not ended. */
  open: boolean;
  showEnd: boolean;
  live: boolean;
  liveSince: number;
  streamingId?: string;
  /** The main agent's last reply in the turn. */
  lastReply?: Item;
  /** The turn's end, once a reply ends it. */
  end?: ReplyEnd;
  /** The reply that ends the turn, once it has ended. */
  final?: string;
  /** Its last call came after that reply. */
  acted: boolean;
  /** The owner wrote in it while it ran. */
  steered: boolean;
  /** Texts before that one that answered too: the turn was over, and the provider went on by itself later. */
  answers: Item[];
  /** What began the turn, when the owner did not. */
  began?: Began;
  spawned: Subagent[];
  calls?: number;
}

/** A verdict on a main-agent reply held whole, kept while its text is unchanged: the parse runs once per reply. */
function verdict(of: (text: string) => boolean) {
  const known = new WeakMap<Item, { text: string; is: boolean }>();
  return (item: Item): boolean => {
    if (item.kind !== 'assistant' || item.agent_id || item.clipped || !item.text) return false;
    let held = known.get(item);
    if (held?.text !== item.text) known.set(item, (held = { text: item.text, is: of(item.text) }));
    return held.is;
  };
}
const isNote = verdict(proseOnly);
/** The most characters of a remark that folds. */
const REMARK = 300;
const isRemark = verdict((text) => text.trim().length <= REMARK && plainWords(text));

/** The texts of the main agent. */
const textsOf = (entries: Entry[]) =>
  entries.flatMap(({ item }) => (item?.kind === 'assistant' && !item.agent_id ? [item] : []));

/**
 * The short remarks between the steps of work that ended with an answer: all but its last text, after which no call
 * came. With the `final` one on a later page, all of these are before it.
 */
function remarks(entries: Entry[], final?: string): Item[] {
  const texts = textsOf(entries);
  const last = final ? texts.find((t) => t.id === final) : texts.at(-1);
  const after = last ? entries.slice(entries.findIndex((e) => e.item === last) + 1) : [];
  return after.some((e) => e.item?.kind === 'tool') ? [] : texts.filter((t) => t !== last && isRemark(t));
}

/**
 * What folds, by name, so that nothing moves for a reader who is further up (`hold`): what stood in the conversation
 * stays there, and what was folded stays folded, until the end of the conversation is in view again.
 */
export function useSteady(folds: ReadonlyMap<string, boolean>, hold: boolean): ReadonlyMap<string, boolean> {
  const [steady, setSteady] = useState(folds);
  const next = hold ? new Map([...folds].map(([name, is]) => [name, steady.get(name) ?? is])) : folds;
  if (next.size !== steady.size || [...next].some(([name, is]) => steady.get(name) !== is)) setSteady(next);
  return next;
}

// Older agents often followed a visual with a receipt or a list of readings. Only fold a whole
// caption immediately after a successful call. A warning or explanation stays in the conversation.
const published =
  /^(?:re)?published(?: again| v(?:ersion )?\d+(?: with build \d+)?| (?:the |an? )?(?:(?:interactive|html|module) )?(?:site|page|report|dashboard))?\.?$/i;
const reading = /^[\p{L}][\p{L}\d -]*(?: is |: )\d[\d,.]*%?(?: of [\d,]+)?(?: tokens?)?(?: \([\d.]+%\))?$/iu;
function visualCaption(entries: Entry[], reply: Item): boolean {
  if (entries.at(-1)?.item !== reply || reply.partial || reply.clipped || !reply.text || reply.text.length > 240)
    return false;
  const call = entries.at(-2)?.item;
  if (!call || call.agent_id) return false;
  const product = callProduct(call);
  if (product !== 'artifact' && product !== 'chart') return false;
  const text = reply.text.trim();
  if (/^done\.?$/i.test(text)) return true;
  if (product === 'artifact') return published.test(text);
  if (/^here(?: is|'s) (?:the|your) (?:chart|graph)\.?$/i.test(text)) return true;
  const readings = text.replace(/\.$/, '').split(/\.\s+/);
  return readings.length > 1 && readings.every((part) => reading.test(part));
}

// Unlabelled assistant messages may be findings, decisions or files. Match only whole,
// routine sentences. A second sentence, a link or any qualification stays in the answer.
const busy =
  /^(?:I['’]m )?(?:looking further|working on it|testing|building|verifying|running (?:the )?(?:tests|checks|build)|checking (?:the )?(?:files|logs|build|tests))(?: now)?$/i;
const checkpoint =
  /^(?:(?:step|pass) (?:one|two|three|four|five|\d+)|(?:first|second|third|fourth|fifth) (?:step|pass)) (?:done|complete)$/i;
function routine(text: string) {
  const words = text.replace(/(?:\.\.\.|\.|…)$/, '');
  return busy.test(words) || checkpoint.test(words);
}

/** Keep a final reply, a partial stream and any uncertain text in place. Exact repeated
 * prose can share one visible copy only within the same uninterrupted exchange.
 * Activity keeps each original, at its own time, even when the text repeats. */
function progressNotes(entries: Entry[], final?: string): Set<Item> {
  const notes = new Set<Item>();
  const later = new Set<string>();
  let followed = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const { item } = entries[i];
    if (item?.kept_cache) continue;
    if (!item || item.kind === 'user' || item.kind === 'notice') {
      later.clear();
      followed = false;
    } else if (item.kind === 'tool' || item.kind === 'reasoning') {
      followed = true;
    } else if (
      item.kind === 'assistant' &&
      !item.agent_id &&
      !item.partial &&
      !item.clipped &&
      item.text &&
      item.text.length <= 512 &&
      !item.plan &&
      !item.completion
    ) {
      const text = item.text.trim();
      if (item.id !== final && (later.has(text) || ((followed || final) && routine(text))) && isNote(item))
        notes.add(item);
      later.add(text);
      followed = true;
    }
  }
  return notes;
}

/** Whether UAM tried the turn at `at` again and it went well then: how it ended before is only in its details. */
export function madeGood(turns: BlockTurn[], at: number, ending?: TurnEnding): boolean {
  const next = turns[at + 1];
  if (!next?.began || !('uam' in next.began) || next.began.uam[0].kind !== 'retry') return false;
  const last = at + 2 === turns.length;
  return (next.timing?.state === 'completed' && !(last && ending)) || madeGood(turns, at + 1, ending);
}
/** What the provider said of a failure. */
export const isError = (item: Item) => item.kind === 'notice' && !!item.text?.startsWith('Error: ');

const SAME_TURN: SameRules<BlockTurn> = {
  record: (a, b) => a?.own === b?.own,
  entries: sameEntries,
  answers: sameList,
  began: sameData,
  // Rebuilt with every history page (the identity index grows); only this reply's subagents and their tones draw here.
  spawned: sameList,
};
export const sameTurn = (a: BlockTurn, b: BlockTurn) => sameProps(a, b, SAME_TURN);
type Peers = ReadonlyMap<string, TurnPeer> | undefined;
export const samePeers = (turns: BlockTurn[]) => (x: Peers, y: Peers) =>
  turns.every((t) => t.entries.every(({ item }) => item?.kind !== 'user' || x?.get(item.id) === y?.get(item.id)));

/**
 * What `of` makes of a turn, kept while the turn and all else that it is told are the same: while the last turn of a
 * block streams, the turns before it are not read again.
 */
export function kept<Told extends { turn: BlockTurn }, Out>(of: (told: Told) => Out): (told: Told) => Out {
  const made = new WeakMap<object, { told: Told; out: Out }>();
  return (told) => {
    const [first] = told.turn.entries;
    if (!first) return of(told);
    const by = first.item ?? first.interaction;
    const held = made.get(by);
    const rules = { turn: sameTurn, folded: sameList, peers: samePeers([told.turn]) };
    if (held && sameProps(held.told, told, rules as SameRules<Told>)) return held.out;
    const out = of(told);
    made.set(by, { told, out });
    return out;
  };
}

/** What of a turn goes into its details: its texts that fold, and its last one when that only names the visual before it (`caption`). `answers`: it only answers another Thread. */
export const foldsOf = kept(
  (told: { turn: BlockTurn; sessionId: string; agentId?: string; runs: boolean; ending?: TurnEnding }) => {
    const { turn, sessionId, agentId, runs, ending } = told;
    const { entries, timing, began, final, lastReply } = turn;
    // The agent's short remarks go there once their work ended with an answer: while the agent goes on after its
    // subagents, that is the work before. The answer to another Thread goes there whole.
    const texts = textsOf(entries);
    const over = !agentId && !ending && (!timing || timing.state === 'completed');
    const goesOn = turn.live || runs;
    const answers =
      over &&
      !!askedBy(began) &&
      !!final &&
      !goesOn &&
      // Its answer is also for the owner when they wrote in it too.
      !turn.steered;
    if (answers) return { texts, folds: texts, answers, caption: false };
    const done = goesOn ? entries.filter(({ item }) => item && Date.parse(item.time) < turn.liveSince) : entries;
    const answered = !!final && !turn.acted;
    const folds = [...progressNotes(entries, final), ...(over && (goesOn || answered) ? remarks(done, final) : [])];
    return {
      texts,
      folds: folds.filter((text) => !turn.answers.includes(text)),
      answers,
      caption:
        !!sessionId &&
        !agentId &&
        !!lastReply &&
        lastReply.id === final &&
        (!timing || timing.state === 'completed') &&
        visualCaption(entries, lastReply),
    };
  },
);
