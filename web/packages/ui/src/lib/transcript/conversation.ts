// What stands in a conversation, as data: the owner's messages, and between two of them one block with the turn that the
// message started and those that UAM or other agents started after it.
import type { ChildThread, ForkWake, Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import { groupIdentities } from '../historyState.ts';
import { othersMessages, uamSaid } from '../ownMessages.ts';
import { parentMap, replyIndex } from '../subagents.ts';
import { isRealUserTurn, turnState } from '../turnState.ts';
import { completedDuration, foregroundItems, scratchPlan, showTurnEnd } from './activity.ts';
import { endedSubagents, endsOf, joinEnds, readBefore, type ThreadArrival } from './arrivals.ts';
import { answersBefore, blockOwners, promptBefore, turnMarks, turnRecords } from './blocks.ts';
import type { BlockTurn } from './folds.ts';
import { linkInteractions, mergeByTime, type Entry, type Links } from './interactions.ts';
import type { Began, UamPromptTurn } from './news.ts';
import { CHECK_GATE, RESUME_WARNING, isUamNotice, leadingNotes, onCards, wakeNews, wokeAs } from './notes.ts';
import { replyEnds, sameList, type TurnEnding } from './turns.ts';

export interface Conversation {
  items: Item[];
  /** All known items of the Thread, also of pages that are not loaded: they have no texts. */
  identityItems?: Item[];
  liveItems?: Item[];
  turnTimings?: TurnTiming[];
  /** The wake turns a branch inherited: their prompts are no message of the owner's here too. */
  forkWakes?: ForkWake[];
  steeredPeers?: { id: string; peer: TurnPeer }[];
  /** The Threads this one started: each has a card in the details of the turn that started it. */
  childThreads?: ChildThread[];
  /** The Task's requests; the decided ones join the turns, the pending ones stay cards. */
  interactions: Interaction[];
  /** The Task's subagents; a subagent's own transcript has none. */
  subagents: Subagent[];
  /** Which reply spawned which subagent; read of the items without it. */
  replies?: ReturnType<typeof replyIndex>;
  /** The provider's scratch plan file; its edits are not the turn's changed files. */
  planPath?: string;
  /** The Task's directory. */
  workdir: string;
  /** The transcript of this subagent. */
  agentId?: string;
  /** The provider still holds the turn, so pending tools may still report. */
  live: boolean;
  /** A turn is running (not merely waiting for the user): the last item is still streaming. */
  working: boolean;
  /** The event stream is up: a turn timing marked unknown is then one the service cut off, not one this page lost track of. */
  connected?: boolean;
  /** The window ends at the live tail: its last turn is the Thread's latest. */
  liveCard?: boolean;
  /** The reader is at the end of the conversation. Further up, nothing that stands in the last turn folds. */
  atEnd?: boolean;
  /** How the Thread's last turn ended early: said once, on that turn's end line. */
  ending?: TurnEnding;
}

/** The turns between a message of the owner and the next. */
export interface Block {
  /** Names the block, also while earlier turns of it load. */
  id: string;
  turns: BlockTurn[];
  /** The records of its turns that are on other pages. */
  away: TurnTiming[];
  /** Its turns as one; the running one while it runs. */
  timing?: TurnTiming;
  /** The Thread's running turn is in it: its line says it works. */
  runs: boolean;
  /** It ends with the Thread's latest turn, at the live tail. */
  latest: boolean;
  /** How many subagents ended in it, in words. */
  subagentsEnded: string;
  /** The reader is further up: nothing that stands in the conversation folds. */
  hold: boolean;
  /** How the Thread's last turn ended early, when it did. */
  ending?: TurnEnding;
}

export type Part =
  | {
      kind: 'message';
      item: Item;
      /** Its turn, while no reply ended it: the side questions of the turn stand at the message then. */
      asideTurn?: string;
    }
  /** A turn with nothing in it. */
  | { kind: 'empty'; key: string; runs: boolean; timing?: TurnTiming; empty: boolean; ending?: TurnEnding }
  | { kind: 'block'; block: Block };

export interface Parts {
  parts: Part[];
  /** The last block runs. */
  running: boolean;
  /** Requests by the call they sit on. */
  approvals: Links['linked'];
  /** The messages of other Threads, by item. */
  peers: ReadonlyMap<string, TurnPeer>;
  /** The started Threads that have a card, and the lines of uam's own commands: a note of the same is not drawn (`cardedNote`). */
  carded: ReadonlySet<string>;
  /** The started Threads, by the call that did. */
  started: ReadonlyMap<string, ChildThread>;
  subagentOf: (item: Item) => Subagent | undefined;
  scratch?: (path: string) => boolean;
}

const NONE: never[] = [];

/** `of`, which gives its last result again while it is told the same. */
function kept<Told extends unknown[], Out>(of: (...told: Told) => Out): (...told: Told) => Out {
  let held: { told: Told; out: Out } | undefined;
  return (...told) => {
    if (!held || !sameList(held.told, told)) held = { told, out: of(...told) };
    return held.out;
  };
}
/** A list that was made anew: the last one, while it has the same entries. */
function steady<T>(): (list: T[]) => T[] {
  let held: T[] = [];
  return (list) => (sameList(held, list) ? held : (held = list));
}

/** Reads the items, the requests and the records of one conversation, and reads again only what is new. */
function reader() {
  const requests = steady<Interaction>();
  const said = steady<string>();
  const cardIds = steady<string>();
  const cards = kept((ids: string[]): ReadonlySet<string> => new Set(ids));
  // The messages that are not the owner's: their turns belong to the block of the message before them.
  const othersOf = kept(
    (timings: TurnTiming[], wakes: ForkWake[], uam: string[]): ReadonlySet<string> =>
      new Set([...othersMessages(timings), ...wakes.map((w) => w.user_item_id), ...uam]),
  );
  // Standalone decisions are group members too: only their identity and time.
  const members = kept((items: Item[], loose: Interaction[], questions: Interaction[]) =>
    mergeByTime(
      items,
      [...loose, ...questions].filter((interaction) => interaction.state !== 'pending'),
    ).map(
      (entry) =>
        entry.item ?? {
          id: entry.interaction.id,
          kind: 'tool' as const,
          time: entry.interaction.time,
          agent_id: entry.interaction.agent_id,
        },
    ),
  );
  let blockNames: Map<string, string> | undefined;
  const names = kept(
    (items: Item[], others: ReadonlySet<string>) =>
      (blockNames = groupIdentities(items, blockNames, (item) => isRealUserTurn(item) && !others.has(item.id))),
  );
  const ownersOf = kept(blockOwners);
  const recordsOf = kept(turnRecords);
  const answersOf = kept(answersBefore);
  const peersOf = kept((timings: TurnTiming[], steered: { id: string; peer: TurnPeer }[]) => {
    const byItem = new Map(
      timings.flatMap((t) => (t.peer && t.user_item_id ? [[t.user_item_id, t.peer] as const] : [])),
    );
    for (const { id, peer } of steered) byItem.set(id, peer);
    return byItem;
  });
  const startedOf = kept(
    (threads: ChildThread[]) => new Map(threads.flatMap((t) => (t.call_id ? [[t.call_id, t] as const] : []))),
  );
  const beforeOf = kept(promptBefore);
  const endsAt = kept(replyEnds);
  const marksOf = kept(turnMarks);
  const agentAt = kept((subagents: Subagent[]) => {
    const byParent = parentMap(subagents);
    return (item: Item) => byParent.get(item.id);
  });
  const repliesOf = kept((items: Item[], subagents: Subagent[]) => replyIndex(items, subagents));
  const scratchOf = kept(scratchPlan);
  /** The turn that was the last one when the reader left the end of the conversation: it and those after it hold still until the end is in view again. */
  let leftAt: string | undefined;

  return (given: Conversation) => {
    const {
      items,
      identityItems = items,
      liveItems = items,
      turnTimings = NONE,
      forkWakes = NONE,
      steeredPeers = NONE,
      childThreads = NONE,
      interactions,
      subagents,
      replies,
      agentId,
      working,
      atEnd = true,
    } = given;
    const { linked, loose, questions } = linkInteractions(items, requests(interactions), agentId);
    const others = othersOf(
      agentId ? NONE : turnTimings,
      agentId ? NONE : forkWakes,
      said(agentId ? [] : items.flatMap((item) => (isRealUserTurn(item) && uamSaid(item.text) ? [item.id] : []))),
    );
    const blockIds = names(members(identityItems, loose, questions), others);
    const owners = ownersOf(identityItems, turnTimings, others);
    const records = recordsOf(turnTimings, owners);
    const answers = agentId ? undefined : answersOf(identityItems, turnTimings, owners, subagents);
    const peers = peersOf(turnTimings, steeredPeers);
    // A card stands under the step of its uam_create_task call. A subagent's transcript has none; an older instance sends none;
    // a Thread whose call is not among the loaded items has none either: its notes stay lines.
    const calls = new Set(
      agentId ? [] : items.flatMap((item) => (item.kind === 'tool' && !item.agent_id ? [item.id] : [])),
    );
    // The lines of uam's own commands count too: a note says the same of a setup that failed.
    const carded = cards(
      cardIds([
        ...childThreads.flatMap((t) => (t.call_id && calls.has(t.call_id) ? [t.id] : [])),
        ...items.flatMap((item) => (item.kind === 'notice' && CHECK_GATE.exec(item.text ?? '')?.[0]) || []),
      ]),
    );
    // The turns uam started to deliver a started Thread's note, and to send a failed pipeline back, by their prompt's item.
    const wakes = new Map(
      agentId
        ? []
        : [...forkWakes, ...turnTimings].flatMap((t) =>
            t.woke?.length && t.user_item_id ? [[t.user_item_id, t.woke] as const] : [],
          ),
    );
    const ciTurns = new Map(
      agentId ? [] : turnTimings.flatMap((t) => (t.ci && t.user_item_id ? [[t.user_item_id, t.ci] as const] : [])),
    );
    const streamingId = working ? liveItems.at(-1)?.id : undefined;
    // A long turn opens at its end, its prompt on an earlier page: its record still says how long it took.
    const before = beforeOf(turnTimings, identityItems);
    const replyEnd = endsAt(identityItems, turnTimings, working, before);
    const marks = marksOf(identityItems, peers, before);
    // Only the main transcript draws subagents.
    const inline = !agentId && subagents.length > 0;
    const subagentOf = agentAt(inline ? subagents : NONE);
    const spawned = inline ? (replies ?? repliesOf(identityItems, subagents)).byKey : undefined;
    if (atEnd ? leftAt : !leftAt) leftAt = atEnd ? undefined : marks.last;
    return {
      linked,
      loose,
      questions,
      blockIds,
      records,
      answers,
      peers,
      carded,
      started: startedOf(childThreads),
      wakes,
      ciTurns,
      streamingId,
      before,
      replyEnd,
      marks,
      subagentOf,
      spawned,
      scratch: scratchOf(given.planPath, given.workdir),
      leftAt,
    };
  };
}

/** Puts the items in their turns, and the turns in their blocks. */
function group(
  {
    items,
    identityItems = items,
    turnTimings = NONE,
    subagents,
    agentId,
    live,
    working,
    connected = true,
    liveCard = false,
    atEnd = true,
    ending,
  }: Conversation,
  {
    loose,
    questions,
    blockIds,
    records,
    answers,
    peers,
    carded,
    wakes,
    ciTurns,
    streamingId,
    before,
    replyEnd,
    marks,
    spawned,
    leftAt,
  }: ReturnType<ReturnType<typeof reader>>,
): Pick<Parts, 'parts' | 'running'> {
  let holding = false;
  const foreground = new Set(foregroundItems(items).map((item) => item.id));
  const drawn = new Set(items.filter(isRealUserTurn).map((item) => item.id));
  // A turn's asides chip sits in its reply's foot once it ended with one, else in its message's foot.
  // The reply that ends each ended turn, by the turn's key: known from the index, also while that reply is outside the window.
  const replied = new Map(replyEnd ? [...replyEnd].map(([reply, end]) => [end.turn, reply]) : []);
  const parts: Part[] = [];
  // The turns since the last message of the owner, and what names them while earlier pages load.
  let block: BlockTurn[] = [];
  let blockId: string | undefined;
  let rows: Entry[] = [];
  // How many bare automatic continuations in a row the last one of the rows stands for.
  let continued = 0;
  const firstIndex = identityItems.findIndex((item) => item.id === items[0]?.id);
  let userItemId: string | undefined = identityItems
    .slice(0, Math.max(0, firstIndex))
    .reverse()
    .find(isRealUserTurn)?.id;
  // What goes before the turn's own rows, in its details: uam's notes recorded before its prompt, and that prompt when
  // the owner did not write it.
  let lead: Entry[] = [];
  /** What began the turn of the prompt `id`, when the owner did not. Its `item` and the `lines` of news are known once its page is loaded. */
  const beganBy = (id: string | undefined, item?: Item, lines: ThreadArrival[] = []): Began | undefined => {
    if (!id || agentId) return undefined;
    const uam = uamPrompt(id, records.get(id)?.own, item);
    const woke = wakes.get(id);
    const ci = ciTurns.get(id);
    const peer = peers.get(id);
    if (uam) return { id, uam: [uam] };
    if (woke) return { id, woke: lines.length ? lines : woke.map(wokeAs), lines };
    if (ci) return { id, ci };
    return peer && { id, peer, asides: !replied.has(id) };
  };
  let began = beganBy(userItemId ?? before);
  // The turn's message is in this window, so all of its reply would be too (the last one only when the window reaches the live tail).
  let ownMessage = false;
  let running = false;
  /** The turn that `rows` holds, by its record: how it stands, when it ended, and which rows began after that. */
  const turnNow = () => {
    const record = records.get(userItemId ?? before ?? '');
    const own = record?.own;
    // The turn with the ones the provider began on its own after it: its end is the last of theirs, and their rows are its own.
    const timing = agentId ? own : record?.timing;
    // A turn that ended is over, also while the next one starts before its message lands: it keeps its
    // end, and a call it left running is not the running step. A row begun after its end is a turn's that came without one.
    // So is a turn the service cut off (unknown without an end) while the stream is up, up to the next turn's start.
    const turn = turnState(timing, connected);
    const cut = turn === 'cut';
    const end = cut ? turnTimings[turnTimings.indexOf(own!) + 1]?.started_at : timing?.ended_at;
    const endedAt = end ? Date.parse(end) : cut ? Infinity : Number.NaN;
    const begunSince = ({ item }: Entry) => !!item && !item.kept_cache && !(Date.parse(item.time) < endedAt);
    return { record, timing, turn, endedAt, begunSince };
  };
  /** Adds the turn that ends here to its block; `noise`: all it had went with the restart that asked again, so nothing tells of it. */
  const flush = (last = false, noise = false) => {
    const { record, timing, turn, endedAt, begunSince } = turnNow();
    // Copilot records the notes of a prompt before the prompt: those from after this turn's end, or from before the
    // first turn, are the next one's. While that prompt is on its way they wait for it.
    const ahead: Entry[] = [];
    const next = (entry: Entry) => (Number.isFinite(endedAt) ? begunSince(entry) : !agentId && !(userItemId ?? before));
    while (isUamNotice(rows.at(-1)?.item) && next(rows.at(-1)!)) ahead.unshift(rows.pop()!);
    const open = turn === 'idle' || turn === 'running' || rows.some(begunSince);
    const entries = [...lead, ...rows, ...(last && !working ? ahead : [])];
    const showEnd = !noise && showTurnEnd(timing, { hasContent: rows.length > 0 || !!began, last, live: live && open });
    // A message with no turn of its own: its notes are the next one's.
    if (!rows.length && !began && !showEnd && !last) {
      lead.push(...ahead);
      return;
    }
    const groupLive = live && rows.some((entry) => entry.item && foreground.has(entry.item.id) && begunSince(entry));
    // What the turn left is in its details: the reply that ends it brings copy, the turn's
    // menu and its outcome; a turn without one (still working, or ended without a reply) has its files alone.
    const lastReply = rows
      .map((e) => e.item)
      .filter((i): i is Item => !!i && !i.agent_id && i.kind === 'assistant')
      .at(-1);
    const reply = spawned?.get(userItemId ?? 'start');
    const key = userItemId ?? before ?? 'start';
    holding ||= !atEnd && key === leftAt;
    block.push({
      key: userItemId ?? 'start',
      record,
      entries,
      timing,
      open,
      showEnd,
      live: groupLive,
      liveSince: endedAt,
      streamingId: groupLive ? streamingId : undefined,
      lastReply,
      end: groupLive ? undefined : lastReply && replyEnd?.get(lastReply.id),
      final: groupLive ? undefined : replied.get(key),
      acted: marks.acted.has(key),
      steered: marks.steered.has(key),
      answers: rows.flatMap(({ item }) => (item && answers?.has(item.id) ? [item] : [])),
      began,
      spawned: reply?.subagents ?? NONE,
      calls: reply?.calls.length || undefined,
    });
    blockId ??= blockIds.get((rows[0]?.item ?? rows[0]?.interaction)?.id ?? began?.id ?? '');
    lead = ahead;
    began = undefined;
    rows = [];
  };
  /** Ends the block: the turns between a message of the owner and the next. */
  const close = (last = false) => {
    const turns = block;
    const latest = turns.at(-1);
    if (!latest) return;
    const runs = last && working && latest.open;
    // The Thread's last turn carries how it ended early; an earlier one says so from its own timing.
    const ended = last && liveCard && !runs ? ending : undefined;
    running ||= runs;
    if (turns.length === 1 && !latest.entries.length) {
      const { timing } = latest;
      if (runs ? !agentId : latest.showEnd || ended)
        parts.push({
          kind: 'empty',
          key: runs ? `live-${latest.key}` : `end-${timing?.id ?? latest.key}`,
          runs,
          timing,
          empty: ownMessage && (!last || liveCard),
          ending: ended,
        });
    } else {
      const whole = agentId ? undefined : turns.filter((t) => t.record).at(-1)?.record!.block;
      const own: Block = {
        id: blockId ?? latest.key,
        turns,
        // Those on other pages count too: their records tell of them.
        away: (whole?.turns ?? []).flatMap(({ own }) =>
          own.user_item_id && !drawn.has(own.user_item_id) && own.user_item_id !== before ? [own] : [],
        ),
        timing:
          runs || turnState(latest.timing, connected) === 'running' ? latest.timing : (whole?.timing ?? latest.timing),
        runs,
        latest: last && liveCard,
        subagentsEnded:
          agentId || runs
            ? ''
            : endedSubagents(
                turns.flatMap((t) => t.entries.flatMap(({ item }) => (item?.subagent_end ? endsOf(item) : []))),
                turns.flatMap((t) => t.spawned),
                subagents,
                latest.timing?.ended_at,
              ),
        hold: holding,
        ending: ended,
      };
      parts.push({ kind: 'block', block: own });
    }
    block = [];
    blockId = undefined;
  };
  const flow = mergeByTime(items, [...loose, ...questions]);
  // What is left of a notice whose news began its turn (`began`), by its item; null for nothing.
  let lifted = new Map<string, Item | null>();
  const without = (entry: Entry): Entry | null => {
    const left = entry.item && lifted.get(entry.item.id);
    if (left === undefined) return entry;
    return left && !onCards(left, carded) ? { item: left } : null;
  };
  flow.forEach((given, at) => {
    const entry = without(given);
    if (!entry) return;
    if (!entry.item || !isRealUserTurn(entry.item)) {
      if (entry.item?.subagent_end || entry.item?.kept_cache) {
        if (
          entry.item.subagent_end &&
          readBefore(
            entry.item,
            rows.flatMap((e) => e.item ?? []),
            subagents,
          )
        )
          return;
        // Ends that follow each other directly came together: one line. So have the times UAM kept the cache.
        const last = rows.at(-1)?.item;
        if (last?.[entry.item.subagent_end ? 'subagent_end' : 'kept_cache']) {
          rows[rows.length - 1] = { item: joinEnds(last, entry.item) };
          return;
        }
      }
      // A notice of nothing but notes the cards show is no row, under any turn.
      if (onCards(entry.item, carded)) return;
      // Bare continuations in a row, with nothing between them, are one row that counts them.
      if (entry.item && bareContinuation(entry.item)) {
        if (continued > 0 && rows.length > 0) {
          continued++;
          rows[rows.length - 1] = { item: continuedTimes(rows[rows.length - 1].item!, continued) };
          return;
        }
        continued = 1;
      } else continued = 0;
      rows.push(entry);
      return;
    }
    continued = 0;
    const { id } = entry.item;
    const uam = agentId ? undefined : uamPrompt(id, records.get(id)?.own, entry.item);
    // A question or a permission a restart cut off is asked again: the calls it cut and the CLI's warning about them go.
    const again = uam?.kind === 'resume_answer' || uam?.kind === 'resume_permission';
    const noise = again && rows.length > 0 && rows.every(restartNoise);
    if (again) rows = rows.filter((e) => !restartNoise(e));
    // Restarts in a row, with nothing of the agent's between them, are one caption that counts them.
    const restarts = began && 'uam' in began && isRestart(began.uam[0]) ? began.uam : [];
    if (uam && isRestart(uam) && restarts.length && !rows.length && (noise || !completedDuration(turnNow().timing))) {
      lead = [...lead.filter((e) => e.item?.id !== began!.id), { item: entry.item }];
      began = { id, uam: [...restarts, uam] };
      userItemId = id;
      return;
    }
    const woke = wakes.get(id);
    let news: ThreadArrival[] = [];
    if (woke) {
      const next = flow.findIndex((e, i) => i > at && !!e.item && isRealUserTurn(e.item));
      const turn = flow.slice(at + 1, next < 0 ? undefined : next);
      // A note that the turn before got before its end is that turn's. A turn that was cut off does not say when it ended.
      const past = turnNow();
      const [beside] = leadingNotes(rows.filter((e) => past.turn === 'cut' || past.begunSince(e)).reverse());
      const [after, rest] = leadingNotes(turn);
      const taken = wakeNews(woke, [...beside, ...after], rest);
      news = taken.lines;
      lifted = taken.left;
      rows = rows.flatMap((e) => without(e) ?? []);
    }
    flush(false, noise);
    began = beganBy(id, entry.item, news);
    if (!began) close();
    userItemId = id;
    ownMessage = true;
    if (began) {
      // Without news it says nothing: the note comes later, with its line there.
      if (!('lines' in began) || began.lines.length) lead.push({ item: entry.item });
      return;
    }
    const asideTurn = !agentId && !replied.has(id) ? id : undefined;
    // A message of attachments alone and the owner's message next to it, with nothing between them, are one bubble:
    // the first one's (its Edit rewinds to before both).
    const prev = parts.at(-1);
    if (prev?.kind === 'message' && (attachmentsOnly(prev.item) || attachmentsOnly(entry.item)))
      parts[parts.length - 1] = { kind: 'message', item: joinMessages(prev.item, entry.item), asideTurn };
    else parts.push({ kind: 'message', item: entry.item, asideTurn });
  });
  flush(true);
  close(true);
  return { parts, running };
}

/**
 * The parts of one conversation. Made one time for each conversation: it keeps what it read of the items and of the
 * records, so a new frame reads again only what is new, and the names of its blocks while earlier pages load.
 */
export function conversationParts(): (given: Conversation) => Parts {
  const read = reader();
  return (given) => {
    const facts = read(given);
    const { linked: approvals, peers, carded, started, subagentOf, scratch } = facts;
    return { ...group(given, facts), approvals, peers, carded, started, subagentOf, scratch };
  };
}

/** An item that is made of two is the same object each time, so what it is in does not draw again with every frame. */
const made = new WeakMap<Item, { of: unknown; item: Item }>();
function madeOf(item: Item, of: unknown, make: () => Item): Item {
  const held = made.get(item);
  if (held && held.of === of) return held.item;
  const own = make();
  made.set(item, { of, item: own });
  return own;
}
const joinMessages = (first: Item, second: Item): Item =>
  madeOf(second, first, () => ({
    ...first,
    text: first.text || second.text,
    clipped: first.clipped || second.clipped,
    attachments: [...(first.attachments ?? []), ...(second.attachments ?? [])],
  }));
const continuedTimes = (first: Item, times: number): Item =>
  madeOf(first, times, () => ({
    ...first,
    kind: 'notice',
    delivery: undefined,
    text: `Autopilot continued ${times} times.`,
  }));

/** An owner's message of attachments alone, no words. */
const attachmentsOnly = (item: Item) => !item.text && !item.clipped && !!item.attachments?.length;

/** An automatic continuation with nothing of its own: the provider's note, or an older record's empty autopilot message. */
export function bareContinuation(item: Item): boolean {
  if (item.kind === 'notice') return item.text === 'Autopilot continued.';
  return (
    item.kind === 'user' && item.delivery === 'autopilot' && !item.text && !item.clipped && !item.attachments?.length
  );
}

/** The prompt that uam sent on its own: its turn is marked (`uam_prompt`), or its words tell (`uamSaid`). */
function uamPrompt(
  id: string,
  timing?: TurnTiming,
  { text = '', time = '' }: Partial<Item> = {},
): UamPromptTurn | undefined {
  const kind = timing?.uam_prompt ?? uamSaid(text);
  return kind && { id, at: timing?.started_at ?? time, kind, text };
}
const isRestart = ({ kind }: UamPromptTurn) => kind.startsWith('resume');

/** A tool call a restart cut before its result, as the CLI records it, and the CLI's warning about such calls. */
const INTERRUPTED = 'interrupted before a result was recorded';
function restartNoise({ item }: Entry): boolean {
  if (item?.kind === 'notice') return RESUME_WARNING.test(item.text ?? '');
  return item?.kind === 'tool' && item.tool?.status === 'failed' && !!item.tool.output?.includes(INTERRUPTED);
}
