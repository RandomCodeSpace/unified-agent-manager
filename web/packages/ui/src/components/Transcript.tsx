import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChildThread, ForkWake, Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../api';
import { groupIdentities } from '../lib/historyState';
import { parentMap, replyIndex } from '../lib/subagents';
import {
  duration,
  foregroundItems,
  linkInteractions,
  mergeByTime,
  scratchPlan,
  showTurnEnd,
  promptBefore,
  timingForTurn,
  joinEnds,
  readBefore,
  turnWithFollowUps,
  type Entry,
} from '../lib/transcript';
import { cn } from '../lib/cn';
import { isRealUserTurn, turnState } from '../lib/turnState';
import { SessionContext, WorkdirContext } from './common';
import { useSubagentReplies } from './Subagents';
import { WakeLines } from './transcript/arrivals';
import { CICaption, UamPromptCaption, type UamPromptTurn } from './transcript/captions';
import { ChildCard } from './transcript/childThread';
import {
  CHECK_GATE,
  CHECK_GATE_PROMPT,
  RESUME_WARNING,
  isUamNotice,
  leadingNotes,
  onCards,
  wakeNews,
} from './transcript/notes';
import { Thinking, Turn, UserBubble } from './transcript/messages';
import { QuestionBlock } from './transcript/question';
import { SettledTurn } from './transcript/settledTurn';
import {
  CardedThreads,
  NO_CARDS,
  NO_CHILDREN,
  NO_STEERED,
  NO_SUBAGENTS,
  NO_TIMINGS,
  NO_WAKES,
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
  /** The wake turns a branch inherited: their prompts are captions here too. */
  forkWakes?: ForkWake[];
  steeredPeers?: { id: string; peer: TurnPeer }[];
  /** The Threads this one started: each has a card after the turn that started it. */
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
 * Main transcript. User items are bubbles on the right; everything between two user items
 * is one flat assistant turn: a head row opens the timeline of thinking and tool calls,
 * while prose and answered questions stay in the answer. A decided request without a
 * tool row joins the timeline at its time. The subagents a reply spawned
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
  const turnIds = useGroupIdentities(groupItems);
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
  // A card stands after its uam_create_task call. A subagent's transcript has none; an older instance sends none;
  // a Thread whose call is not among the loaded items has none either: its notes stay lines.
  const calls = new Set(
    agentId ? [] : items.flatMap((item) => (item.kind === 'tool' && !item.agent_id ? [item.id] : [])),
  );
  const cardsByCall = new Map(
    childThreads.flatMap((t) => (t.call_id && calls.has(t.call_id) ? [[t.call_id, t] as const] : [])),
  );
  // The lines of uam's own commands count too: a note says the same of a setup that failed.
  const cardedIds = [
    ...[...cardsByCall.values()].map((t) => t.id),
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
  const uamTurns = new Map<string, TurnTiming>(
    agentId ? [] : turnTimings.flatMap((t) => (t.uam_prompt && t.user_item_id ? [[t.user_item_id, t] as const] : [])),
  );
  // Restarts in a row fold into one caption: the one last drawn, while nothing was drawn after it.
  let restarts: { at: number; turns: UamPromptTurn[]; className: string } | undefined;
  const streamingId = working ? liveItems.at(-1)?.id : undefined;
  // A long turn opens at its end, its prompt on an earlier page: its record still says how long it took.
  const before = useMemo(() => promptBefore(turnTimings, identityItems), [turnTimings, identityItems]);
  const replyEnd = useMemo(
    () => replyEnds(identityItems, turnTimings, working, before),
    [identityItems, turnTimings, working, before],
  );
  const subagentOf = useCallback((item: Item) => (inline ? byParent.get(item.id) : undefined), [inline, byParent]);
  const scratch = useMemo(() => scratchPlan(planPath, workdir), [planPath, workdir]);

  const foreground = new Set(foregroundItems(items).map((item) => item.id));
  // A turn's asides chip sits in its reply's foot once it ended with one, else in its message's foot.
  // The reply that ends each ended turn, by the turn's key: known from the index, also while that reply is outside the window.
  const replied = new Map(replyEnd ? [...replyEnd].map(([reply, end]) => [end.turn, reply]) : []);
  const out: ReactNode[] = [];
  let group: Entry[] = [];
  // How many bare automatic continuations in a row the group's last entry stands for.
  let continued = 0;
  let showedWorking = false;
  const firstIndex = identityItems.findIndex((item) => item.id === items[0]?.id);
  let userItemId: string | undefined = identityItems
    .slice(0, Math.max(0, firstIndex))
    .reverse()
    .find(isRealUserTurn)?.id;
  // The turn's message is in this window, so all of its reply would be too (the last one only when the window reaches the live tail).
  let ownMessage = false;
  // The space over the next turn's first row.
  let turnStart = TURN_START;
  // The owner's last bubble and where it stands in `out`.
  let bubble: { at: number; item: Item } | undefined;
  /** The turn that `group` holds, by its record: how it stands, when it ended, and which rows began after that. */
  const turnNow = () => {
    const own = timingForTurn(turnTimings, userItemId ?? before);
    // The turn with the ones the provider began on its own after it: its end is the last of theirs, and their rows are its own.
    const timing = agentId ? own : turnWithFollowUps(turnTimings, own);
    // A turn that ended is over, also while the next one starts before its message lands: it keeps its
    // end, and a call it left running is not the running step. A row begun after its end is a turn's that came without one.
    // So is a turn the service cut off (unknown without an end) while the stream is up, up to the next turn's start.
    const turn = turnState(timing, connected);
    const cut = turn === 'cut';
    const end = cut ? turnTimings[turnTimings.indexOf(own!) + 1]?.started_at : timing?.ended_at;
    const endedAt = end ? Date.parse(end) : cut ? Infinity : Number.NaN;
    const begunSince = ({ item }: Entry) => !!item && !item.kept_cache && !(Date.parse(item.time) < endedAt);
    return { timing, turn, endedAt, begunSince };
  };
  /** Where `group` has its last row of this kind, with only quiet rows after it; -1 without one. */
  const quietRow = (kind: 'subagent_end' | 'kept_cache') => {
    let at = group.length - 1;
    while (at >= 0 && !group[at].item?.[kind] && (group[at].item?.subagent_end || group[at].item?.kept_cache)) at--;
    return group[at]?.item?.[kind] ? at : -1;
  };
  const flush = (last = false, boundary = true) => {
    const { timing, turn, endedAt, begunSince } = turnNow();
    // Copilot records the notes of a prompt before the prompt: those from after this turn's end are the next one's, and
    // stand between the two. While that prompt is on its way they wait for it: their place depends on what it is.
    const ahead: Item[] = [];
    while (Number.isFinite(endedAt) && isUamNotice(group.at(-1)?.item) && begunSince(group.at(-1)!))
      ahead.unshift(group.pop()!.item!);
    turnStart = TURN_START;
    const drawAhead = () => {
      if (kept)
        out.push(
          contained(kept, <Turn item={kept} sessionId={sessionId} streaming={false} className={arrival(kept.id)} />),
        );
      if (last && working) return;
      for (const item of ahead) {
        const className = cn(arrival(item.id), turnStart);
        out.push(contained(item, <Turn item={item} sessionId={sessionId} streaming={false} className={className} />));
        turnStart = '';
      }
    };
    const open = turn === 'idle' || turn === 'running' || group.some(begunSince);
    const runs = last && working && open;
    // UAM kept the cache since the turn ended: that stands under its end line, until the agent goes on.
    const keptAt = runs ? -1 : quietRow('kept_cache');
    const kept = keptAt < 0 ? undefined : group.splice(keptAt, 1)[0].item;
    const showEnd = showTurnEnd(timing, { hasContent: group.length > 0, boundary, last, live: live && open });
    if (runs) showedWorking = true;
    // The Thread's last turn carries how it ended early; an earlier one says so from its own timing.
    const ended = last && liveCard && !runs ? ending : undefined;
    if (!group.length) {
      if (runs && !agentId) out.push(<TurnStatus key={`live-${userItemId ?? 'start'}`} working timing={timing} main />);
      else if (showEnd || ended)
        out.push(
          <TurnStatus
            key={`end-${timing?.id ?? userItemId ?? 'start'}`}
            timing={timing}
            empty={ownMessage && (!last || liveCard)}
            ending={ended}
          />,
        );
      drawAhead();
      return;
    }
    const groupLive = live && group.some((entry) => entry.item && foreground.has(entry.item.id) && begunSince(entry));
    // What the turn left sits on its end line: the reply that ends it brings copy, the turn's
    // menu and its outcome; a turn without one (still working, or ended without a reply) has its files alone.
    const lastReply = group
      .map((e) => e.item)
      .filter((i): i is Item => !!i && !i.agent_id && i.kind === 'assistant')
      .at(-1);
    const first = (group[0].item ?? group[0].interaction).id;
    const id = (first && turnIds.get(first)) ?? userItemId ?? 'start';
    const reply = inline ? replies?.byKey.get(userItemId ?? 'start') : undefined;
    const spawned = reply?.subagents ?? NO_SUBAGENTS;
    out.push(
      <SettledTurn
        key={`turn-${id}`}
        id={id}
        entries={group}
        agentId={agentId}
        sessionId={sessionId}
        planVersion={planVersion}
        planAvailable={planAvailable}
        timing={timing}
        open={open}
        runs={runs}
        showEnd={showEnd}
        live={groupLive}
        liveSince={endedAt}
        streamingId={groupLive ? streamingId : undefined}
        replyKey={userItemId ?? 'start'}
        lastReply={lastReply}
        end={groupLive ? undefined : lastReply && replyEnd?.get(lastReply.id)}
        latest={last && liveCard}
        final={groupLive ? undefined : userItemId && replied.get(userItemId)}
        approvals={linked}
        peers={agentId ? undefined : peers}
        arrival={arrival}
        replyActions={replyActions}
        subagentOf={subagentOf}
        scratch={scratch}
        changedLine={changedLine}
        onOpenChanges={onOpenChanges}
        spawned={spawned}
        calls={reply?.calls.length}
        ending={ended}
      />,
    );
    // The Threads the turn started, at the "Started …" point.
    for (const { item } of group) {
      const child = item && cardsByCall.get(item.id);
      if (child) out.push(<ChildCard key={`child-${child.id}`} thread={child} />);
    }
    drawAhead();
    group = [];
  };
  const flow = mergeByTime(items, [...loose, ...questions]);
  // What is left of a notice whose news stands at the head of its turn (WakeLines), by its item; null for nothing.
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
    const uam = uamTurns.get(entry.item.id) ?? (agentId ? undefined : storedRestart(entry.item));
    // A question or a permission a restart cut off is asked again: the calls it cut and the CLI's warning about them go.
    const again = uam?.uam_prompt === 'resume_answer' || uam?.uam_prompt === 'resume_permission';
    const noise = again && group.length > 0 && group.every(restartNoise);
    if (again) group = group.filter((e) => !restartNoise(e));
    const woke = wakes.get(entry.item.id);
    let news: ReturnType<typeof wakeNews>['lines'] = [];
    if (woke) {
      const next = flow.findIndex((e, i) => i > at && !!e.item && isRealUserTurn(e.item));
      const turn = flow.slice(at + 1, next < 0 ? undefined : next);
      // A note that the turn before got before its end is that turn's. A turn that was cut off does not say when it ended.
      const past = turnNow();
      const [before] = leadingNotes(group.filter((e) => past.turn === 'cut' || past.begunSince(e)).reverse());
      const [after, rest] = leadingNotes(turn);
      const taken = wakeNews(woke.woke!, [...before, ...after], rest);
      news = taken.lines;
      lifted = taken.left;
      group = group.flatMap((e) => without(e) ?? []);
    }
    flush(false, !noise);
    userItemId = entry.item.id;
    ownMessage = true;
    if (uam) {
      const turn = { timing: uam, text: entry.item.text };
      const restart = uam.uam_prompt?.startsWith('resume');
      if (restart && restarts?.at === out.length - 1) {
        restarts.turns = [...restarts.turns, turn];
        out[restarts.at] = (
          <UamPromptCaption
            key={`uam-${restarts.turns[0].timing.id}`}
            turns={restarts.turns}
            className={restarts.className}
          />
        );
        return;
      }
      const className = cn(arrival(entry.item.id), turnStart);
      out.push(<UamPromptCaption key={`uam-${uam.id}`} turns={[turn]} className={className} />);
      restarts = restart ? { at: out.length - 1, turns: [turn], className } : undefined;
      return;
    }
    if (woke) {
      out.push(
        <WakeLines
          key={`wake-${entry.item.id}`}
          lines={news}
          at={woke.started_at}
          className={cn(arrival(entry.item.id), turnStart)}
        />,
      );
      return;
    }
    const ci = ciTurns.get(entry.item.id);
    if (ci) {
      out.push(
        <CICaption
          key={`ci-${entry.item.id}`}
          timing={ci}
          text={entry.item.text}
          className={cn(arrival(entry.item.id), turnStart)}
        />,
      );
      return;
    }
    // The check gate's prompt: its note in the turn before says it was sent.
    if (entry.item.text?.startsWith(CHECK_GATE_PROMPT)) return;
    // A message of attachments alone and the owner's message next to it, with nothing between them, are one bubble:
    // the first one's (its Edit rewinds to before both).
    const prev = bubble?.at === out.length - 1 ? bubble.item : undefined;
    const item =
      prev && (attachmentsOnly(prev) || attachmentsOnly(entry.item)) && !peers.has(prev.id) && !peers.has(entry.item.id)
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
        className={cn(arrival(item.id), turnStart)}
        asideTurn={!agentId && !replied.has(entry.item.id) ? entry.item.id : undefined}
        peer={agentId ? undefined : peers.get(item.id)}
        onEdit={agentId ? undefined : onEdit}
        editBlocked={editBlocked}
      />,
    );
    if (item !== entry.item) out[out.length - 1] = node;
    else out.push(node);
    bubble = { at: out.length - 1, item };
  });
  flush(true);
  return (
    <SessionContext.Provider value={sessionId}>
      <WorkdirContext.Provider value={workdir}>
        <CardedThreads.Provider value={carded}>{out}</CardedThreads.Provider>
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

/** UAM's note after a restart, by its first sentence in every wording it has had, and what it asked of the agent. */
const RESTART_NOTES: [RegExp, NonNullable<TurnTiming['uam_prompt']>][] = [
  [/^UAM restarted while you were waiting for my answer\./, 'resume_answer'],
  [/^UAM restarted while you were waiting for permission\./, 'resume_permission'],
  [/^UAM restarted during your last turn\./, 'resume'],
  [/^UAM restarted while your background work was running\./, 'resume'],
];
/**
 * A restart note stored before its turn was marked as UAM's (`uam_prompt`): the same caption as a marked one, never the
 * owner's bubble.
 */
function storedRestart(item: Item): TurnTiming | undefined {
  const kind = RESTART_NOTES.find(([note]) => note.test(item.text ?? ''))?.[1];
  return kind && { id: item.id, user_item_id: item.id, started_at: item.time, state: 'completed', uam_prompt: kind };
}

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

/** Keep group IDs across backward extension without retaining any row content. */
function useGroupIdentities(items: Item[]) {
  const [saved, setSaved] = useState(() => ({ items, ids: groupIdentities(items) }));
  if (saved.items !== items) {
    const next = { items, ids: groupIdentities(items, saved.ids) };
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
