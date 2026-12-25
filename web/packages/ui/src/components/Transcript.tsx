import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChildThread, ForkWake, Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../api';
import { groupIdentities } from '../lib/historyState';
import { othersMessages, uamSaid } from '../lib/ownMessages';
import { parentMap, replyIndex } from '../lib/subagents';
import {
  answersBefore,
  blockOwners,
  completedDuration,
  duration,
  foregroundItems,
  linkInteractions,
  mergeByTime,
  scratchPlan,
  showTurnEnd,
  promptBefore,
  endedSubagents,
  endsOf,
  joinEnds,
  readBefore,
  turnMarks,
  turnRecords,
  type Entry,
  type ThreadArrival,
} from '../lib/transcript';
import { cn } from '../lib/cn';
import { isRealUserTurn, turnState } from '../lib/turnState';
import { SessionContext, WorkdirContext } from './common';
import { useSubagentReplies } from './Subagents';
import type { UamPromptTurn } from './transcript/captions';
import type { Began } from './transcript/news';
import { CHECK_GATE, RESUME_WARNING, isUamNotice, leadingNotes, onCards, wakeNews, wokeAs } from './transcript/notes';
import { Thinking, Turn, UserBubble } from './transcript/messages';
import { QuestionBlock } from './transcript/question';
import type { BlockTurn } from './transcript/folds';
import { SettledTurn } from './transcript/settledTurn';
import {
  CardedThreads,
  NO_CARDS,
  NO_CHILDREN,
  NO_STEERED,
  NO_SUBAGENTS,
  NO_TIMINGS,
  NO_WAKES,
  StartedThreads,
  contained,
  replyEnds,
  thoughtEnds,
  useSameList,
  type BranchReply,
  type TurnEnding,
  type Wake,
} from './transcript/shared';
import { ToolDetails, ToolMark, ToolRow } from './transcript/tools';
import { TurnStatus } from './transcript/turnHead';

export { duration, thoughtEnds, replyEnds, ToolMark, ToolDetails, ToolRow, QuestionBlock, Turn, Thinking };

interface Props {
  /** The Task, for the attachment routes. */
  sessionId: string;
  /** Child transcripts retain their own interaction ownership. */
  agentId?: string;
  items: Item[];
  identityItems?: Item[];
  liveItems?: Item[];
  historyItemSeq?: Record<string, number>;
  turnTimings?: TurnTiming[];
  /** The wake turns a branch inherited: their prompts are no message of the owner's here too. */
  forkWakes?: ForkWake[];
  steeredPeers?: { id: string; peer: TurnPeer }[];
  /** The Threads this one started: each has a card in the details of the turn that started it. */
  childThreads?: ChildThread[];
  planVersion?: number;
  planAvailable?: boolean;
  /** The provider's scratch plan file; its edits are not the turn's changed files. */
  planPath?: string;
  /** The Task's requests; the decided ones join the turns, the pending ones stay cards. */
  interactions: Interaction[];
  /** The Task's subagents; the main transcript draws them (a `SubagentScope` holds the rest), a subagent's own passes none. */
  subagents: Subagent[];
  /** The provider still holds the turn, so pending tools may still report. */
  live: boolean;
  /** A turn is running (not merely waiting for the user): the last item is still streaming. */
  working: boolean;
  /** The event stream is up: a turn timing marked unknown is then one the service cut off, not one this page lost track of. */
  connected?: boolean;
  /** Provider id used to resolve subagent model names. */
  provider: string;
  /** The Task's directory, for links to its files. */
  workdir: string;
  /** The window ends at the live tail: its last turn is the Thread's latest. */
  liveCard?: boolean;
  /** The reader is at the end of the conversation. Further up, nothing that stands in the last turn folds. */
  atEnd?: boolean;
  /** How the Thread's last turn ended early: said once, on that turn's end line. */
  ending?: TurnEnding;
  /** Open the Changes sheet on a turn's edits, from its "Changed n files" line; `latest` when it is the Task's latest turn. */
  onOpenChanges?: (turn: { files: string[]; latest: boolean }) => void;
  /** Keep a compact turn's "Changed n files" line; off where the Task's folder has no Changes view (no Git). */
  changedLine?: boolean;
  /** The full current workspace Changes view, separate from historical native facts. */
  onOpenThreadChanges?: () => void;
  readersActive?: boolean;
  readerGeneration?: string;
  /** Branch the exact owner message at the final reply's stable foot. */
  onBranch?: BranchReply;
  /** Rewind to before the exact owner message of a finished reply. */
  onRewind?: BranchReply;
  /** Edit an owner message in the composer, to rewind and send the edit: the Edit on every message of the owner's. */
  onEdit?: BranchReply;
  /** Why no message can be edited now ('' when one can): Edit stays on each message, dimmed, and says this. */
  editBlocked?: string;
}

/**
 * A turn is one group: 14px (the log's gap) from the owner's message to the reply, 34px from a turn's end to the next
 * message. The next turn's first row takes the difference.
 */
const TURN_START = 'not-first:mt-5';

/** Rows that arrive after mount rise in; rows present at mount appear at once. Stable, so memoised rows hold. */
function useArrivals(ids: string[], historyItemSeq?: Record<string, number>) {
  const [initial] = useState(() => new Set(ids));
  // The map is new with every frame; read through a ref it no longer changes the callback. A row's own
  // entry changes with its item (a frame or a history page replaces it), which re-renders the row anyway.
  const seq = useRef(historyItemSeq);
  // eslint-disable-next-line react-hooks/refs -- written before any row calls it in this render, so every call reads the frame being rendered.
  seq.current = historyItemSeq;
  return useCallback(
    (id: string) => (initial.has(id) || seq.current?.[id] !== undefined ? '' : 'animate-rise'),
    [initial],
  );
}

/**
 * Main transcript. The owner's messages are bubbles on the right; everything between two of them
 * is one block (`SettledTurn`): the turn the message started and those that UAM or other agents
 * started after it. Its one line opens the timeline of thinking and tool calls of each turn,
 * while prose and answered questions stay in the answer. What UAM and other agents did, and once
 * a turn ended with an answer the short remarks before it, are only in that timeline. A decided
 * request without a tool row joins it at its time. The subagents a reply spawned
 * are a chip on its turn line, and plain rows at the foot while one runs;
 * the chip and each row open the agents sheet.
 */
export const Transcript = memo(function Transcript({
  sessionId,
  planVersion,
  planAvailable,
  planPath,
  agentId,
  items,
  identityItems = items,
  liveItems = items,
  historyItemSeq,
  turnTimings = NO_TIMINGS,
  forkWakes = NO_WAKES,
  steeredPeers = NO_STEERED,
  childThreads = NO_CHILDREN,
  interactions: given,
  subagents,
  live,
  working,
  connected = true,
  workdir,
  onOpenChanges,
  onOpenThreadChanges,
  readersActive = true,
  readerGeneration = '',
  changedLine = true,
  liveCard = false,
  atEnd = true,
  ending,
  onBranch,
  onRewind,
  onEdit,
  editBlocked = '',
}: Readonly<Props>) {
  const interactions = useSameList(given);
  const arrival = useArrivals([...items.map((i) => i.id), ...interactions.map((i) => i.id)], historyItemSeq);
  const byParent = parentMap(subagents);
  // Only the main transcript draws subagents; a subagent's own has none.
  const inline = !agentId && subagents.length > 0;
  // Which reply spawned which subagent comes from the identity index (the Task's `SubagentScope`), never from the window.
  const scoped = useSubagentReplies();
  const unscoped = useMemo(
    () => (scoped || !inline ? undefined : replyIndex(identityItems, subagents)),
    [scoped, inline, identityItems, subagents],
  );
  const replies = scoped ?? unscoped;
  const { linked, loose, questions } = linkInteractions(items, interactions, agentId);
  const groupItems = useIdentityEntries(identityItems, loose, questions);
  // The messages that are not the owner's: their turns belong to the block of the message before them.
  const said = items.flatMap((item) => (isRealUserTurn(item) && uamSaid(item.text) ? [item.id] : [])).join('\n');
  const others = useMemo(
    () =>
      new Set(
        agentId
          ? []
          : [
              ...othersMessages(turnTimings),
              ...forkWakes.map((w) => w.user_item_id),
              ...said.split('\n').filter(Boolean),
            ],
      ),
    [agentId, turnTimings, forkWakes, said],
  );
  const blockIds = useGroupIdentities(groupItems, others);
  const owners = useMemo(() => blockOwners(identityItems, turnTimings, others), [identityItems, turnTimings, others]);
  const records = useMemo(() => turnRecords(turnTimings, owners), [turnTimings, owners]);
  const answers = useMemo(
    () => (agentId ? undefined : answersBefore(identityItems, turnTimings, owners, subagents)),
    [agentId, identityItems, turnTimings, owners, subagents],
  );
  const replyActions = useMemo(
    () => ({
      threadChanges: onOpenThreadChanges,
      branch: agentId ? undefined : onBranch,
      rewind: agentId ? undefined : onRewind,
      active: readersActive,
      generation: readerGeneration,
    }),
    [onOpenThreadChanges, agentId, onBranch, onRewind, readersActive, readerGeneration],
  );
  const peers = useMemo(() => {
    const byItem = new Map(
      turnTimings.flatMap((t) => (t.peer && t.user_item_id ? [[t.user_item_id, t.peer] as const] : [])),
    );
    for (const { id, peer } of steeredPeers) byItem.set(id, peer);
    return byItem;
  }, [turnTimings, steeredPeers]);
  const started = useMemo(
    () => new Map(childThreads.flatMap((t) => (t.call_id ? [[t.call_id, t] as const] : []))),
    [childThreads],
  );
  // A card stands under the step of its uam_create_task call. A subagent's transcript has none; an older instance sends none;
  // a Thread whose call is not among the loaded items has none either: its notes stay lines.
  const calls = new Set(
    agentId ? [] : items.flatMap((item) => (item.kind === 'tool' && !item.agent_id ? [item.id] : [])),
  );
  // The lines of uam's own commands count too: a note says the same of a setup that failed.
  const cardedIds = [
    ...childThreads.flatMap((t) => (t.call_id && calls.has(t.call_id) ? [t.id] : [])),
    ...items.flatMap((item) => (item.kind === 'notice' && CHECK_GATE.exec(item.text ?? '')?.[0]) || []),
  ].join('\n');
  const carded = useMemo(() => (cardedIds ? new Set(cardedIds.split('\n')) : NO_CARDS), [cardedIds]);
  // The turns uam started to deliver a started Thread's note, by their prompt's item.
  const wakes = new Map<string, Wake>(
    agentId
      ? []
      : [...forkWakes, ...turnTimings].flatMap((t) =>
          t.woke?.length && t.user_item_id ? [[t.user_item_id, t] as const] : [],
        ),
  );
  // The turns uam started to send a failed pipeline back, by their prompt's item.
  const ciTurns = new Map<string, TurnTiming>(
    agentId ? [] : turnTimings.flatMap((t) => (t.ci && t.user_item_id ? [[t.user_item_id, t] as const] : [])),
  );
  // The turns uam started with a prompt of its own (a restart's note, the budget's wrap-up), by their prompt's item.
  const streamingId = working ? liveItems.at(-1)?.id : undefined;
  // A long turn opens at its end, its prompt on an earlier page: its record still says how long it took.
  const before = useMemo(() => promptBefore(turnTimings, identityItems), [turnTimings, identityItems]);
  const replyEnd = useMemo(
    () => replyEnds(identityItems, turnTimings, working, before),
    [identityItems, turnTimings, working, before],
  );
  const marks = useMemo(() => turnMarks(identityItems, peers, before), [identityItems, peers, before]);
  const subagentOf = useCallback((item: Item) => (inline ? byParent.get(item.id) : undefined), [inline, byParent]);
  const scratch = useMemo(() => scratchPlan(planPath, workdir), [planPath, workdir]);
  // The turn that was the last one when the reader left the end of the conversation: it and those after it hold still
  // until the end is in view again.
  const [leftAt, setLeftAt] = useState<string>();
  if (atEnd ? leftAt : !leftAt) setLeftAt(atEnd ? undefined : marks.last);
  let holding = false;

  const foreground = new Set(foregroundItems(items).map((item) => item.id));
  const drawn = new Set(items.filter(isRealUserTurn).map((item) => item.id));
  // A turn's asides chip sits in its reply's foot once it ended with one, else in its message's foot.
  // The reply that ends each ended turn, by the turn's key: known from the index, also while that reply is outside the window.
  const replied = new Map(replyEnd ? [...replyEnd].map(([reply, end]) => [end.turn, reply]) : []);
  const out: ReactNode[] = [];
  // The turns since the last message of the owner, and what names them while earlier pages load.
  let block: BlockTurn[] = [];
  let blockId: string | undefined;
  let group: Entry[] = [];
  // How many bare automatic continuations in a row the group's last entry stands for.
  let continued = 0;
  let showedWorking = false;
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
    const woke = wakes.get(id)?.woke;
    const ci = ciTurns.get(id)?.ci;
    const peer = peers.get(id);
    if (uam) return { id, uam: [uam] };
    if (woke) return { id, woke: lines.length ? lines : woke.map(wokeAs), lines };
    if (ci) return { id, ci };
    return peer && { id, peer, asides: !replied.has(id) };
  };
  let began = beganBy(userItemId ?? before);
  // The turn's message is in this window, so all of its reply would be too (the last one only when the window reaches the live tail).
  let ownMessage = false;
  // The owner's last bubble and where it stands in `out`.
  let bubble: { at: number; item: Item } | undefined;
  /** The turn that `group` holds, by its record: how it stands, when it ended, and which rows began after that. */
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
  /** Where `group` has its last row of this kind, with only quiet rows after it; -1 without one. */
  const quietRow = (kind: 'subagent_end' | 'kept_cache') => {
    let at = group.length - 1;
    while (at >= 0 && !group[at].item?.[kind] && (group[at].item?.subagent_end || group[at].item?.kept_cache)) at--;
    return group[at]?.item?.[kind] ? at : -1;
  };
  /** Adds the turn that ends here to its block; `noise`: all it had went with the restart that asked again, so nothing tells of it. */
  const flush = (last = false, noise = false) => {
    const { record, timing, turn, endedAt, begunSince } = turnNow();
    // Copilot records the notes of a prompt before the prompt: those from after this turn's end, or from before the
    // first turn, are the next one's. While that prompt is on its way they wait for it.
    const ahead: Entry[] = [];
    const next = (entry: Entry) => (Number.isFinite(endedAt) ? begunSince(entry) : !agentId && !(userItemId ?? before));
    while (isUamNotice(group.at(-1)?.item) && next(group.at(-1)!)) ahead.unshift(group.pop()!);
    const open = turn === 'idle' || turn === 'running' || group.some(begunSince);
    const entries = [...lead, ...group, ...(last && !working ? ahead : [])];
    const showEnd =
      !noise && showTurnEnd(timing, { hasContent: group.length > 0 || !!began, last, live: live && open });
    // A message with no turn of its own: its notes are the next one's.
    if (!group.length && !began && !showEnd && !last) {
      lead.push(...ahead);
      return;
    }
    const groupLive = live && group.some((entry) => entry.item && foreground.has(entry.item.id) && begunSince(entry));
    // What the turn left is in its details: the reply that ends it brings copy, the turn's
    // menu and its outcome; a turn without one (still working, or ended without a reply) has its files alone.
    const lastReply = group
      .map((e) => e.item)
      .filter((i): i is Item => !!i && !i.agent_id && i.kind === 'assistant')
      .at(-1);
    const reply = inline ? replies?.byKey.get(userItemId ?? 'start') : undefined;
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
      answers: group.flatMap(({ item }) => (item && answers?.has(item.id) ? [item] : [])),
      began,
      spawned: reply?.subagents ?? NO_SUBAGENTS,
      calls: reply?.calls.length,
    });
    blockId ??= blockIds.get((group[0]?.item ?? group[0]?.interaction)?.id ?? began?.id ?? '');
    lead = ahead;
    began = undefined;
    group = [];
  };
  /** Draws the block that ends here: the turns between a message of the owner and the next. */
  const close = (last = false) => {
    const turns = block;
    const latest = turns.at(-1);
    if (!latest) return;
    const runs = last && working && latest.open;
    // The Thread's last turn carries how it ended early; an earlier one says so from its own timing.
    const ended = last && liveCard && !runs ? ending : undefined;
    if (runs) showedWorking = true;
    if (turns.length === 1 && !latest.entries.length) {
      const { timing } = latest;
      if (runs && !agentId) out.push(<TurnStatus key={`live-${latest.key}`} working timing={timing} main />);
      else if (latest.showEnd || ended)
        out.push(
          <TurnStatus
            key={`end-${timing?.id ?? latest.key}`}
            timing={timing}
            empty={ownMessage && (!last || liveCard)}
            ending={ended}
          />,
        );
    } else {
      const id = blockId ?? latest.key;
      const whole = agentId ? undefined : turns.filter((t) => t.record).at(-1)?.record!.block;
      out.push(
        <SettledTurn
          key={`turn-${id}`}
          id={id}
          turns={turns}
          // Those on other pages count too: their records tell of them.
          away={(whole?.turns ?? []).flatMap(({ own }) =>
            own.user_item_id && !drawn.has(own.user_item_id) && own.user_item_id !== before ? [own] : [],
          )}
          timing={
            runs || turnState(latest.timing, connected) === 'running' ? latest.timing : (whole?.timing ?? latest.timing)
          }
          agentId={agentId}
          carded={carded}
          sessionId={sessionId}
          planVersion={planVersion}
          planAvailable={planAvailable}
          runs={runs}
          latest={last && liveCard}
          approvals={linked}
          peers={agentId ? undefined : peers}
          subagentsEnded={
            agentId || runs
              ? ''
              : endedSubagents(
                  turns.flatMap((t) => t.entries.flatMap(({ item }) => (item?.subagent_end ? endsOf(item) : []))),
                  turns.flatMap((t) => t.spawned),
                  subagents,
                  latest.timing?.ended_at,
                )
          }
          hold={holding}
          arrival={arrival}
          replyActions={replyActions}
          subagentOf={subagentOf}
          scratch={scratch}
          changedLine={changedLine}
          onOpenChanges={onOpenChanges}
          ending={ended}
        />,
      );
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
            group.flatMap((e) => e.item ?? []),
            subagents,
          )
        )
          return;
        // Ends with nothing of the agent's between them came together: one line. So have the times UAM kept the cache.
        const at = quietRow(entry.item.subagent_end ? 'subagent_end' : 'kept_cache');
        if (at >= 0) {
          group[at] = { item: joinEnds(group[at].item!, entry.item) };
          return;
        }
      }
      // A notice of nothing but notes the cards show is no row, under any turn.
      if (onCards(entry.item, carded)) return;
      // Bare continuations in a row, with nothing between them, are one row that counts them.
      if (entry.item && bareContinuation(entry.item)) {
        if (continued > 0 && group.length > 0) {
          continued++;
          const first = group[group.length - 1].item as Item;
          group[group.length - 1] = {
            item: { ...first, kind: 'notice', delivery: undefined, text: `Autopilot continued ${continued} times.` },
          };
          return;
        }
        continued = 1;
      } else continued = 0;
      group.push(entry);
      return;
    }
    continued = 0;
    const { id } = entry.item;
    const uam = agentId ? undefined : uamPrompt(id, records.get(id)?.own, entry.item);
    // A question or a permission a restart cut off is asked again: the calls it cut and the CLI's warning about them go.
    const again = uam?.kind === 'resume_answer' || uam?.kind === 'resume_permission';
    const noise = again && group.length > 0 && group.every(restartNoise);
    if (again) group = group.filter((e) => !restartNoise(e));
    // Restarts in a row, with nothing of the agent's between them, are one caption that counts them.
    const restarts = began && 'uam' in began && isRestart(began.uam[0]) ? began.uam : [];
    if (uam && isRestart(uam) && restarts.length && !group.length && (noise || !completedDuration(turnNow().timing))) {
      lead = [...lead.filter((e) => e.item?.id !== began!.id), { item: entry.item }];
      began = { id, uam: [...restarts, uam] };
      userItemId = id;
      return;
    }
    const woke = wakes.get(id)?.woke;
    let news: ThreadArrival[] = [];
    if (woke) {
      const next = flow.findIndex((e, i) => i > at && !!e.item && isRealUserTurn(e.item));
      const turn = flow.slice(at + 1, next < 0 ? undefined : next);
      // A note that the turn before got before its end is that turn's. A turn that was cut off does not say when it ended.
      const past = turnNow();
      const [before] = leadingNotes(group.filter((e) => past.turn === 'cut' || past.begunSince(e)).reverse());
      const [after, rest] = leadingNotes(turn);
      const taken = wakeNews(woke, [...before, ...after], rest);
      news = taken.lines;
      lifted = taken.left;
      group = group.flatMap((e) => without(e) ?? []);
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
    // A message of attachments alone and the owner's message next to it, with nothing between them, are one bubble:
    // the first one's (its Edit rewinds to before both).
    const prev = bubble?.at === out.length - 1 ? bubble.item : undefined;
    const item =
      prev && (attachmentsOnly(prev) || attachmentsOnly(entry.item))
        ? {
            ...prev,
            text: prev.text || entry.item.text,
            clipped: prev.clipped || entry.item.clipped,
            attachments: [...(prev.attachments ?? []), ...(entry.item.attachments ?? [])],
          }
        : entry.item;
    const node = contained(
      item,
      <UserBubble
        item={item}
        sessionId={sessionId}
        className={cn(arrival(item.id), TURN_START)}
        asideTurn={!agentId && !replied.has(id) ? id : undefined}
        onEdit={agentId ? undefined : onEdit}
        editBlocked={editBlocked}
      />,
    );
    if (item !== entry.item) out[out.length - 1] = node;
    else out.push(node);
    bubble = { at: out.length - 1, item };
  });
  flush(true);
  close(true);
  return (
    <SessionContext.Provider value={sessionId}>
      <WorkdirContext.Provider value={workdir}>
        <CardedThreads.Provider value={carded}>
          <StartedThreads.Provider value={started}>{out}</StartedThreads.Provider>
        </CardedThreads.Provider>
        {agentId && working && !showedWorking && (
          <TurnStatus working timing={turnTimings.at(-1)?.state === 'working' ? turnTimings.at(-1) : undefined} />
        )}
      </WorkdirContext.Provider>
    </SessionContext.Provider>
  );
});

/** An owner's message of attachments alone, no words. */
const attachmentsOnly = (item: Item) => !item.text && !item.clipped && !!item.attachments?.length;

/** An automatic continuation with nothing of its own: the provider's note, or an older record's empty autopilot message. */
function bareContinuation(item: Item): boolean {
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

/** A subagent's own transcript in the Conversation pane: the same rows, blocks, bubbles and sizes as a Thread's, with its own requests. */
export function AgentItems({
  sessionId,
  workdir,
  provider,
  agentId,
  items,
  identityItems = items,
  historyItemSeq,
  interactions,
  live,
}: Readonly<{
  sessionId: string;
  workdir: string;
  provider: string;
  agentId: string;
  items: Item[];
  identityItems?: Item[];
  historyItemSeq?: Record<string, number>;
  interactions: Interaction[];
  live: boolean;
}>) {
  return (
    <div className="transcript @container flex flex-col gap-3.5">
      <Transcript
        sessionId={sessionId}
        agentId={agentId}
        provider={provider}
        workdir={workdir}
        items={items}
        identityItems={identityItems}
        historyItemSeq={historyItemSeq}
        interactions={interactions}
        subagents={[]}
        live={live}
        working={live}
      />
    </div>
  );
}

/** Keep the blocks' IDs across backward extension without retaining any row content. `others`: the messages that start none. */
function useGroupIdentities(items: Item[], others: ReadonlySet<string>) {
  const identities = (previous?: Map<string, string>) =>
    groupIdentities(items, previous, (item) => isRealUserTurn(item) && !others.has(item.id));
  const [saved, setSaved] = useState(() => ({ items, others, ids: identities() }));
  if (saved.items !== items || saved.others !== others) {
    const next = { items, others, ids: identities(saved.ids) };
    setSaved(next);
    return next.ids;
  }
  return saved.ids;
}

/** Standalone decisions are group members too; keep only their identity and time. */
function useIdentityEntries(items: Item[], loose: Interaction[], questions: Interaction[]) {
  return useMemo(
    () =>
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
    [items, loose, questions],
  );
}
