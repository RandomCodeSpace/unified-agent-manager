import {
  BodyNotice,
  DetailVisibility,
  useDetailVisibility,
  useBodyCopy,
  useDisclosure,
  useItemBody,
  useEditDiff,
  useWholeText,
  type WholeText,
} from './Details';
import {
  Archive,
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  CircleStop,
  Copy,
  CornerDownRight,
  Ellipsis,
  FileDiff,
  FilePen,
  FilePlus,
  Files,
  FileText,
  FolderSearch,
  GitBranch,
  Globe,
  Image as ImageIcon,
  MessageCircle,
  MessageCircleQuestion,
  Minus,
  Pause,
  Pencil,
  Plug,
  RotateCcw,
  Search,
  ShieldQuestionMark,
  Signpost,
  Terminal,
  TriangleAlert,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  Fragment,
  Suspense,
  createContext,
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Contained } from './VisualBoundary';
import type {
  ChildEvent,
  ChildThread,
  ForkWake,
  Interaction,
  Item,
  NativeFileEdit,
  SessionSummary,
  Subagent,
  TodoCounts,
  ToolStatus,
  TurnPeer,
  TurnTiming,
} from '../api';
import { useApi } from '../ApiContext';
import { todoTally } from '../lib/todos';
import { shownState, taskNeed } from '../lib/tasks';
import { proseOnly } from '../lib/richMarkdown';
import { isSurfaceCall, parseActionLine } from '../lib/surface';
import { SurfaceActionChip } from './SurfaceActionChip';
import { localHints } from '../lib/fileReferences';
import { usePreview } from '../lib/previewContext';
import { useCopied } from '../lib/clipboard';
import { cn } from '../lib/cn';
import { formatCount, lineCountsText } from '../lib/cost';
import {
  agentIdOf,
  approvalMark,
  BUDGET_STOPPED,
  askedOn,
  callProduct,
  isChartCall,
  isPublishCall,
  callWords,
  changedFiles,
  editCounts,
  firstLine,
  foldLabel,
  scratchPlan,
  currentStep,
  duration,
  foregroundItems,
  formatMs,
  itemTook,
  completedDuration,
  localToolMs,
  promoted,
  stepResult,
  summarizeTurn,
  timelineRows,
  timingForTurn,
  turnElapsed,
  showTurnEnd,
  linkInteractions,
  mergeByTime,
  peerText,
  questionOf,
  readableInput,
  toolKind,
  toolLabel,
  type AskedQuestion,
  type Entry,
  type StepIcon,
  type StepWords,
  type TimelineRow,
  type TurnSummary,
  type WordTone,
} from '../lib/transcript';
import { groupIdentities } from '../lib/historyState';
import { isRealUserTurn, openCall, turnState } from '../lib/turnState';
import { namedSubagent, parentMap, replyIndex, type IdentityTone } from '../lib/subagents';
import { receipts, type Stamp } from '../lib/receipts';
import { gitLabCandidates, type GitLabOrigin } from '../lib/gitlabRefs';
import { GitLabItemsContext, TurnStrip } from './GitLabStrip';
import { NoRecordSlot, Receipts } from './Receipts';
import { ReferenceProse } from './ReferenceCite';
import { useReferenceLedger } from './References';
import { AsideChip, useTurnHasAsides } from './AskAside';
import { ImageThumbs, ItemAttachments } from './Attachments';
import {
  CodeBlock,
  FileRef,
  Highlighted,
  LineCounts,
  Markdown,
  PlainText,
  SessionContext,
  Skeleton,
  StepDots,
  SubagentLinkContext,
  Summary,
  WorkdirContext,
  clockTime,
  dateTime,
} from './common';
import { APPROVAL_ICONS } from './Interactions';
import { LiveOutput } from './LiveOutput';
import {
  LiveSubagents,
  SubagentChip,
  SubagentTag,
  useFusionRoute,
  useLiveSubagentIds,
  useScope,
  useSubagentReplies,
} from './Subagents';
import { todoBlocks } from './StatusLine';
import { TurnTodo } from './Todos';
const TurnWaybill = lazy(() => import('./TurnWaybill').then((m) => ({ default: m.TurnWaybill })));
import { PlanNotice } from './Plan';
import { Blocks, type Block } from './ui/blocks';
import { Button, rowClass } from './ui/button';
import { Chip } from './ui/chip';
import { Collapse, usePresence } from './ui/collapse';
import { PHONE } from './ui/dialog';
import { ContextMenu, Menu, useLazyContextMenu, type ActionItem } from './ui/menu';
import { Tip } from './ui/tooltip';
import { TaskList, useTaskActions } from './taskActions';

/** A chart card loads with the first chart shown, never with the app; meanwhile it stands as the card does while its rows load. */
const TurnChangesReader = lazy(() => import('./TurnChanges').then((m) => ({ default: m.TurnChangesReader })));

const ChartCard = lazy(() => import('./Chart').then((m) => ({ default: m.ChartCard })));
const SurfaceCard = lazy(() => import('./Surface').then((m) => ({ default: m.SurfaceCard })));
const ArtifactCard = lazy(() => import('./Artifacts').then((m) => ({ default: m.ArtifactCard })));
const InlinePatch = lazy(() => import('./Changes').then((m) => ({ default: m.InlinePatch })));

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
  /** The window ends at the live tail: the live subagent rows sit at its foot. */
  liveCard?: boolean;
  /** Open the Changes sheet on a turn's edits, from its "Changed n files" line; `latest` when it is the Task's latest turn. */
  onOpenChanges?: (turn: { files: string[]; latest: boolean }) => void;
  /** Keep a compact turn's "Changed n files" line; off where the Task's folder has no Changes view (no Git). */
  changedLine?: boolean;
  /** The full current workspace Changes view, separate from historical native facts. */
  onOpenThreadChanges?: () => void;
  readersActive?: boolean;
  readerGeneration?: string;
  /** The conversation is being compacted: the foot shows no step (the strip says so). */
  compacting?: boolean;
  /** Branch the exact owner message at the final reply's stable foot. */
  onBranch?: BranchReply;
  /** Rewind to before the exact owner message of a finished reply. */
  onRewind?: BranchReply;
  /** Edit an owner message in the composer, to rewind and send the edit: the Edit on every message of the owner's. */
  onEdit?: BranchReply;
  /** Why no message can be edited now ('' when one can): Edit stays on each message, dimmed, and says this. */
  editBlocked?: string;
}

type BranchReply = (userItemId: string, anchor: HTMLElement | null) => void;

const NO_SUBAGENTS: Subagent[] = [];
const NO_TONES: ReadonlyMap<string, IdentityTone> = new Map();

/** Per reply's subagent list, the link its bold and inline code spans draw for the one subagent they name (`namedSubagent`); kept so a streamed token re-renders none of them. */
const linkers = new WeakMap<readonly Subagent[], (text: string, code: boolean) => ReactNode>();
function subagentLinker(subagents: readonly Subagent[]) {
  if (!subagents.length) return null;
  let linker = linkers.get(subagents);
  if (!linker) {
    linker = (text, code) => {
      const s = namedSubagent(text, subagents, code);
      return s ? (
        <SubagentTag id={s.id} name={s.name} prose>
          {code ? <code>{text}</code> : <strong>{text}</strong>}
        </SubagentTag>
      ) : null;
    };
    linkers.set(subagents, linker);
  }
  return linker;
}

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
 * the chip and each row open the strip's sheet.
 */
const NO_CHILDREN: ChildThread[] = [];
const NO_WAKES: ForkWake[] = [];
/** What a wake caption shows of its turn: a timing of this Thread, or one a branch inherited. */
type Wake = Pick<TurnTiming, 'woke' | 'started_at'>;
const NO_CARDS: ReadonlySet<string> = new Set();
/** The started Threads that have a card: their `uam thread:` notes are not drawn as lines. */
const CardedThreads = createContext(NO_CARDS);

const NO_TIMINGS: TurnTiming[] = [];
const NO_STEERED: { id: string; peer: TurnPeer }[] = [];

/** `list`, or the previous one while its entries are the same: a caller that filters anew on every frame keeps caches keyed on it. */
function useSameList<T>(list: T[]): T[] {
  const [held, setHeld] = useState(list);
  if (held === list || sameList(held, list)) return held;
  setHeld(list);
  return list;
}

const sameList = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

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
  compacting = false,
  liveCard = false,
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
  // Background commands or Fusion's phases at work bring the live rows up without a subagent.
  const liveWork = useScope((d) => d.commands.length > 0 || !!d.fusion) ?? false;
  // Which reply spawned which subagent comes from the identity index (the Task's `SubagentScope`), never from the window.
  const scoped = useSubagentReplies();
  const unscoped = useMemo(
    () => (scoped || !inline ? undefined : replyIndex(identityItems, subagents)),
    [scoped, inline, identityItems, subagents],
  );
  const replies = scoped ?? unscoped;
  const tones = replies?.tones ?? NO_TONES;
  const liveIds = useLiveSubagentIds();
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
  const cardedIds = [...cardsByCall.values()].map((t) => t.id).join('\n');
  const carded = useMemo(() => (cardedIds ? new Set(cardedIds.split('\n')) : NO_CARDS), [cardedIds]);
  // The turns uam started to deliver a started Thread's note, by their prompt's item.
  const wakes = new Map<string, Wake>(
    agentId
      ? []
      : [...forkWakes, ...turnTimings].flatMap((t) =>
          t.woke?.length && t.user_item_id ? [[t.user_item_id, t] as const] : [],
        ),
  );
  const streamingId = working ? liveItems.at(-1)?.id : undefined;
  const replyEnd = useMemo(() => replyEnds(identityItems, turnTimings, working), [identityItems, turnTimings, working]);
  const subagentOf = useCallback((item: Item) => (inline ? byParent.get(item.id) : undefined), [inline, byParent]);
  const scratch = useMemo(() => scratchPlan(planPath, workdir), [planPath, workdir]);

  const foreground = new Set(foregroundItems(items).map((item) => item.id));
  // A turn's asides chip sits in its reply's foot once it ended with one, else in its message's foot.
  // The reply that ends each ended turn, by the turn's key: known from the index, also while that reply is outside the window.
  const replied = new Map(replyEnd ? [...replyEnd].map(([reply, end]) => [end.turn, reply]) : []);
  const out: ReactNode[] = [];
  let group: Entry[] = [];
  let showedWorking = false;
  const firstIndex = identityItems.findIndex((item) => item.id === items[0]?.id);
  let userItemId: string | undefined = identityItems
    .slice(0, Math.max(0, firstIndex))
    .reverse()
    .find(isRealUserTurn)?.id;
  // The turn's message is in this window, so all of its reply would be too (the last one only when the window reaches the live tail).
  let ownMessage = false;
  let footLive = live;
  const flush = (last = false, boundary = true) => {
    const timing = timingForTurn(turnTimings, userItemId);
    // A turn that ended is over, also while the next one starts before its message lands: it keeps its
    // end, and a call it left running is not the running step. A row begun after its end is a turn's that came without one.
    // So is a turn the service cut off (unknown without an end) while the stream is up, up to the next turn's start.
    const turn = turnState(timing, connected);
    const cut = turn === 'cut';
    const end = cut ? turnTimings[turnTimings.indexOf(timing!) + 1]?.started_at : timing?.ended_at;
    const ended = end ? Date.parse(end) : cut ? Infinity : Number.NaN;
    const begunSince = (entry: Entry) => !!entry.item && !(Date.parse(entry.item.time) < ended);
    const open = turn === 'idle' || turn === 'running' || group.some(begunSince);
    const showEnd = showTurnEnd(timing, { hasContent: group.length > 0, boundary, last, live: live && open });
    if (!group.length) {
      if (showEnd)
        out.push(<TurnStatus key={`end-${timing!.id}`} timing={timing} empty={ownMessage && (!last || liveCard)} />);
      return;
    }
    const groupLive = live && group.some((entry) => entry.item && foreground.has(entry.item.id) && begunSince(entry));
    if (last) footLive = groupLive;
    const runs = last && working && open;
    if (runs) showedWorking = true;
    // What the turn left sits in its card's head: the reply that ends it brings copy, the turn's
    // menu and its outcome chips; a turn without one (still working, or ended without a reply) has its edits' chip alone.
    const lastReply = group
      .map((e) => e.item)
      .filter((i): i is Item => !!i && !i.agent_id && i.kind === 'assistant')
      .at(-1);
    const first = (group[0].item ?? group[0].interaction).id;
    const id = (first && turnIds.get(first)) ?? userItemId ?? 'start';
    const reply = inline ? replies?.byKey.get(userItemId ?? 'start') : undefined;
    const spawned = reply?.subagents ?? NO_SUBAGENTS;
    // The live rows show every one of them under their own chip: its chip waits until they leave. Every call has spawned one
    // they show (a nested subagent's call may or may not be among the reply's: it is in its parent's transcript).
    const covered = !!(
      liveCard &&
      liveIds &&
      reply &&
      spawned.every((s) => liveIds.has(s.id)) &&
      reply.calls.every((call) => spawned.some((s) => s.parent_tool_call_id === call))
    );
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
        streamingId={groupLive ? streamingId : undefined}
        replyKey={userItemId ?? 'start'}
        lastReply={lastReply}
        end={lastReply && replyEnd?.get(lastReply.id)}
        latest={last && liveCard}
        final={userItemId && replied.get(userItemId)}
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
        chip={!covered}
        tones={tones}
      />,
    );
    // The Threads the turn started, at the "Started …" point.
    for (const { item } of group) {
      const child = item && cardsByCall.get(item.id);
      if (child) out.push(<ChildCard key={`child-${child.id}`} thread={child} />);
    }
    group = [];
  };
  mergeByTime(items, [...loose, ...questions]).forEach((entry) => {
    if (!entry.item || !isRealUserTurn(entry.item)) {
      // A notice of nothing but notes the cards show is no row, under any turn.
      if (
        entry.item?.kind === 'notice' &&
        UAM_NOTES.test(entry.item.text ?? '') &&
        noteParts(entry.item.text ?? '').every((part) => cardedNote(part, carded))
      )
        return;
      group.push(entry);
      return;
    }
    flush();
    userItemId = entry.item.id;
    ownMessage = true;
    const woke = wakes.get(entry.item.id);
    if (woke) {
      out.push(<WakeCaption key={`wake-${entry.item.id}`} timing={woke} className={arrival(entry.item.id)} />);
      return;
    }
    out.push(
      contained(
        entry.item,
        <UserBubble
          item={entry.item}
          sessionId={sessionId}
          className={arrival(entry.item.id)}
          asideTurn={!agentId && !replied.has(entry.item.id) ? entry.item.id : undefined}
          peer={agentId ? undefined : peers.get(entry.item.id)}
          onEdit={agentId ? undefined : onEdit}
          editBlocked={editBlocked}
        />,
      ),
    );
  });
  flush(true);
  // Compact draws no live activity row, so the foot shows the current step itself, unfolded.
  const step =
    working && !compacting
      ? currentStep(
          items,
          { live: footLive, streamingId: footLive ? streamingId : undefined, approvals: linked },
          ownsProduct,
        )
      : null;
  // A streaming thought is the strip's "Thinking" and its peek: the foot shows only a running call.
  const current = step?.item?.kind === 'tool' && (
    <LiveStep
      key={step.item.id}
      item={step.item}
      live={live}
      sessionId={sessionId}
      approvals={linked.get(step.item.id)}
    />
  );
  return (
    <SessionContext.Provider value={sessionId}>
      <WorkdirContext.Provider value={workdir}>
        <CardedThreads.Provider value={carded}>{out}</CardedThreads.Provider>
        {working && !showedWorking && (
          <TurnStatus working timing={turnTimings.at(-1)?.state === 'working' ? turnTimings.at(-1) : undefined} />
        )}
        {!agentId && liveCard && (inline || liveWork) && <LiveSubagents />}
        <WorkingTail working={working} turnId={userItemId ?? 'start'} current={current} />
      </WorkdirContext.Provider>
    </SessionContext.Provider>
  );
});

/**
 * Compact (DESIGN.md turn line): the entries that stand in the answer, in order. Prose,
 * notices and steer bubbles; the promoted work, that is a question that no longer waits and
 * what a call produced (the images its result returned, a chart) without the
 * call's row. Every other call, failed ones included, is in the turn line and its timeline; a
 * subagent's call is on the reply's subagent chip.
 */
function renderCompact(
  entries: Entry[],
  ctx: RenderContext,
  special: (item: Item) => ReactNode | null,
  own: (item: Item) => boolean,
  /** The reply that ends the turn, once it has ended. */ final?: string,
): ReactNode[] {
  const out: ReactNode[] = [];
  // Process notes (DESIGN.md process notes): an ended turn's replies before the one that ends it, when they are prose alone,
  // read quieter on one rail, each run of them together. Only an ended turn has any, so nothing changes size while it streams.
  let notes: ReactNode[] = [];
  let firstNote = '';
  const push = (node: ReactNode) => {
    if (notes.length)
      out.push(
        <div key={`notes-${firstNote}`} data-notes="" className={NOTES}>
          {notes}
        </div>,
      );
    notes = [];
    if (node) out.push(node);
  };
  for (const entry of entries) {
    // A pending request is the action card under the transcript; it is not drawn twice.
    if (entry.interaction?.state === 'pending' || !promoted(entry, { live: ctx.live, approvals: ctx.approvals }, own))
      continue;
    if (entry.interaction) {
      const ix = entry.interaction;
      push(
        contained(
          ix,
          <QuestionBlock id={ix.id} asked={questionOf(undefined, ix, ctx.live)!} className={ctx.arrival(ix.id)} />,
        ),
      );
      continue;
    }
    const item = entry.item;
    if (item.kind === 'user') {
      push(
        contained(
          item,
          <UserBubble
            item={item}
            peer={ctx.peers?.get(item.id)}
            sessionId={ctx.sessionId}
            className={ctx.arrival(item.id)}
          />,
        ),
      );
      continue;
    }
    if (item.kind !== 'tool') {
      if (final && item.id !== final && isNote(item)) {
        if (notes.length === 0) firstNote = item.id;
        // No arrival class: the reply was on screen whole a moment ago, so it must not rise in again as a note.
        notes.push(contained(item, <Turn item={item} sessionId={ctx.sessionId} streaming={false} note />));
        continue;
      }
      push(
        contained(
          item,
          <Turn
            item={item}
            sessionId={ctx.sessionId}
            planVersion={ctx.planVersion}
            planAvailable={ctx.planAvailable}
            streaming={item.id === ctx.streamingId && !!item.partial}
            endedAt={ctx.thoughtEnd.get(item.id)}
            stamps={ctx.receipts?.get(item.id)}
            ends={item.id === final}
            replied={!!item.completion?.summary && entries.some((e) => e.item?.id === `completion-reply:${item.id}`)}
            className={ctx.arrival(item.id)}
          />,
        ),
      );
      continue;
    }
    const node = special(item);
    if (node) {
      push(contained(item, node));
      continue;
    }
    const asked = askedOn(item, ctx.approvals, ctx.live);
    if (asked && asked.outcome !== 'pending')
      push(contained(item, <QuestionBlock id={item.id} asked={asked} className={ctx.arrival(item.id)} />));
    else
      push(
        contained(
          item,
          <ToolRow
            item={item}
            live={ctx.live}
            sessionId={ctx.sessionId}
            approvals={ctx.approvals.get(item.id)}
            className={ctx.arrival(item.id)}
          />,
        ),
      );
  }
  push(null);
  return out;
}

/** Whether a call's product stands in the answer in its own card (`CallProduct`). */
const ownsProduct = (item: Item) =>
  callProduct(item) === 'chart' || callProduct(item) === 'surface' || callProduct(item) === 'artifact';

/** Two lists of entries for the same items and requests. */
const sameEntries = (a: Entry[], b: Entry[]) =>
  a.length === b.length && a.every((x, i) => (x.item ?? x.interaction) === (b[i].item ?? b[i].interaction));

interface SettledTurnProps {
  id: string;
  entries: Entry[];
  agentId?: string;
  sessionId: string;
  planVersion?: number;
  planAvailable?: boolean;
  timing?: TurnTiming;
  /** The turn has not ended: its reply has no receipts yet. */
  open: boolean;
  /** The Thread's running turn: its head says it works. */
  runs: boolean;
  showEnd: boolean;
  live: boolean;
  streamingId?: string;
  replyKey: string;
  /** The main agent's last reply in the turn. */
  lastReply?: Item;
  /** The turn's end, once a reply ends it. */
  end?: ReplyEnd;
  /** The Thread's latest turn, at the live tail. */
  latest: boolean;
  /** The reply that ends the turn, once it has ended. */
  final?: string;
  approvals: Map<string, Interaction[]>;
  peers?: ReadonlyMap<string, TurnPeer>;
  arrival: (id: string) => string;
  replyActions: ReplyActions;
  subagentOf: (item: Item) => Subagent | undefined;
  scratch?: (path: string) => boolean;
  changedLine: boolean;
  onOpenChanges?: (turn: { files: string[]; latest: boolean }) => void;
  spawned: Subagent[];
  calls?: number;
  chip: boolean;
  tones: ReadonlyMap<string, IdentityTone>;
}

/**
 * One turn with content: what stands in the answer, then its head. It draws again only when its entries or what it is
 * told changes, so while a reply streams the turns that ended hold and only the open one draws.
 */
const SettledTurn = memo(
  function SettledTurn({
    id,
    entries,
    agentId,
    sessionId,
    planVersion,
    planAvailable,
    timing,
    open,
    runs,
    showEnd,
    live,
    streamingId,
    replyKey,
    lastReply,
    end,
    latest,
    final,
    approvals,
    peers,
    arrival,
    replyActions,
    subagentOf,
    scratch,
    changedLine,
    onOpenChanges,
    spawned,
    calls,
    chip,
    tones,
  }: Readonly<SettledTurnProps>) {
    const gitlab = useContext(GitLabItemsContext);
    const items = entries.flatMap((e) => (e.item ? [e.item] : []));
    const receipts = new Map<string, Stamp[]>();
    let refs: Item[] | undefined;
    // The turn's last reply, once the turn is over, gets its receipts from the turn's calls (the main agent's, held here),
    // and the GitLab items the turn touched, when the Thread's project is a signed-in GitLab one.
    if (!agentId && !open && lastReply && end) {
      if (lastReply.text) receipts.set(lastReply.id, stampsFor(lastReply, items));
      if (gitlab) refs = gitLabCallsFor(lastReply, items, gitlab.origin);
    }
    const ctx: RenderContext = {
      peers,
      replyActions,
      sessionId,
      planVersion,
      planAvailable,
      live,
      streamingId,
      thoughtEnd: thoughtEnds(items),
      receipts,
      arrival,
      approvals,
      subagentOf,
    };
    // One status row heads the turn and keeps its slot while it runs, so "Took 12s" lands there
    // at the end and streamed content lands below it: nothing on screen moves at either moment.
    // Compact: the head row carries the turn's counts and opens its timeline; only promoted
    // entries stand in the answer, and a steer bubble sits in the turn at its place.
    const summary = summarizeTurn(entries, { live, streamingId, approvals, scratch });
    const changed = changedFiles(entries, scratch);
    const edits =
      changedLine && changed.length > 0
        ? turnChangeFor(lastReply ?? entries[0].item, changed, latest, onOpenChanges, editCounts(entries, scratch))
        : undefined;
    // What a call produced for the person stands in the answer while the call folds like any
    // other: a chart or the images its result returned.
    const product = (item: Item) =>
      callProduct(item) ? (
        <CallProduct
          key={`${item.agent_id ?? 'main'}:${item.id}`}
          item={item}
          sessionId={sessionId}
          className={arrival(item.id)}
        />
      ) : null;
    return (
      <TurnShell
        replyKey={replyKey}
        head={
          runs || showEnd || summary.count > 0 || spawned.length > 0 || end || edits ? (
            <TurnHead
              id={id}
              agentId={agentId}
              working={runs}
              timing={timing}
              at={timing?.ended_at ?? end?.at}
              summary={summary}
              entries={entries}
              ctx={ctx}
              subagents={spawned}
              calls={calls}
              chip={chip}
              replyKey={replyKey}
              tones={tones}
              reply={end ? lastReply : undefined}
              end={end}
              edits={edits}
              gitlab={refs}
            />
          ) : null
        }
      >
        <SubagentLinkContext.Provider value={subagentLinker(spawned)}>
          {renderCompact(entries, ctx, product, ownsProduct, final)}
        </SubagentLinkContext.Provider>
      </TurnShell>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof SettledTurnProps)[]).every((key) => {
      if (key === 'entries') return sameEntries(a.entries, b.entries);
      // Rebuilt with every history page (the identity index grows); only this reply's subagents and their tones draw here.
      if (key === 'spawned') return sameList(a.spawned, b.spawned);
      if (key === 'tones') return sameTones(a.tones, b.tones, b.spawned);
      return Object.is(a[key], b[key]);
    }),
);

/** The tones of `subagents` read the same in both maps. */
const sameTones = (
  a: ReadonlyMap<string, IdentityTone>,
  b: ReadonlyMap<string, IdentityTone>,
  subagents: readonly Subagent[],
) => a === b || subagents.every((s) => a.get(s.id) === b.get(s.id));

/** One transcript entry that fails alone; it draws again when the entry changes. */
function contained(entry: { id: string }, node: ReactNode): ReactNode {
  return (
    <Contained key={entry.id} what="This message" of={entry}>
      {node}
    </Contained>
  );
}

/** Each reply's verdict, kept while its text is unchanged: the parse runs once per reply. */
const proseOf = new WeakMap<Item, { text: string; prose: boolean }>();
/** Whether a main-agent reply held whole is prose alone (`proseOnly`). */
function isNote(item: Item): boolean {
  if (item.kind !== 'assistant' || item.agent_id || item.clipped || !item.text) return false;
  let held = proseOf.get(item);
  if (held?.text !== item.text) proseOf.set(item, (held = { text: item.text, prose: proseOnly(item.text) }));
  return held.prose;
}

/** A run of process notes: 4px apart on a fading rail, 10px from the head above and the reply below. */
const NOTES =
  "relative mt-0.5 -mb-0.5 flex flex-col gap-1 pl-3 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:fade-rule-y before:content-['']";

/** Where the turn's head puts its slot for the reply's "no record" line (`NoRecordSlot`). */
const NoRecordSlotRef = createContext<((slot: HTMLElement | null) => void) | undefined>(undefined);

/** Where the reply that ends a turn puts its slot for the turn's sign-off (`TurnHead`). */
const SignOffSlotRef = createContext<((slot: HTMLElement | null) => void) | undefined>(undefined);
/** The slot itself: the sign-off renders into it, else in place at the turn's foot. */
const SignOffSlot = createContext<HTMLElement | null>(null);

/**
 * One turn: what stands in the answer, then its sign-off. The reply that ends the turn holds the
 * sign-off's slot after its last words; the sign-off holds the slot for the reply's "no record" line (Receipts).
 */
function TurnShell({ replyKey, head, children }: Readonly<{ replyKey: string; head: ReactNode; children: ReactNode }>) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [sign, setSign] = useState<HTMLElement | null>(null);
  return (
    <div data-reply={replyKey} className="group/turn flex flex-col gap-3">
      <SignOffSlotRef.Provider value={setSign}>
        <NoRecordSlot.Provider value={slot}>{children}</NoRecordSlot.Provider>
      </SignOffSlotRef.Provider>
      <NoRecordSlotRef.Provider value={setSlot}>
        <SignOffSlot.Provider value={sign}>{head}</SignOffSlot.Provider>
      </NoRecordSlotRef.Provider>
    </div>
  );
}

/** The turn sign-off (DESIGN.md turn sign-off): one caption line that wraps whole onto the next line, then within itself on a narrow screen. */
const SIGN =
  'inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 align-baseline text-caption tabular-nums text-faint select-none';
/** A ghost `xs` Button on the sign-off, kept to the caption line's 20px: its hit area reaches past the line. Its width may pass the line's by the 8px its margins take back, or a button alone on the line is clipped. */
const SIGN_BUTTON =
  '-mx-1 flex h-5 min-w-0 max-w-[calc(100%+--spacing(2))] justify-start gap-1 px-1 text-left font-normal pointer-coarse:after:-inset-y-3 [&_svg]:size-3';
/** The status row a turn shows before any of it lands: "Working 8s", then "Took 12s" when it ends without one. */
const HEAD = 'flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5 text-ui tabular-nums text-muted';

/** The tip on a turn's duration slot: whether the time shown was recorded. */
const durationTitle = (elapsed: string | null) =>
  elapsed ? 'Recorded foreground turn duration' : 'Turn duration was not recorded.';

/** `nodes` without the empty ones, a faint dot between each. */
function dotted(nodes: ReactNode[]): ReactNode[] {
  return nodes.filter(Boolean).flatMap((node, i) => [
    ...(i
      ? [
          <span key={`dot-${i}`} aria-hidden="true" className="text-faint">
            ·
          </span>,
        ]
      : []),
    <Fragment key={i}>{node}</Fragment>,
  ]);
}

/** The ended turn's time split, "model 41s · local 3s · waiting on you 5m", each part only when recorded. */
function timeSplit(timing: TurnTiming, entries: Entry[]): string {
  const paused = timing.paused_ms ?? 0;
  const local = localToolMs(entries, paused);
  return [
    timing.generation_ms ? `model ${formatMs(timing.generation_ms)}` : '',
    local > 0 ? `local ${formatMs(local)}` : '',
    paused > 0 ? `waiting on you ${formatMs(paused)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The running turn's foreground time, waits for the user left out; only these digits re-render each second. */
function LiveClock({ timing }: Readonly<{ timing?: TurnTiming }>) {
  const [now, setNow] = useState(Date.now);
  const ticking = timing?.state === 'working' && !timing.paused_at;
  useEffect(() => {
    if (!ticking) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [ticking]);
  const elapsed = timing ? turnElapsed(timing, now) : null;
  return elapsed ? <span className="font-medium text-ink">{elapsed}</span> : null;
}

/** A working turn's facts, on its status row and then its sign-off: "Working 8m", Copilot Fusion's route, then the tokens and speed so far, which stay live. */
function workingFacts(timing?: TurnTiming, route?: { text: string; hint?: string }): ReactNode[] {
  return [
    <span key="working" className="whitespace-nowrap">
      <span className="font-medium text-ink">Working</span> <LiveClock timing={timing} />
    </span>,
    route ? (
      <span className="whitespace-nowrap" title={route.hint}>
        {route.text}
      </span>
    ) : null,
    timing?.output_tokens ? <TurnTokens timing={timing} /> : null,
  ];
}

/**
 * The sign-off's time: "Took 6s", a button to the turn's waybill once its tokens were counted.
 * When the turn ended and how its time split are its tip; with no recorded duration it says when the turn ended.
 */
function TurnTook({ timing, at, entries }: Readonly<{ timing?: TurnTiming; at?: string; entries: Entry[] }>) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [reader, setReader] = useState<{ open: boolean; phone: boolean } | null>(null);
  const elapsed = completedDuration(timing);
  if (!elapsed && !at) return null;
  const split = elapsed && timing ? timeSplit(timing, entries) : '';
  const title = [at ? `Ended ${dateTime(at)}` : '', elapsed ? split : durationTitle(null)].filter(Boolean).join(' · ');
  const words = elapsed ? (
    <>
      Took <span className="font-medium text-muted">{elapsed}</span>
    </>
  ) : (
    <time dateTime={at}>{clockTime(at!)}</time>
  );
  if (!elapsed || !timing?.output_tokens)
    return (
      <span title={title} className="whitespace-nowrap">
        {words}
      </span>
    );
  return (
    <>
      <Button
        ref={setButton}
        data-turn-waybill=""
        variant="ghost"
        size="xs"
        aria-haspopup="dialog"
        aria-expanded={!!reader?.open}
        aria-label={`Took ${elapsed}. Show this turn's waybill`}
        title={title}
        className={cn(SIGN_BUTTON, 'text-faint aria-expanded:bg-fill-strong aria-expanded:text-ink')}
        onClick={() => setReader({ open: true, phone: window.matchMedia(PHONE).matches })}
      >
        {words}
      </Button>
      {reader && (
        <Suspense fallback={null}>
          <TurnWaybill
            timing={timing}
            anchor={button}
            phone={reader.phone}
            open={reader.open}
            onClose={() => setReader((r) => r && { ...r, open: false })}
            onClosed={() => setReader(null)}
          />
        </Suspense>
      )}
    </>
  );
}

/**
 * A turn's sign-off (DESIGN.md turn sign-off): after the last words of the reply that ends the turn,
 * else on its own line at the turn's foot. Ended: "Took 6s" (`TurnTook`), the failures in `error`,
 * the counts, "1 thought · 2 commands ›", a button that opens the turn's steps under the line
 * (mounted on the first open only), the subagent chip, the outcome chips and, on hover or focus,
 * copy and the turn's menu. Running: "Working 8m" and the tokens so far, live, then the counts and
 * the edits so far, updating in place as items append; never the running step, which the live step
 * at the transcript's foot shows. The counts turn `attention` while a call waits for the user.
 */
const TurnHead = memo(
  function TurnHead({
    id,
    agentId,
    working,
    timing,
    at,
    summary,
    entries,
    ctx,
    subagents = NO_SUBAGENTS,
    calls = subagents.length,
    chip = true,
    replyKey,
    tones = NO_TONES,
    reply,
    end,
    edits,
    gitlab,
  }: Readonly<{
    /** The reply that ends the turn: the sign-off copies it. */ reply?: Item;
    /** The turn's end, once a reply ends it: its outcome and menu. */ end?: ReplyEnd;
    /** The files the turn's edit calls named. */ edits?: TurnChange;
    /** The turn's items that can name GitLab items. */ gitlab?: Item[];
    id: string;
    agentId?: string;
    working: boolean;
    timing?: TurnTiming;
    /** When the turn ended: its recorded end, else its last reply's time. */ at?: string;
    summary: TurnSummary;
    entries: Entry[];
    ctx: RenderContext;
    /** The subagents the reply spawned: a chip beside the counts that opens their list in the strip's sheet. */ subagents?: Subagent[];
    /** The reply's `task` calls, loaded or not. */ calls?: number;
    /** False while the live rows at the foot show the same subagents under their own chip. */ chip?: boolean;
    /** The reply's key (its message's id, "start" before any): the chip opens the sheet's list filtered to it. */ replyKey?: string;
    tones?: ReadonlyMap<string, IdentityTone>;
  }>) {
    // Item IDs are local to their agent; main-turn identities stay unchanged.
    const scope = agentId ? 'agent-turn' : 'turn';
    const scopedId = agentId ? encodeURIComponent(JSON.stringify([agentId, id])) : id;
    const [open, setOpen] = useDisclosure(`${scope}:${scopedId}`);
    const [opened, setOpened] = useState(open);
    const card = useRef<HTMLSpanElement>(null);
    const ledger = useReferenceLedger({
      id: `${scope}-${scopedId}`,
      sessionId: agentId ? undefined : ctx.sessionId,
      reply,
      end: end?.at,
    });
    const outcome = useTurnOutcome({ reply, end, edits, gitlab, replyActions: ctx.replyActions, anchor: card });
    const noRecord = useContext(NoRecordSlotRef);
    const slot = useContext(SignOffSlot);
    const failures = summary.parts.filter((p) => p.tone === 'error');
    // The change chip states the files changed, with their lines: the counts leave them out then, unless nothing else would open the steps.
    const others = summary.parts.filter((p) => p.tone !== 'error' && !(outcome.changed && p.kind === 'changed'));
    const counts = others.length ? others : summary.parts.filter((p) => p.tone !== 'error');
    const text = summary.parts
      .filter((p) => counts.includes(p) || p.tone === 'error')
      .map((p) => p.text)
      .join(' · ');
    const domId = `${scope}-${scopedId}`;
    const timelineId = `${domId}-timeline`;
    const toggle = () => {
      setOpened(true);
      setOpen((o) => !o);
    };
    const headButton = useRef<HTMLButtonElement>(null);
    // The foot of open steps folds them too: the sign-off comes back into view, so a long list
    // never has to be scrolled back up to close, and focus returns to the counts.
    const collapse = () => {
      headButton.current?.scrollIntoView({ block: 'nearest' });
      headButton.current?.focus({ preventScroll: true });
      setOpen(false);
    };
    // A failure says what broke beside its count; the whole line is its tooltip.
    // Only the main agent's turn runs through Fusion.
    const fusionRoute = useFusionRoute();
    const route = agentId ? undefined : fusionRoute;
    const took = !working && !!(completedDuration(timing) || at);
    const facts = [
      ...(working ? workingFacts(timing, route) : [took && <TurnTook timing={timing} at={at} entries={entries} />]),
      ...failures.map((p) => (
        <span className="min-w-0 max-w-full truncate whitespace-nowrap text-error" title={p.reason}>
          {p.reason ? `${p.text}: ${p.reason}` : p.text}
        </span>
      )),
    ].filter(Boolean);
    const line = (
      <span
        ref={card}
        id={domId}
        data-history-anchor={`turn-head-${id}`}
        data-history-items={JSON.stringify(entries.flatMap((entry) => (entry.item ? [entry.item.id] : [])))}
        className={SIGN}
      >
        {dotted(facts)}
        {facts.length > 0 && counts.length + failures.length > 0 && (
          <span aria-hidden="true" className="text-faint">
            ·
          </span>
        )}
        {counts.length + failures.length > 0 && (
          <Button
            ref={headButton}
            data-turn-steps=""
            variant="ghost"
            size="xs"
            aria-expanded={open}
            aria-controls={opened ? timelineId : undefined}
            title={text}
            aria-label={`${[...counts, ...failures].map((p) => p.text).join(', ')}. Show the activity of this turn`}
            className={cn(SIGN_BUTTON, 'text-muted', summary.tone === 'attention' && 'text-attention')}
            onClick={toggle}
          >
            <span className="min-w-0 truncate">
              {counts.map((p, k) => (
                <Fragment key={k}>
                  {k > 0 && (
                    <span aria-hidden="true" className="text-faint">
                      {' '}
                      ·{' '}
                    </span>
                  )}
                  {p.text}
                </Fragment>
              ))}
            </span>
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'size-3 shrink-0 text-faint transition-transform duration-160 ease-app',
                open && 'rotate-z-90',
              )}
            />
          </Button>
        )}
        {ledger.summary && (
          <Button
            data-turn-references=""
            variant="ghost"
            size="xs"
            aria-expanded={ledger.open}
            aria-controls={ledger.opened ? ledger.listId : undefined}
            title={ledger.summary}
            aria-label={`${ledger.summary.replaceAll(' · ', ', ')}. Show the references this reply cites`}
            className={cn(SIGN_BUTTON, 'text-muted')}
            onClick={ledger.toggle}
          >
            <span className="min-w-0 truncate">{ledger.summary}</span>
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'size-3 shrink-0 text-faint transition-transform duration-160 ease-app',
                ledger.open && 'rotate-z-90',
              )}
            />
          </Button>
        )}
        {subagents.length > 0 && chip && (
          <SubagentChip subagents={subagents} calls={calls} tones={tones} reply={replyKey} />
        )}
        {/* What the turn left follows the counts; the reply's "no record" line (Receipts) lands in its slot once the turn ended. */}
        <span data-outcome="" className="contents">
          {outcome.chips}
        </span>
        {!working && <span ref={noRecord} data-no-record="" className="contents" />}
        {outcome.actions && (
          <span className="opacity-0 transition-opacity duration-100 group-hover/turn:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
            {outcome.actions}
          </span>
        )}
      </span>
    );
    return (
      <>
        {slot ? createPortal(line, slot) : <div className="not-first:-mt-2 [[aria-label=Question]+&]:mt-0">{line}</div>}
        {outcome.reader}
        {opened && (
          <Collapse open={open} appear className="-mt-3" inner="pt-3">
            <div aria-hidden="true" className="fade-rule" />
            <DetailVisibility open={open}>
              <Timeline id={timelineId} entries={entries} ctx={ctx} agentId={agentId} />
            </DetailVisibility>
            <Button
              variant="ghost"
              size="xs"
              aria-controls={timelineId}
              className="mb-1.5 ml-1.5 flex w-fit gap-1 font-normal text-muted pointer-coarse:min-h-11 [&_svg]:size-3"
              onClick={collapse}
            >
              <ChevronUp aria-hidden="true" />
              Collapse
            </Button>
          </Collapse>
        )}
        {ledger.list}
      </>
    );
  },
  (a, b) => {
    // Its counts and its steps follow from its entries and these context fields alone; `summary` is rebuilt every render.
    return (
      a.id === b.id &&
      a.agentId === b.agentId &&
      a.working === b.working &&
      a.timing === b.timing &&
      a.at === b.at &&
      sameList(a.subagents ?? NO_SUBAGENTS, b.subagents ?? NO_SUBAGENTS) &&
      a.calls === b.calls &&
      a.chip === b.chip &&
      a.replyKey === b.replyKey &&
      sameTones(a.tones ?? NO_TONES, b.tones ?? NO_TONES, b.subagents ?? NO_SUBAGENTS) &&
      a.ctx.live === b.ctx.live &&
      a.ctx.sessionId === b.ctx.sessionId &&
      a.ctx.replyActions === b.ctx.replyActions &&
      a.ctx.approvals === b.ctx.approvals &&
      streamingIn(a.entries, a.ctx.streamingId) === streamingIn(b.entries, b.ctx.streamingId) &&
      sameEntries(a.entries, b.entries) &&
      a.entries.every((e) => !e.item || a.ctx.subagentOf?.(e.item) === b.ctx.subagentOf?.(e.item)) &&
      a.reply === b.reply &&
      a.end === b.end &&
      a.edits === b.edits &&
      a.gitlab === b.gitlab
    );
  },
);

/** Each step kind's glyph (Lucide, the app's 1.5 stroke). */
const STEP_ICONS: Record<StepIcon, LucideIcon> = {
  thought: Brain,
  skill: BookOpen,
  read: FileText,
  image: ImageIcon,
  search: Search,
  find: FolderSearch,
  fetch: Globe,
  tool: Plug,
  edit: FilePen,
  create: FilePlus,
  files: Files,
  intent: Signpost,
  command: Terminal,
  question: MessageCircleQuestion,
  subagent: Workflow,
};
const FOLD_ICONS: Record<NonNullable<StepWords['fold']>, LucideIcon> = {
  read: Files,
  search: Search,
  edit: FilePen,
  command: Terminal,
};
const WORD_TONE: Record<WordTone, string> = { muted: 'text-muted', error: 'text-error', attention: 'text-attention' };
const ICON_TONE: Record<WordTone, string> = { muted: 'text-muted', error: 'text-error', attention: 'text-attention' };

/** A step's grid (DESIGN.md steps): its clock, the rail's icon column, the step, its duration; what it opens spans the last two. A phone's clock drops the seconds. */
const STEP_GRID =
  'grid grid-cols-[76px_14px_minmax(0,1fr)_auto] gap-x-2 max-sm:grid-cols-[56px_14px_minmax(0,1fr)_auto]';
/** One 24px line of a step (44px under a coarse pointer). */
const STEP_LINE = 'flex min-h-6 items-center pointer-coarse:min-h-11';

interface Edge {
  first: boolean;
  last: boolean;
}
/** The four edges as constants: a new object per row would defeat the steps' memo. */
const EDGES: Edge[] = [
  { first: false, last: false },
  { first: true, last: false },
  { first: false, last: true },
  { first: true, last: true },
];
const edgeOf = (first: boolean, last: boolean) => EDGES[Number(first) + 2 * Number(last)];

/** The rail down the icon column: a 1px hairline from the first step's glyph to the last one's, dashed across a gap; the glyph sits on it. */
function Rail({
  icon,
  edge,
  dashed = false,
  className,
}: Readonly<{ icon?: ReactNode; edge: Edge; dashed?: boolean; className?: string }>) {
  const line = dashed ? 'w-0 border-l border-dashed border-hairline-strong' : 'w-px bg-hairline-strong';
  return (
    <span aria-hidden="true" className="row-span-2 flex flex-col items-center">
      {icon ? (
        <>
          <span className={cn('mb-0.5 h-[3px] shrink-0 pointer-coarse:h-[13px]', !edge.first && line)} />
          <span className={cn('flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5', className)}>
            {icon}
          </span>
          <span className={cn('mt-0.5 flex-1', !edge.last && line)} />
        </>
      ) : (
        <span className={cn('flex-1', line)} />
      )}
    </span>
  );
}

/** One step on the rail: its clock (blank for an intent), glyph, label slot and duration, and under them what it opens. */
function StepFrame({
  at,
  icon,
  iconClass,
  edge,
  dur,
  under,
  children,
  ref,
  ...rest
}: Readonly<
  {
    at?: string;
    icon: ReactNode;
    iconClass?: string;
    edge: Edge;
    dur?: string | null;
    under?: ReactNode;
    children: ReactNode;
    ref?: Ref<HTMLDivElement>;
  } & Omit<HTMLAttributes<HTMLDivElement>, 'children'>
>) {
  return (
    <div ref={ref} role="listitem" className={STEP_GRID} {...rest}>
      <span
        className={cn(STEP_LINE, 'text-caption whitespace-nowrap tabular-nums text-muted')}
        title={at ? dateTime(at) : undefined}
      >
        {at && (
          <>
            <span className="max-sm:hidden">{clockTime(at, true)}</span>
            <span className="sm:hidden">{clockTime(at)}</span>
          </>
        )}
      </span>
      <Rail icon={icon} edge={edge} className={iconClass} />
      <div className="min-w-0">{children}</div>
      <span className={cn(STEP_LINE, 'justify-end text-caption whitespace-nowrap tabular-nums text-muted')}>{dur}</span>
      {under && <div className="col-span-2 col-start-3 min-w-0">{under}</div>}
    </div>
  );
}

/** A step's words as its button: the step, then its result words (`muted`, failures `error`, a person's decision `attention`); a phone puts the result under the step. */
function StepButton({
  label,
  result,
  open,
  onClick,
  fold = false,
  intent = false,
  ink = false,
  lead,
  title,
  buttonRef,
  className,
}: Readonly<{
  label: ReactNode;
  result: StepWords['result'];
  open: boolean;
  onClick: () => void;
  fold?: boolean;
  intent?: boolean;
  ink?: boolean;
  lead?: ReactNode;
  title?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  className?: string;
}>) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-expanded={open}
      title={title}
      onClick={onClick}
      className={cn(
        rowClass,
        '-mx-1.5 min-h-6 w-[calc(100%+0.75rem)] gap-0 gap-x-1 px-1.5 py-0 text-caption max-sm:flex-col max-sm:items-start max-sm:justify-center max-sm:py-0.5 pointer-coarse:min-h-11',
        className,
      )}
    >
      <span className="flex max-w-full min-w-0 shrink-0 items-center gap-1.5">
        {lead}
        <span className={cn('min-w-0 truncate', intent && 'text-muted italic', ink && 'text-ink')}>{label}</span>
        {fold && (
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0 text-faint transition-transform duration-160 ease-app',
              open && 'rotate-z-90',
            )}
          />
        )}
      </span>
      {result.length > 0 && (
        <span className="max-w-full min-w-0 truncate max-sm:text-meta">
          {result.map((r, i) => (
            <span key={i} className={WORD_TONE[r.tone]}>
              <span aria-hidden="true" className={cn('text-faint', i === 0 && 'max-sm:hidden')}>
                {i ? ' · ' : '· '}
              </span>
              <span className="sr-only">, </span>
              {r.text}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

/** Text that holds a git diff (a `diff --git` header and a hunk), highlighted as one. */
const isDiff = (text: string) => /^diff --git /m.test(text) && /^@@ /m.test(text);

/** A long text in a call's raw view: three lines, then "Show all N lines". */
function RawLines({ text: raw, className }: Readonly<{ text: string; className?: string }>) {
  const [all, setAll] = useState(false);
  const text = raw.replace(/^\n+|\s+$/g, '');
  const lines = text.split('\n').length;
  return (
    <>
      <pre
        translate="no"
        className={cn(
          'm-0 font-mono text-code-sm whitespace-pre-wrap text-body [overflow-wrap:anywhere]',
          !all && 'max-h-[3lh] overflow-hidden',
          className,
        )}
      >
        {isDiff(text) ? <Highlighted language="diff" code={text} /> : text}
      </pre>
      {lines > 3 && (
        <Button variant="link" aria-expanded={all} className="w-fit" onClick={() => setAll((a) => !a)}>
          <ChevronDown aria-hidden="true" className={cn('size-3', all && 'rotate-180')} />
          {all ? 'Show less' : `Show all ${lines} lines`}
        </Button>
      )}
    </>
  );
}

/** A call's raw view: its command (or its input) and its output, each three lines until asked, with its exit code and Copy. */
function StepRaw({ item, onCopy }: Readonly<{ item: Item; onCopy?: () => void }>) {
  const t = item.tool;
  const input = t?.input ? readableInput(t.name, t.input) : null;
  const command = input?.kind === 'command';
  return (
    <div className="mt-0.5 mb-1.5 flex flex-col gap-0.5 rounded-md bg-sunken px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-2 text-meta text-muted">
        <span className="min-w-0 flex-1 truncate font-mono" title={command ? input.text : undefined}>
          {command ? `$ ${input.text}` : t?.name}
        </span>
        {t?.exit_code !== undefined && (
          <span className={cn(t.exit_code !== 0 && 'text-error')}>exit {t.exit_code}</span>
        )}
        {onCopy && (t?.output || t?.input) && (
          <button type="button" className="flex items-center gap-1 rounded-xs hover:text-body" onClick={onCopy}>
            <Copy aria-hidden="true" className="size-3" />
            Copy
          </button>
        )}
      </div>
      {item.text && <Markdown text={item.text} className="text-caption" />}
      {input && !command && <RawLines text={input.text} className="text-muted" />}
      {t?.output && <RawLines text={t.output} />}
      {!item.text && !t?.input && !t?.output && <p className="text-caption text-muted">No details yet.</p>}
    </div>
  );
}

/** A call's row menu (right-click): expand, open its files in the preview, copy its command or input and its output. */
function useToolActions(item: Item, open: boolean, toggle: () => void, sessionId?: string) {
  const [, copy] = useCopied();
  const api = useApi();
  const preview = usePreview();
  const workdir = useContext(WorkdirContext);
  const anchor = useRef<HTMLButtonElement>(null);
  const t = item.tool;
  // The input copies as its details read it: the command, or the input decoded.
  const inputCopy = useBodyCopy(item, (input) => copy(readableInput(t?.name ?? '', input).text));
  const outputCopy = useBodyCopy(item, copy);
  const { name, arg } = toolLabel(t);
  // The files a local file tool read or wrote open in the preview, as their links in a reply do.
  const files = sessionId && preview ? localHints(item, workdir ?? '').slice(0, 5) : [];
  const items: ActionItem[] = [
    { key: 'toggle', label: open ? 'Collapse' : 'Expand', icon: <ChevronRight />, onSelect: toggle },
    ...files.map((path, i): ActionItem => ({
      key: `file:${path}`,
      label: `Open ${path.split('/').pop() || path}`,
      icon: <FileText />,
      separator: i === 0,
      onSelect: () => {
        const url = api.viewFileUrl(sessionId!, path);
        if (anchor.current)
          preview!(
            { url, name: path.split('/').pop() || path, description: path, path, frameable: true },
            anchor.current,
          );
      },
    })),
    {
      key: 'cmd',
      label: toolKind(name) === 'command' ? 'Copy command' : 'Copy input',
      icon: <Copy />,
      disabled: !t?.input && !t?.has_input,
      onSelect: () => inputCopy.copyBody('input'),
      separator: true,
    },
    {
      key: 'out',
      label: 'Copy output',
      icon: <Copy />,
      disabled: !t?.output && !t?.has_output,
      onSelect: () => outputCopy.copyBody('output'),
    },
  ];
  const copyRaw = () => (t?.output || t?.has_output ? outputCopy.copyBody('output') : inputCopy.copyBody('input'));
  return {
    items,
    anchor,
    label: arg ? `${name} ${arg}` : name,
    copyError: inputCopy.copyError || outputCopy.copyError,
    copyRaw,
  };
}

/**
 * One call as a step (DESIGN.md steps): its glyph on the rail, "Ran go test ./..." and its result
 * words, its duration; while it runs the spinner and its newest output line. It opens onto its
 * raw command or input and output, its per-file edits and its images. `nested`: a call inside an
 * unfolded run, indented under the run's label, without a clock.
 */
const StepCall = memo(function StepCall({
  item,
  live,
  sessionId,
  approvals,
  edge,
  nested = false,
}: {
  item: Item;
  live: boolean;
  sessionId?: string;
  approvals?: Interaction[];
  edge: Edge;
  nested?: boolean;
}) {
  const [open, setOpen] = useDisclosure(`tool:${item.agent_id ?? ''}:${item.id}`);
  // What it opens is mounted on the first open only.
  const [opened, setOpened] = useState(open);
  const toggle = () => {
    setOpened(true);
    setOpen((o) => !o);
  };
  const { item: full, body, attach, retry } = useItemBody(item, open);
  const actions = useToolActions(item, open, toggle, sessionId);
  const context = useLazyContextMenu();
  const t = item.tool;
  const running = live && openCall(t?.status);
  const agentId = agentIdOf(t);
  const agent = useScope((d) => (agentId ? d.subagents.find((s) => s.id === agentId) : undefined));
  const words = callWords(full ?? item, live, approvals, agent);
  const Icon = STEP_ICONS[words.icon];
  const glyph = running ? <ToolMark tone="running" /> : <Icon aria-hidden="true" />;
  const took = running ? null : itemTook(item);
  const ended = !live && openCall(t?.status);
  const title = ended ? 'The turn ended before this tool reported a result' : undefined;
  const under = (
    <>
      {running && <LiveOutput lines={t?.tail?.slice(-1)} className="mb-1" />}
      {live && toolProgress(t)}
      {actions.copyError && (
        <p role="alert" className="text-caption text-error">
          {actions.copyError}
        </p>
      )}
      {opened && (
        <Collapse open={open} appear>
          <BodyNotice body={body} retry={retry} />
          {t?.edit_event_id && <NativeEdits item={item} />}
          {(item.images?.length || item.images_note) && (
            <ToolImages item={item} sessionId={sessionId} className="mb-1.5" />
          )}
          {full && <StepRaw item={full} onCopy={actions.copyRaw} />}
        </Collapse>
      )}
    </>
  );
  const button = (
    <StepButton
      buttonRef={actions.anchor}
      className="pr-7 pointer-coarse:pr-11"
      label={
        words.agent ? (
          <>
            {words.label} · <SubagentTag id={words.agent.id} name={words.agent.name} still />
          </>
        ) : (
          words.label
        )
      }
      result={words.result}
      open={open}
      onClick={toggle}
      intent={words.intent}
      ink={running}
      title={title}
      lead={
        nested ? (
          <Icon
            aria-hidden="true"
            className={cn('size-3 shrink-0', words.tone === 'error' ? 'text-error' : 'text-faint')}
          />
        ) : undefined
      }
    />
  );
  const menu = (
    <>
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <Button
              size="icon-sm"
              className="absolute top-0 right-0 text-muted opacity-0 transition-opacity group-hover/tool:opacity-100 focus-visible:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Actions for ${actions.label}`}
            />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Content align="end" side="bottom">
          <Menu.Actions items={actions.items} />
        </Menu.Content>
      </Menu.Root>
      {context.menu(<ContextMenu.Actions items={actions.items} />)}
    </>
  );
  if (nested) {
    return (
      <div ref={attach} id={`item-${item.id}`} className="flex flex-col pl-3" {...context.shell}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
          <div className="group/tool relative min-w-0">
            {button}
            {menu}
          </div>
          <span className={cn(STEP_LINE, 'justify-end text-caption whitespace-nowrap tabular-nums text-muted')}>
            {took}
          </span>
        </div>
        {under}
      </div>
    );
  }
  return (
    <StepFrame
      ref={attach}
      id={`item-${item.id}`}
      at={words.intent ? undefined : item.time}
      icon={glyph}
      iconClass={words.intent ? 'text-faint' : ICON_TONE[words.tone]}
      edge={edge}
      dur={took}
      under={under}
      {...context.shell}
    >
      <div className="group/tool relative">
        {button}
        {menu}
      </div>
    </StepFrame>
  );
});

/** A run of same-kind calls as one step, "Read 3 files ›", from its first call's start to its last one's end; it unfolds to the calls, indented, without a clock. */
function StepFold({
  row,
  live,
  sessionId,
  approvals,
  edge,
  agentId,
}: Readonly<{
  row: Extract<TimelineRow, { type: 'fold' }>;
  live: boolean;
  sessionId?: string;
  approvals: Map<string, Interaction[]>;
  edge: Edge;
  agentId?: string;
}>) {
  const [open, setOpen] = useDisclosure(`fold:${agentId ?? ''}:${row.key}`);
  const [opened, setOpened] = useState(open);
  const Icon = FOLD_ICONS[row.fold];
  const under = opened && (
    <Collapse open={open} appear>
      <div role="list" className="flex flex-col pb-0.5">
        {row.items.map((item) => (
          <div key={item.id} role="listitem">
            <StepCall
              item={item}
              live={live}
              sessionId={sessionId}
              approvals={approvals.get(item.id)}
              edge={edge}
              nested
            />
          </div>
        ))}
      </div>
    </Collapse>
  );
  return (
    <StepFrame
      at={row.items[0].time}
      icon={<Icon aria-hidden="true" />}
      iconClass="text-muted"
      edge={edge}
      dur={formatMs(row.end - row.start)}
      under={under}
    >
      <StepButton
        label={foldLabel(row.fold, row.items.length)}
        result={[]}
        open={open}
        fold
        onClick={() => {
          setOpened(true);
          setOpen((o) => !o);
        }}
      />
    </StepFrame>
  );
}

/** A thought as a step, "Thought · its first line", its duration; it opens onto its text (`muted`, behind a fading rule) with Copy thinking. */
function StepThought({ item, streaming, edge }: Readonly<{ item: Item; streaming: boolean; edge: Edge }>) {
  const [open, setOpen] = useDisclosure(`thought:${item.agent_id ?? ''}:${item.id}`);
  const [opened, setOpened] = useState(open);
  const { item: full, body, attach, retry } = useItemBody(item, open);
  const text = full?.text ?? '';
  const first = firstLine(item.text);
  const under = opened && (
    <Collapse open={open} appear>
      <BodyNotice body={body} retry={retry} />
      {full && (
        <Copyable
          text={text}
          label="Copy thinking"
          className="mt-0.5 mb-1.5 pr-6 pl-3 text-caption text-muted before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-hairline-strong before:content-['']"
        >
          <Markdown text={text} className="md-quiet" streaming={streaming} />
        </Copyable>
      )}
    </Collapse>
  );
  return (
    <StepFrame
      ref={attach}
      at={item.time}
      icon={<Brain aria-hidden="true" />}
      iconClass="text-muted"
      edge={edge}
      dur={streaming ? null : itemTook(item)}
      under={under}
    >
      <StepButton
        label={streaming ? 'Thinking…' : 'Thought'}
        result={first ? [{ text: first, tone: 'muted' }] : []}
        open={open}
        ink={streaming}
        onClick={() => {
          setOpened(true);
          setOpen((o) => !o);
        }}
      />
    </StepFrame>
  );
}

/** A decided request or settled question as a step: its title, its first line and the outcome word in `attention`, the full resolution in its tooltip. */
function StepDecided({
  interaction,
  at = interaction.time,
  dur,
  edge,
}: Readonly<{ interaction: Interaction; at?: string; dur?: string | null; edge: Edge }>) {
  const { word, full, tone } = approvalMark(interaction);
  const Icon =
    interaction.kind === 'question' ? MessageCircleQuestion : tone === 'ok' ? ShieldQuestionMark : APPROVAL_ICONS[tone];
  const detail = interaction.detail
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (
    <StepFrame at={at} icon={<Icon aria-hidden="true" />} iconClass="text-attention" edge={edge} dur={dur} title={full}>
      <div className="flex min-h-6 min-w-0 items-center text-caption max-sm:flex-col max-sm:items-start pointer-coarse:min-h-11">
        <span className="min-w-0 truncate text-body">{interaction.title}</span>
        <span className="min-w-0 truncate pl-[0.3em] max-sm:pl-0">
          {detail && (
            <span className="font-mono text-code-sm text-muted">
              <span className="text-faint">· </span>
              {detail}{' '}
            </span>
          )}
          <span className="text-attention">
            <span className="text-faint">· </span>
            {word}
          </span>
        </span>
        <span className="sr-only">: {full}</span>
      </div>
    </StepFrame>
  );
}

/** The time between two steps on the rail, dashed: "· 41s model", or "· 1m 12s waiting on you" in `attention`; the cap's "N earlier steps · Show all N calls" in the same place. */
function StepGap({ children, you = false }: Readonly<{ children: ReactNode; you?: boolean }>) {
  return (
    <div role="listitem" className={STEP_GRID}>
      <span />
      <Rail edge={EDGES[0]} dashed />
      <span
        className={cn(
          'col-span-2 flex min-h-[22px] items-center text-meta tabular-nums',
          you ? 'text-attention' : 'text-muted',
        )}
      >
        {children}
      </span>
    </div>
  );
}

/**
 * A turn's steps, in order, in its card under the head (DESIGN.md steps): one clock-stamped
 * timeline, the same in the main thread and in a subagent's work. Each thought, call and
 * decided request is a row on the rail ([clock] [glyph] [step · result] [duration]); runs of one
 * kind fold; the time between steps over 30s shows on the rail; over 20 steps the first, "N earlier
 * steps · Show all N calls" and the last 12, every step one press away.
 */
function Timeline({
  id,
  entries,
  ctx,
  agentId,
}: Readonly<{ id: string; entries: Entry[]; ctx: RenderContext; agentId?: string }>) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const reveal = useRef(-1);
  useEffect(() => {
    if (!all || reveal.current < 0) return;
    list.current?.children[reveal.current]?.querySelector<HTMLElement>('button')?.focus();
    reveal.current = -1;
  }, [all]);
  const showAll = () => {
    // The first step the cap hid: the row after the first step and any gap after it.
    reveal.current = timelineRows(entries, {
      live: ctx.live,
      approvals: ctx.approvals,
      skip: (item) => !!ctx.subagentOf?.(item),
      all: true,
    }).findIndex((r, i) => i > 0 && r.type !== 'gap');
    setAll(true);
  };
  const rows = timelineRows(entries, {
    live: ctx.live,
    approvals: ctx.approvals,
    skip: (item) => !!ctx.subagentOf?.(item),
    all,
  });
  const out = rows.map((row, i) => {
    const edge = edgeOf(i === 0, i === rows.length - 1);
    switch (row.type) {
      case 'gap':
        return (
          <StepGap key={row.key} you={row.you}>
            · {formatMs(row.ms)} {row.you ? 'waiting on you' : 'model'}
          </StepGap>
        );
      case 'more':
        return (
          <StepGap key={row.key}>
            <button
              type="button"
              className={cn(
                rowClass,
                '-mx-1.5 inline-block w-auto px-1.5 py-0 text-meta text-muted pointer-coarse:min-h-11',
              )}
              onClick={showAll}
            >
              {row.hidden} earlier steps · <span className="text-ink">Show all {row.calls} calls</span>
            </button>
          </StepGap>
        );
      case 'fold':
        return (
          <StepFold
            key={row.key}
            row={row}
            live={ctx.live}
            sessionId={ctx.sessionId}
            approvals={ctx.approvals}
            edge={edge}
            agentId={agentId}
          />
        );
    }
    const { entry } = row;
    if (entry.interaction) return <StepDecided key={row.key} interaction={entry.interaction} edge={edge} />;
    const item = entry.item;
    if (item.kind === 'reasoning')
      return <StepThought key={row.key} item={item} streaming={item.id === ctx.streamingId} edge={edge} />;
    // A settled question stands in the answer as its card; the step marks its place.
    const asked = askedOn(item, ctx.approvals, ctx.live);
    const question =
      asked && asked.outcome !== 'pending'
        ? ctx.approvals.get(item.id)?.find((ix) => ix.kind === 'question')
        : undefined;
    if (question)
      return <StepDecided key={row.key} interaction={question} at={item.time} dur={itemTook(item)} edge={edge} />;
    return (
      <StepCall
        key={row.key}
        item={item}
        live={ctx.live}
        sessionId={ctx.sessionId}
        approvals={ctx.approvals.get(item.id)}
        edge={edge}
      />
    );
  });
  return (
    <div ref={list} id={id} role="list" aria-label="Steps" className="flex max-w-[720px] flex-col pt-2 pb-1">
      {out}
    </div>
  );
}

/** A turn's edits for its Changed chip: the files its edit calls named, their line counts when every call recorded them, whether it is the Thread's latest turn, and the way to the Changes sheet. */
interface TurnChange {
  files: string[];
  counts: { additions: number; deletions: number } | null;
  latest: boolean;
  onOpen?: (turn: { files: string[]; latest: boolean }) => void;
}

/** An unchanged turn's edits keep their identity, so its memoised reply holds while other rows stream. */
const turnChangeOf = new WeakMap<Item, TurnChange>();
function turnChangeFor(
  owner: Item | undefined,
  files: string[],
  latest: boolean,
  onOpen: TurnChange['onOpen'],
  counts: TurnChange['counts'],
): TurnChange {
  const held = owner && turnChangeOf.get(owner);
  if (
    held &&
    held.latest === latest &&
    held.onOpen === onOpen &&
    held.files.join('\n') === files.join('\n') &&
    held.counts?.additions === counts?.additions &&
    held.counts?.deletions === counts?.deletions
  )
    return held;
  const change = { files, counts, latest, onOpen };
  if (owner) turnChangeOf.set(owner, change);
  return change;
}

/** A turn's todo counts as the strip's blocks; once the turn ended nothing works on the list, so in progress keeps its glyph without the accent. */
function turnTodoBlocks(counts: TodoCounts, stopped: boolean): Block[] {
  return todoBlocks(todoTally(counts)).map((block) =>
    stopped && block.key === 'in_progress' ? { ...block, tone: 'none' } : block,
  );
}

/** The turn's one total change chip: "2 files" (with "+52 −3" when the counts are known), never a file's name. */
function ChangedChip({
  files,
  additions,
  deletions,
  expanded,
  onClick,
}: Readonly<{
  files: number;
  additions?: number;
  deletions?: number;
  expanded?: boolean;
  onClick?: (button: HTMLButtonElement) => void;
}>) {
  const label = `Changed ${files} ${files === 1 ? 'file' : 'files'}${additions !== undefined ? ` ${lineCountsText(additions, deletions ?? 0)}` : ''}`;
  const body = (
    <>
      <FileDiff aria-hidden="true" className="size-3 shrink-0 text-muted" />
      {files} {files === 1 ? 'file' : 'files'}
      {additions !== undefined && (
        <>
          {' '}
          <LineCounts additions={additions} deletions={deletions ?? 0} />
        </>
      )}
    </>
  );
  const chip =
    'relative inline-flex h-6 items-center gap-1.5 rounded-sm bg-fill px-2 text-caption whitespace-nowrap tabular-nums text-ink';
  // Focused first (Safari does not focus a clicked button), so closing what it opens brings focus back here.
  return onClick ? (
    <Button
      variant="secondary"
      size="xs"
      data-turn-changes=""
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      className="gap-1.5 px-2 font-normal tabular-nums aria-expanded:bg-fill-strong [&_svg]:size-3"
      onClick={(e) => {
        e.currentTarget.focus();
        onClick(e.currentTarget);
      }}
    >
      {body}
    </Button>
  ) : (
    <span className={chip} title={label}>
      <span className="sr-only">Changed </span>
      {body}
    </span>
  );
}

/** Copies a turn's reply from its card's head; a clipped reply is read whole first. */
function ReplyCopy({ reply }: Readonly<{ reply: Item }>) {
  const [copied, copy] = useCopied();
  const whole = useWholeText(reply);
  const run = () => {
    if (reply.clipped) void whole.read().then(copy, () => {});
    else copy(reply.text ?? '');
  };
  return (
    <Tip label={copied ? 'Copied' : 'Copy message'}>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={copied ? 'Copied' : 'Copy message'}
        className={cn(
          'text-faint transition-colors duration-100 hover:text-ink focus-visible:text-ink',
          copied && 'text-success',
        )}
        onClick={run}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </Tip>
  );
}

/**
 * What an ended turn left, in its card's head (DESIGN.md turn card): `actions` (copy the reply, the
 * turn's menu) at the head row's end, `chips` (the turn's total change, its todo list, the GitLab
 * items it touched, its asides) in a row under it. Nothing the turn did not produce shows: no
 * change, no chip. A turn still running or without a reply has only its change chip.
 */
function useTurnOutcome({
  reply,
  end,
  edits,
  gitlab,
  replyActions,
  anchor,
}: Readonly<{
  reply?: Item;
  end?: ReplyEnd;
  edits?: TurnChange;
  gitlab?: Item[];
  replyActions?: ReplyActions;
  anchor: RefObject<HTMLElement | null>;
}>) {
  const task = useContext(SessionContext) ?? '';
  const asides = useTurnHasAsides(task, end?.turn);
  const visible = useDetailVisibility();
  const [changesReader, setChangesReader] = useState<{
    generation: string;
    phone: boolean;
    open: boolean;
    anchor: HTMLElement | null;
  } | null>(null);
  if (
    changesReader &&
    (!visible || replyActions?.active === false || changesReader.generation !== (replyActions?.generation ?? ''))
  )
    setChangesReader(null);
  const timing = end?.timing;
  // Only captured changes with something in them make a chip; "unavailable" or none says nothing.
  const changes =
    timing?.changes && !(timing.changes.status === 'available' && !timing.changes.files && !timing.changes.omitted)
      ? timing.changes
      : undefined;
  const showChanges = () =>
    setChangesReader({
      generation: replyActions?.generation ?? '',
      phone: window.matchMedia(PHONE).matches,
      open: true,
      anchor: anchor.current?.querySelector<HTMLButtonElement>('[data-turn-changes]') ?? anchor.current,
    });
  const openEdits = edits?.onOpen && (() => edits.onOpen!({ files: edits.files, latest: edits.latest }));
  const at = (pick?: (userItemId: string, anchor: HTMLElement | null) => void) =>
    end?.userItemId && pick
      ? () => pick(end.userItemId, anchor.current?.querySelector<HTMLElement>('[data-fork-anchor]') ?? anchor.current)
      : undefined;
  const branch = at(replyActions?.branch);
  const rewind = at(replyActions?.rewind);
  const menu: ActionItem[] = end
    ? [
        ...(changes
          ? [
              {
                key: 'turn-changes',
                label: "This turn's changes",
                icon: <FileDiff />,
                onSelect: showChanges,
                takesFocus: true,
              },
            ]
          : []),
        // The chip opens the captured changes; the files the turn's calls named stay one step away in Changes.
        ...(changes && openEdits
          ? [{ key: 'turn-files', label: "This turn's files in Changes", icon: <FileDiff />, onSelect: openEdits }]
          : []),
        ...(branch
          ? [{ key: 'branch', label: 'Branch from here', icon: <GitBranch />, takesFocus: true, onSelect: branch }]
          : []),
        ...(rewind
          ? [
              {
                key: 'rewind',
                label: 'Rewind to before this prompt…',
                icon: <RotateCcw />,
                takesFocus: true,
                onSelect: rewind,
              },
            ]
          : []),
      ]
    : [];
  // The captured counts open the turn's changes; without them, the files its calls named (with their calls' own line counts when all recorded them) open Changes.
  const changeChip =
    changes?.status === 'available' ? (
      <ChangedChip
        files={changes.files ?? 0}
        additions={changes.additions ?? 0}
        deletions={changes.deletions ?? 0}
        expanded={!!changesReader?.open}
        onClick={showChanges}
      />
    ) : edits ? (
      <ChangedChip
        files={edits.files.length}
        additions={edits.counts?.additions}
        deletions={edits.counts?.deletions}
        onClick={openEdits}
      />
    ) : null;
  // Its row shows only when something is in it; the GitLab chips may still be loading, so an empty row hides itself.
  const actions = end && (
    <span className="-mr-1.5 flex shrink-0 items-center gap-0.5">
      {reply?.text && <ReplyCopy reply={reply} />}
      {menu.length > 0 && (
        <Menu.Root>
          <Menu.Trigger
            render={
              <Button
                data-fork-anchor=""
                variant="ghost"
                size="icon-sm"
                aria-label="Turn actions"
                className="text-faint hover:text-ink"
              />
            }
          >
            <Ellipsis />
          </Menu.Trigger>
          <Menu.Content>
            <Menu.Actions items={menu} />
          </Menu.Content>
        </Menu.Root>
      )}
    </span>
  );
  const chips = (
    <>
      {changeChip}
      {timing?.todo?.total ? (
        <TurnTodo timing={timing} blocks={turnTodoBlocks(timing.todo, timing.state !== 'working')} />
      ) : null}
      {end && gitlab && <TurnStrip items={gitlab} />}
      {asides && <AsideChip task={task} turn={end!.turn} sep={false} />}
    </>
  );
  const reader = changesReader && timing && (
    <Suspense fallback={null}>
      <TurnChangesReader
        timing={timing}
        anchor={changesReader.anchor}
        phone={changesReader.phone}
        open={changesReader.open}
        onClose={() => setChangesReader((r) => r && { ...r, open: false })}
        onClosed={() => setChangesReader(null)}
        onThreadChanges={replyActions?.threadChanges}
      />
    </Suspense>
  );
  return { actions, chips, reader, changed: !!changeChip };
}

/**
 * The foot of a running turn, where new output lands: the step in progress unfolded (`LiveStep`), and nothing else.
 * What happens now is said once, by the strip's live line above the composer (StatusLine), never here: no label,
 * no verb, no mark. It grows in when the turn starts and folds away when it ends.
 */
function WorkingTail({
  working,
  turnId,
  current,
}: Readonly<{
  working: boolean;
  turnId: string;
  /** Compact: the step in progress, unfolded (`LiveStep`). */ current?: ReactNode;
}>) {
  const { mounted, onClosed } = usePresence(working);
  // Once a turn showed a step unfolded, the foot keeps that room (a step row's height) until the turn ends:
  // a step folding into the turn line never pulls the transcript up, and the next one lands in the same room.
  const [roomFor, setRoomFor] = useState<string | null>(null);
  if (current && roomFor !== turnId) setRoomFor(turnId);
  if (!mounted) return null;
  return (
    <Collapse open={working} appear onClosed={onClosed} className="-mt-4" inner="pt-3">
      <div className={cn(roomFor === turnId && 'min-h-6 pointer-coarse:min-h-11')}>{current}</div>
    </Collapse>
  );
}

/**
 * Compact (DESIGN.md live step): the call in progress at the turn's foot, its tool row (name,
 * argument) alone; its output, and a streaming thought's text, are the strip's peek. Its mark is the
 * step dots (`StepDots`), not the ring, which only the strip's live line turns. It rises in; once the step ends it is gone from here and counted on the turn line.
 */
function LiveStep({
  item,
  live,
  sessionId,
  approvals,
}: Readonly<{ item: Item; live: boolean; sessionId: string; approvals?: Interaction[] }>) {
  return (
    <div className="flex animate-rise flex-col gap-1">
      <ToolRow item={item} live={live} sessionId={sessionId} approvals={approvals} tail={false} step />
    </div>
  );
}

interface RenderContext {
  peers?: ReadonlyMap<string, TurnPeer>;
  planVersion?: number;
  planAvailable?: boolean;
  sessionId?: string;
  replyActions?: ReplyActions;
  live: boolean;
  /** The item still receiving deltas, if any. */
  streamingId: string | undefined;
  /** For each reasoning item with a recorded end: when it ended. */
  thoughtEnd: Map<string, string>;
  /** For the last reply of each ended turn: its claims stamped against the turn's record (lib/receipts). */
  receipts?: ReadonlyMap<string, Stamp[]>;
  arrival: (id: string) => string;
  /** Requests by the tool item they sit on, oldest first. */
  approvals: Map<string, Interaction[]>;
  /** The subagent a `task` call spawned, shown in the reply's list instead of its timeline. */
  subagentOf?: (item: Item) => Subagent | undefined;
}

/** Each reasoning item's recorded end. */
export function thoughtEnds(items: Item[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const item of items) if (item.kind === 'reasoning' && item.ended_at) m.set(item.id, item.ended_at);
  return m;
}

/** The streaming item's id when it is in `entries`; the row only cares about its own. */
const streamingIn = (entries: Entry[], id: string | undefined) =>
  id && entries.some((e) => e.item?.id === id) ? id : undefined;

/**
 * The status row of a turn with nothing in it yet (DESIGN.md turn status), gone once its first
 * entry lands: "Working 3s" and its tokens while it starts, "Took 12s" once it
 * ended, "Took 3s · No reply" when it ended with no reply, thought or call. Without a recorded
 * duration an ended turn keeps its slot, blank, with no card.
 */
function TurnStatus({
  working = false,
  timing,
  empty = false,
}: Readonly<{
  working?: boolean;
  timing?: TurnTiming;
  /** The turn ended without a reply, a thought or a call: say so after its duration. */ empty?: boolean;
}>) {
  const route = useFusionRoute();
  const elapsed = working ? null : completedDuration(timing);
  if (!working && !elapsed) return <div className="min-h-7" title={durationTitle(null)} />;
  return (
    <div className="flex flex-col">
      <div className={HEAD} title={working ? undefined : durationTitle(elapsed)}>
        {working ? (
          dotted(workingFacts(timing, route))
        ) : (
          <span className="animate-fade-in">
            Took {elapsed}
            {empty && ' · No reply'}
          </span>
        )}
      </div>
    </div>
  );
}

interface ReplyActions {
  threadChanges?: () => void;
  branch?: BranchReply;
  rewind?: BranchReply;
  active: boolean;
  generation: string;
}

/** A hover copy button plus a right-click menu around any block of provider or user text; a reply that ends its turn has its copy in the turn card's head (DESIGN.md turn card). */
function Copyable({
  text,
  read,
  label,
  className,
  side = 'right',
  at,
  foot = true,
  children,
  extra = [],
  asideTurn,
  action,
}: Readonly<{
  /** A second control in the foot, beside copy (the owner's Edit). */ action?: ReactNode;
  /** The turn whose asides chip this foot carries (AskAside). */ asideTurn?: string;
  text: string;
  /** Reads the text to copy when `text` is only part of it. */ read?: () => Promise<string>;
  label: string;
  className?: string;
  /** Where the button sits: over the block's top-right corner, or outside it to the left (the user bubble, so it never covers the text). */ side?:
    | 'right'
    | 'left';
  /** When the message began: the user's clock time in the foot under the block, the full date in its tooltip. */ at?: string;
  /** Whether the block has a foot at all; without one, copying is in the right-click menu alone. */ foot?: boolean;
  children: ReactNode;
  extra?: ActionItem[];
}>) {
  const [copied, copy] = useCopied();
  const task = useContext(SessionContext) ?? '';
  const asides = useTurnHasAsides(task, foot ? asideTurn : undefined);
  const context = useLazyContextMenu();
  const run = () => {
    if (read) void read().then(copy, () => {});
    else copy(text);
  };
  // Without text there is nothing to copy: the foot keeps its other parts (the owner's Edit, the time).
  const items: ActionItem[] = [...(text ? [{ key: 'copy', label, icon: <Copy />, onSelect: run }] : []), ...extra];
  return (
    <div
      data-foot={foot ? '' : undefined}
      className={cn(
        'group/copy relative flex flex-col',
        side === 'left' && 'items-end',
        foot && 'not-last:mb-3',
        className,
      )}
      {...(items.length ? context.shell : undefined)}
    >
      {children}
      {/* A message's foot: the copy glyph and the time under the block, at its start (the agent) or its end (the user). It keeps its row and fades in while the block is hovered or focused; a coarse pointer has no hover, so there it stays. */}
      {foot && (
        <div
          className={cn(
            'absolute top-full z-[1] -mt-1 flex h-6 items-center gap-1 text-stamp tabular-nums text-muted opacity-0 transition-opacity duration-100 group-hover/copy:opacity-100 group-focus-within/copy:opacity-100 pointer-coarse:opacity-100',
            side === 'left' ? 'right-0 -mr-1 flex-row-reverse' : 'left-0 -ml-1',
            (copied || asides) && 'opacity-100',
          )}
        >
          {action}
          {text && (
            <Tip label={copied ? 'Copied' : label}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={copied ? 'Copied' : label}
                className={cn(
                  'text-faint transition-colors duration-100 hover:text-ink focus-visible:text-ink',
                  copied && 'text-success',
                )}
                onClick={run}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            </Tip>
          )}
          {at && (
            <time dateTime={at} title={dateTime(at)} className="whitespace-nowrap">
              {clockTime(at)}
            </time>
          )}
          {asides && <AsideChip task={task} turn={asideTurn!} />}
        </div>
      )}
      {items.length > 0 && context.menu(<ContextMenu.Actions items={items} />)}
    </div>
  );
}

/** A working turn's tokens out so far and, when the calls reported their duration, tokens per second of generation; the tooltip holds the whole count. */
function TurnTokens({ timing }: Readonly<{ timing: TurnTiming }>) {
  const out = timing.output_tokens ?? 0;
  if (!out) return null;
  const rate = timing.generation_ms ? Math.round(out / (timing.generation_ms / 1000)) : 0;
  const title = `${(timing.input_tokens ?? 0).toLocaleString()} tokens in · ${out.toLocaleString()} out${timing.generation_ms ? ` · ${Math.round(timing.generation_ms / 1000)}s generating` : ''}`;
  return (
    <span title={title} className="whitespace-nowrap">
      {formatCount(out)} tokens
      {rate > 0 && (
        <>
          <span aria-hidden="true" className="text-faint">
            {' '}
            ·{' '}
          </span>
          {rate} tok/s
        </>
      )}
    </span>
  );
}

/** What the last reply of a turn shows in its foot: when the turn ended and, when known, its timing. */
interface ReplyEnd {
  at: string;
  timing?: TurnTiming;
  userItemId: string;
  /** The turn's key: its user message's ID, whatever its length. */ turn: string;
}

/** A reply's stamps, kept while the reply and the calls they read are unchanged, so a memoised turn holds. */
const stampsOf = new WeakMap<Item, { key: string; stamps: Stamp[] }>();
function stampsFor(reply: Item, items: Item[]): Stamp[] {
  // A call's input and output land after its row (the detail stream sends bodies later): they are part of what was read.
  const key = items
    .map((i) =>
      i.kind === 'tool'
        ? `${i.id}:${i.tool?.status}:${i.tool?.exit_code ?? ''}:${i.tool?.file_edits?.length ?? 0}:${i.tool?.input?.length ?? 0}:${i.tool?.output?.length ?? 0}:${i.tool?.display_arg ?? ''}`
        : '',
    )
    .join('|');
  const held = stampsOf.get(reply);
  if (held?.key === key) return held.stamps;
  const stamps = receipts(reply.text ?? '', items);
  stampsOf.set(reply, { key, stamps });
  return stamps;
}

/** A turn's items that can name GitLab items, kept while they are unchanged, so a memoised turn holds; none is undefined. */
const gitLabCallsOf = new WeakMap<Item, { key: string; items?: Item[] }>();
function gitLabCallsFor(reply: Item, items: Item[], origin: GitLabOrigin): Item[] | undefined {
  const found = gitLabCandidates(items, origin);
  const key = `${origin.host}/${origin.path}|${found.map((i) => `${i.id}:${i.tool?.status ?? ''}:${i.tool?.input?.length ?? 0}:${i.tool?.output?.length ?? 0}:${i.text?.length ?? 0}`).join('|')}`;
  const held = gitLabCallsOf.get(reply);
  if (held?.key === key) return held.items;
  const kept = found.length ? found : undefined;
  gitLabCallsOf.set(reply, { key, items: kept });
  return kept;
}

/** Each reply's last foot: an unchanged one keeps its identity, so its memoised `Turn` holds while other rows stream. */
const replyEndOf = new WeakMap<Item, ReplyEnd>();

/** The end of each turn, keyed by the turn's last assistant message, so that reply alone carries the foot: the time the turn ended and the whole turn's tokens, from the user's message to the agent stopping. A turn still working has no end yet, so its replies show nothing. */
export function replyEnds(
  items: Item[],
  timings: TurnTiming[],
  working: boolean,
): ReadonlyMap<string, ReplyEnd> | undefined {
  const lastReply = new Map<string, Item>();
  let turn: string | undefined;
  for (const item of items) {
    if (item.agent_id) continue;
    if (isRealUserTurn(item)) turn = item.id;
    else if (item.kind === 'assistant' && turn) lastReply.set(turn, item);
  }
  if (!lastReply.size) return undefined;
  const timingOf = new Map(timings.filter((t) => t.user_item_id).map((t) => [t.user_item_id!, t]));
  const out = new Map<string, ReplyEnd>();
  for (const [userItemId, reply] of lastReply) {
    const timing = timingOf.get(userItemId);
    // Without a recorded timing, only the live last turn can still be working.
    const ended = timing ? timing.state !== 'working' : !(working && userItemId === turn);
    if (!ended) continue;
    const at = timing?.ended_at ?? reply.time;
    const branchUser = userItemId.length <= 256 ? userItemId : '';
    let end = replyEndOf.get(reply);
    if (end?.at !== at || end.timing !== timing || end.userItemId !== branchUser || end.turn !== userItemId) {
      end = { at, timing, userItemId: branchUser, turn: userItemId };
      replyEndOf.set(reply, end);
    }
    out.set(reply.id, end);
  }
  return out;
}

/** The user's turn: a bubble with the text as typed, then its uploads. The item carries no list of its `@path` references, so those stay plain text. */
const UserBubble = memo(function UserBubble({
  item,
  sessionId,
  className,
  asideTurn,
  peer,
  onEdit,
  editBlocked = '',
}: {
  item: Item;
  sessionId?: string;
  className?: string;
  /** Set while the message's turn has no reply foot: its asides chip goes in this one. */ asideTurn?: string;
  /** Set when another Thread's message, or the reply to this Thread's, started the turn. */ peer?: TurnPeer;
  /** Set on a message of the owner's that started a turn: its Edit. */ onEdit?: BranchReply;
  editBlocked?: string;
}) {
  // The CLI's autopilot nudge shows no text of its own: a note (as uam now records it), not an empty message of the owner.
  if (item.delivery === 'autopilot' && !item.text && !item.clipped && !item.attachments?.length)
    return noticeRow({ item, text: 'Autopilot continued.', className });
  if (peer) return userBubble({ item, text: peerText(item.text ?? ''), sessionId, className, asideTurn, peer });
  // The owner's own words that started a turn: not a card's Button press, and an ID the rewind can name.
  const edit =
    onEdit && item.id.length <= 256 && !parseActionLine(item.text ?? '') ? (
      <EditMessage id={item.id} blocked={editBlocked} onEdit={onEdit} />
    ) : undefined;
  return item.clipped ? (
    <ClippedMessage item={item} sessionId={sessionId} className={className} asideTurn={asideTurn} edit={edit} />
  ) : (
    userBubble({ item, text: item.text ?? '', sessionId, className, asideTurn, edit })
  );
});

/** Edit on the owner's own message, in its foot beside copy. It never leaves: when the message cannot be edited now it is dimmed and its tooltip says why (a tap shows it too). */
function EditMessage({ id, blocked, onEdit }: Readonly<{ id: string; blocked: string; onEdit: BranchReply }>) {
  const label = blocked ? `Edit message. ${blocked}` : 'Edit message';
  return (
    <Tip label={blocked || 'Edit message'} openOnClick={!!blocked}>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        aria-disabled={blocked ? true : undefined}
        className="text-faint transition-colors duration-100 not-aria-disabled:hover:text-ink focus-visible:text-ink"
        onClick={(e) => {
          if (!blocked) onEdit(id, e.currentTarget);
        }}
      >
        <Pencil />
      </Button>
    </Tip>
  );
}

/** Who sent a peer message: a button that opens that Thread. */
function PeerCaption({ peer }: Readonly<{ peer: TurnPeer }>) {
  const actions = useTaskActions();
  const name = peer.from_name || 'another thread';
  return (
    <span className="block text-caption text-accent">
      {peer.reply ? 'Reply from ' : 'From '}
      <button
        type="button"
        className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
        onClick={() => actions.select(peer.from)}
      >
        {name}
      </button>
      {peer.from_project && !peer.reply ? <span className="text-muted"> · {peer.from_project}</span> : null}
    </span>
  );
}

/** A message row's parts: `text` is the item's, or a clipped item's shown part, with `whole` for its note and copy. Plain functions, so a row costs no extra component. */
interface MessageParts {
  item: Item;
  text: string;
  sessionId?: string;
  streaming?: boolean;
  className?: string;
  whole?: WholeText;
  /** A process note: an ended turn's earlier reply of prose alone. */ note?: boolean;
  /** The reply's claims against its turn's record, when it ends the turn. */ stamps?: Stamp[];
  /** Takes the slot for the turn's sign-off, when the reply ends the turn. */ signOff?: (
    slot: HTMLElement | null,
  ) => void;
  asideTurn?: string;
  peer?: TurnPeer;
  /** The owner's Edit, in the message's foot. */ edit?: ReactNode;
  /** A receipt whose summary is the reply above it (an older uam sends both): no fold repeats it. */ replied?: boolean;
}

function userBubble({ item, text, sessionId, className, whole, asideTurn, peer, edit }: MessageParts) {
  const attachments = item.attachments ?? [];
  const chips = attachments.length > 0 && !!sessionId;
  const accepted = item.steer_status === 'accepted';
  const width = 'max-w-[min(88%,720px)] max-sm:max-w-[88%]';
  // A card's Button press is stored and copied as the line the model reads, and shown as a chip.
  const action = peer ? null : parseActionLine(text);
  const bubble = action ? (
    <SurfaceActionChip action={action} sessionId={sessionId} />
  ) : (
    // A steer the provider accepted but has not recorded yet reads bold italic; delivered, it settles to normal text.
    <div
      className={cn(
        'flex flex-col gap-2 rounded-lg bg-bubble px-3.5 py-1.5 text-chat text-ink',
        accepted && 'font-semibold italic',
      )}
      title={accepted ? 'Accepted: sent to the agent, delivery not confirmed yet' : undefined}
    >
      {peer ? (
        <PeerCaption peer={peer} />
      ) : (
        <span className="sr-only">{accepted ? 'You (accepted, not delivered yet): ' : 'You: '}</span>
      )}
      {item.delivery === 'autopilot' && <span className="block text-caption text-accent">Autopilot</span>}
      {item.steer_status === 'not_delivered' && <span className="block text-caption text-error">Not delivered</span>}
      {text && (whole?.status === 'whole' ? plainText(text) : <Markdown text={text} breaks tally={false} />)}
      {whole && <WholeNote whole={whole} />}
      {chips && <ItemAttachments sessionId={sessionId} attachments={attachments} />}
      {/* Nothing to show (a message of only file references, which the item does not list): say so rather than draw an empty bubble. */}
      {!text && !whole && !chips && <span className="text-caption text-muted">No text</span>}
    </div>
  );
  return (
    <div data-history-anchor={item.id} className={cn('flex justify-end', className)}>
      {/* A message without text has nothing to copy: its chips alone, with the foot only for the owner's Edit. */}
      {text || edit ? (
        <Copyable
          text={text}
          read={whole?.status === 'whole' ? undefined : whole?.read}
          label="Copy message"
          side="left"
          at={item.time}
          className={width}
          asideTurn={asideTurn}
          action={edit}
        >
          {bubble}
        </Copyable>
      ) : (
        <div className={width}>{bubble}</div>
      )}
    </div>
  );
}

function assistantMessage({
  item,
  text,
  sessionId,
  streaming = false,
  className,
  whole,
  stamps,
  note,
  signOff,
}: MessageParts) {
  // A reply has no foot: the turn's sign-off copies the reply that ends the turn, and any reply copies from its right-click menu.
  // The sign-off follows the last paragraph's last words, else takes its own line under the last block; after plain text, under it.
  const sign = signOff && <span ref={signOff} className="md-sign" />;
  const inline = sign && !whole;
  const after = inline ? <> {sign}</> : undefined;
  return (
    <Copyable
      text={text}
      read={whole?.status === 'whole' ? undefined : whole?.read}
      label="Copy message"
      foot={false}
      className={className}
    >
      <div
        data-history-anchor={item.id}
        data-note={note ? '' : undefined}
        className={
          note ? 'text-ui text-muted [&_:not(a)>code]:text-body [&_p:not(:last-child)]:mb-1' : 'text-chat text-body'
        }
      >
        {/* A reply that ends its turn: each number it cites opens the turn's references (`sessionId` is given only then). */}
        <ReferenceProse sessionId={sessionId} reply={item}>
          {whole?.status === 'whole' ? (
            plainText(text)
          ) : (
            <Markdown text={text} streaming={streaming} after={after} uam />
          )}
        </ReferenceProse>
        {whole && <WholeNote whole={whole} />}
        {stamps && <Receipts stamps={stamps} />}
        {!inline && sign}
      </div>
    </Copyable>
  );
}

/** The summary a completion receipt of older uam also wrote into its line, as a code span (completion.go's fence never occurs inside it). */
const LINE_SUMMARY = / · Summary: (`+) [\s\S]*? \1(?= · |$)/;

/** A receipt's summary, folded. Its Markdown is parsed and mounted only while open: it may be long, and most stay shut. */
function SummaryFold({ summary }: Readonly<{ summary: string }>) {
  const [open, setOpen] = useState(false);
  return (
    <details className="text-caption text-muted" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <Summary>Summary</Summary>
      {open && <Markdown text={summary} className="mt-1 text-chat text-body" uam />}
    </details>
  );
}

function noticeRow({ item, text, className, whole, replied }: MessageParts) {
  // A completion receipt's summary is the agent's Markdown, whole: folded under the line, not in it.
  const summary = replied ? undefined : item.completion?.summary;
  const line = item.completion?.summary ? text.replace(LINE_SUMMARY, '') : text;
  const row = (
    <div
      className={cn(
        'flex min-h-8 items-center gap-2 text-caption text-muted',
        whole && 'flex-wrap',
        !summary && className,
      )}
    >
      {whole?.status === 'whole' ? plainText(line) : <Markdown text={line} className="[&_p]:m-0" uam />}
      {whole && <WholeNote whole={whole} />}
    </div>
  );
  if (!summary) return row;
  return (
    <div className={className}>
      {row}
      <SummaryFold summary={summary} />
    </div>
  );
}

/**
 * A `uam thread:` note (create_task.go): the Thread's quoted name, its ID, then what happened; an end
 * note's last reply follows "Its last reply:". The journal hands notices back with line breaks as
 * spaces, so the reply is cut at that marker, not at a line break.
 */
const THREAD_NOTE =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\), which you started, (.*?)(?: Its last reply:[\s\S]*|\n[\s\S]*)?$/;

/** A `uam trail:` note (trails.go): the running Thread's quoted name and ID, the file it edited and when; the agent's instruction after it is not shown. */
const TRAIL_NOTE =
  /^uam trail: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\) edited (.+?) (\d+ min ago) and is still running\./;

/** The head of a drawing change note (the drawing editor of earlier versions): the owner made the changes, so only the agent gets their list. */
const DRAWING_NOTE = /^The user edited (.+?) since your version \((v\d+ → v\d+)\):/;

/** A drawing selection note (the drawing editor of earlier versions): the file after the head, the picked elements up to the tail. */
const SELECTION_NOTE = 'The user selected in ';
const SELECTION_TAIL = '. Their message refers to these.';

/** A `uam memory:` note (memory.go): its first sentence, then what uam pinned after a compaction. */
const MEMORY_NOTE = /^uam memory: ([^.]*\.)\s*([\s\S]*)$/;

/** Where each uam note of a notice starts, the line breaks between them gone or not. */
// One whitespace character, and a file name without spaces: patterns that cannot backtrack (Sonar S8786).
const NOTE_START =
  /\s(?=uam (?:thread|trail|budget|memory|place): |The user edited [^\s()]+ since your version \(v\d+ → v\d+\):|The user selected in [^\s()]+: )/;

/** A notice that starts with a uam note UamNotes shows. */
const UAM_NOTES = /^(?:uam (?:thread|trail|memory|place): |The user edited |The user selected in )/;

/** A notice's notes, one each. */
const noteParts = (text: string) =>
  text
    .split(NOTE_START)
    .map((part) => part.trim())
    .filter(Boolean);
/** A started Thread's note whose Thread has a card. */
const cardedNote = (part: string, carded: ReadonlySet<string>) => carded.has(THREAD_NOTE.exec(part)?.[2] ?? '');

/** The Copilot CLI's warning after a resume found tool calls with no result (a `session.warning`, as noticeText words it). */
const RESUME_WARNING = /^Warning: (\d+) tool call\(s\) had no recorded result at resume\./;

/** The resume warning as one folded line, the CLI's whole text on expand; the turn line already counts the failed calls. */
function ResumeWarning({ text, className }: Readonly<{ text: string; className?: string }>) {
  const calls = RESUME_WARNING.exec(text)?.[1] ?? '';
  return (
    <div className={cn('flex min-h-8 flex-col justify-center text-caption text-muted', className)}>
      <details>
        <Summary>
          {calls} tool {calls === '1' ? 'call' : 'calls'} had no result at resume
        </Summary>
        <Markdown text={text} className="mt-1 [&_p]:m-0" uam />
      </details>
    </div>
  );
}

/** A Go-quoted name as written, when it is not also a JSON string. */
function unquote(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/**
 * uam's notes to the agent, one line each: Threads this one started and running Threads that
 * edited a file link to the Thread; a drawing the owner edited shows only its file. The agent gets
 * the started Threads' replies and the drawings' change lists; the transcript does not repeat
 * them. A started Thread with a card (ChildCard) has no line here. Other notes show as other notices do.
 */
function UamNotes({ text, className }: Readonly<{ text: string; className?: string }>) {
  const actions = useTaskActions();
  const carded = useContext(CardedThreads);
  const thread = (name: string, id: string) => (
    <button
      type="button"
      className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
      onClick={() => actions.select(id)}
    >
      {unquote(name)}
    </button>
  );
  return (
    <div className={cn('flex min-h-8 flex-col justify-center text-caption text-muted', className)}>
      {noteParts(text)
        .filter((part) => !cardedNote(part, carded))
        .map((part, index) => {
          const ended = THREAD_NOTE.exec(part);
          if (ended)
            return (
              <p key={index} className="m-0">
                Thread {thread(ended[1], ended[2])} {ended[3]}
              </p>
            );
          const trail = TRAIL_NOTE.exec(part);
          if (trail)
            return (
              <p key={index} className="m-0">
                Thread {thread(trail[1], trail[2])} edited <FileRef text={trail[3]} /> {trail[4]} and is still running.
              </p>
            );
          const drawing = DRAWING_NOTE.exec(part);
          if (drawing)
            return (
              <p key={index} className="m-0">
                You edited <FileRef text={drawing[1]} /> ({drawing[2]}).
              </p>
            );
          if (part.startsWith(SELECTION_NOTE) && part.endsWith(SELECTION_TAIL)) {
            const colon = part.indexOf(': ');
            return (
              <p key={index} className="m-0">
                You selected {part.slice(colon + 2, -SELECTION_TAIL.length)} in{' '}
                <FileRef text={part.slice(SELECTION_NOTE.length, colon)} />.
              </p>
            );
          }
          const memory = MEMORY_NOTE.exec(part);
          if (memory) {
            return (
              <details key={index}>
                <Summary>{memory[1].charAt(0).toUpperCase() + memory[1].slice(1)}</Summary>
                <p className="m-0 mt-1 break-words whitespace-pre-wrap">{memory[2]}</p>
              </details>
            );
          }
          return <Markdown key={index} text={part} className="[&_p]:m-0" uam />;
        })}
    </div>
  );
}

/** How a started Thread's turn or stage ended, in the card's words: the state word, the timeline's words and the mark. */
const CHILD_ENDS: Record<string, { state: string; words: string; icon: LucideIcon; tone: string }> = {
  completed: { state: 'Completed', words: 'completed', icon: CircleCheck, tone: 'text-success' },
  owner: { state: 'Stopped by you', words: 'stopped by you', icon: CircleStop, tone: 'text-faint' },
  cancelled: { state: 'Stopped', words: 'stopped', icon: CircleStop, tone: 'text-faint' },
  failed: { state: 'Failed', words: 'failed', icon: TriangleAlert, tone: 'text-error' },
  interrupted: { state: 'Interrupted', words: 'interrupted', icon: Pause, tone: 'text-warning' },
  settled: { state: 'Settled', words: 'settled', icon: Archive, tone: 'text-faint' },
  archived: { state: 'Archived', words: 'archived', icon: Archive, tone: 'text-faint' },
};
const childEnd = (code = '') =>
  CHILD_ENDS[code] ?? {
    state: code.charAt(0).toUpperCase() + code.slice(1),
    words: code,
    icon: CircleStop,
    tone: 'text-faint',
  };
/** A stage change is not a turn's end. */
const turnEnd = (e: ChildEvent) => e.kind === 'end' && e.end !== 'settled' && e.end !== 'archived';
const filesChanged = (n: number) => `${n} ${n === 1 ? 'file' : 'files'} changed`;
/** The time between two events, to the minute. */
const idleText = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
/** Events this far apart show the time between them. */
const CHILD_IDLE_MS = 5 * 60000;
/** Above this many events the timeline shows the first and the last six. */
const CHILD_ROWS = 7;

function ChildEventRow({
  event,
  pending,
  edge,
  tabIndex,
}: Readonly<{ event: ChildEvent; pending: boolean; edge: Edge; tabIndex?: number }>) {
  const words = 'py-[3px] text-caption break-words text-body';
  // A question may wrap: its clock stays on its first line.
  const grid = cn(STEP_GRID, '[&>span:first-child]:self-start');
  switch (event.kind) {
    case 'started':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<CornerDownRight aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
        >
          <div className={words}>Started by this Thread</div>
        </StepFrame>
      );
    case 'ask':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<MessageCircleQuestion aria-hidden="true" />}
          iconClass="text-attention"
          edge={edge}
          className={grid}
        >
          <div className={words}>
            {event.ask}
            {event.answer !== undefined && event.answer !== '' && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-attention">you answered</span>{' '}
                <span className="font-medium text-ink">{event.answer}</span>
              </>
            )}
            {event.expired && !event.answer && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-muted">expired</span>
              </>
            )}
            {pending && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-attention">waiting for you</span>
              </>
            )}
          </div>
        </StepFrame>
      );
    case 'end': {
      const end = childEnd(event.end);
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<end.icon aria-hidden="true" />}
          iconClass={end.tone}
          edge={edge}
          className={grid}
        >
          <div className={words}>
            {turnEnd(event) ? (
              <>
                Turn ended<span className="text-faint"> · </span>
                {end.words}
              </>
            ) : (
              end.state
            )}
            {!!event.files && (
              <>
                <span className="text-faint"> · </span>
                {filesChanged(event.files)}
              </>
            )}
          </div>
        </StepFrame>
      );
    }
    default:
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<MessageCircle aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
        >
          <div className={words}>You sent it a message</div>
        </StepFrame>
      );
  }
}

/** A question nobody answered and nobody gave up on. */
const openAsk = (e: ChildEvent) => e.kind === 'ask' && !e.answer && !e.expired;

/**
 * What a started Thread does now. Its own summary says so when this instance lists it: its stage
 * once it is settled or archived, else its state, since the events alone miss a turn a message from
 * this Thread, a command or a wake started. Else (a peer's Thread) the events do: it waits on any
 * open question since its last end, and works unless an end is its last event.
 */
function childNow(events: ChildEvent[], live?: SessionSummary) {
  const lastEnd = events.map((e) => e.kind).lastIndexOf('end');
  // A Thread this instance lists as settled or archived is that, whatever its events say.
  if (live?.stage && live.stage !== 'active')
    return { waiting: false, working: false, end: live.stage as string, lastEnd, question: '' };
  const asks = events.slice(lastEnd + 1).filter(openAsk);
  const need = live && taskNeed(live);
  const waiting = live ? !!need : asks.length > 0;
  const working =
    !waiting && (live ? ['starting', 'working'].includes(shownState(live)) : lastEnd !== events.length - 1);
  // A turn after the last recorded end (a message, a restart) ended as the Thread's own state says, and so does a Thread made active again.
  const end =
    waiting || working
      ? undefined
      : live && (lastEnd !== events.length - 1 || (lastEnd >= 0 && !turnEnd(events[lastEnd])))
        ? live.state
        : (events[lastEnd]?.end ?? live?.state);
  return { waiting, working, end, lastEnd, question: asks.at(-1)?.ask || need?.text || 'It waits for your answer' };
}

const CONVERSATION = '[aria-label="Conversation"]';
/** Desktop Chromium and Firefox keep the reader's place when content above it changes height; WebKit does not. */
const anchorsScroll = () => !!globalThis.CSS?.supports?.('overflow-anchor', 'auto');
/** Whether el is wholly above the conversation's view. */
function aboveView(el: HTMLElement | null): boolean {
  const scroller = el?.closest(CONVERSATION);
  return !!el && !!scroller && el.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top;
}

/**
 * A Thread this one started (DESIGN.md started thread card), after the turn that started it and
 * updated in place: its name opens it, then its state, the question it waits on with Answer, and
 * what uam recorded of it: answers, the last turn's end, files and its events on the turn
 * timeline's rail. The events are open while it waits for the owner and folded otherwise.
 */
const ChildCard = memo(function ChildCard({ thread: newest }: { thread: ChildThread }) {
  const actions = useTaskActions();
  const live = useContext(TaskList).sessions.find((s) => s.id === newest.id);
  const newName = live?.name || live?.title || newest.name || 'New thread';
  const listId = useId();
  const frame = useRef<HTMLElement>(null);
  const next = childNow(newest.events, live);
  const sig = `${next.waiting} ${next.working} ${next.end}`;
  // What the card draws: the newest, except where the browser does not anchor the scroll (iOS WebKit) and the card is
  // above the view. There a change of its height would move what the owner reads, so it waits until the card is in view.
  // The fold follows the wait until the owner chooses, and again from the next change.
  const [view, setView] = useState({ thread: newest, name: newName, sig, now: next, open: next.waiting });
  const latest = useRef({ thread: newest, name: newName, sig, now: next });
  const apply = useCallback(
    () =>
      setView((v) => {
        const n = latest.current;
        if (v.thread === n.thread && v.name === n.name && v.sig === n.sig) return v;
        // An end folds the events again, as a change of the wait sets them.
        return { ...n, open: v.now.waiting === n.now.waiting && (!n.now.end || !!v.now.end) ? v.open : n.now.waiting };
      }),
    [],
  );
  useLayoutEffect(() => {
    latest.current = { thread: newest, name: newName, sig, now: next };
    if (anchorsScroll() || !aboveView(frame.current)) apply();
  });
  useEffect(() => {
    const el = frame.current;
    if (!el || anchorsScroll() || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) apply();
      },
      { root: el.closest(CONVERSATION) },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [apply]);
  const {
    thread,
    name,
    now: { waiting, lastEnd, question },
  } = view;
  const list = useRef<HTMLDivElement>(null);
  const { events } = thread;
  const ended = view.now.end ? childEnd(view.now.end) : undefined;
  const [all, setAll] = useState(false);
  // "Show all" replaces its own button: the focus goes to the first event it revealed.
  useEffect(() => {
    if (all) list.current?.querySelectorAll<HTMLElement>('[tabindex="-1"]')[1]?.focus();
  }, [all]);
  const capped = !all && events.length > CHILD_ROWS;
  const shown = capped ? [events[0], ...events.slice(-(CHILD_ROWS - 1))] : events;
  const total = events.length + (thread.omitted ?? 0);
  const lastTurn = events.filter(turnEnd).at(-1);
  const Mark = ended?.icon ?? MessageCircleQuestion;
  const rows: ReactNode[] = [];
  shown.forEach((event, i) => {
    const prev = shown[i - 1];
    if (i === 1 && capped) {
      rows.push(
        <StepGap key="more">
          <button
            type="button"
            className={cn(
              rowClass,
              '-mx-1.5 inline-block w-auto px-1.5 py-0 text-meta text-muted pointer-coarse:min-h-11',
            )}
            onClick={() => setAll(true)}
          >
            {events.length - CHILD_ROWS} earlier events · <span className="text-ink">Show all {events.length}</span>
          </button>
        </StepGap>,
      );
    } else if (i === 1 && thread.omitted) {
      rows.push(
        <StepGap key="omitted">
          · {thread.omitted} earlier {thread.omitted === 1 ? 'event' : 'events'} not kept
        </StepGap>,
      );
    } else if (prev && Date.parse(event.at) - Date.parse(prev.at) >= CHILD_IDLE_MS) {
      rows.push(<StepGap key={`gap-${i}`}>· {idleText(Date.parse(event.at) - Date.parse(prev.at))} idle</StepGap>);
    }
    rows.push(
      <ChildEventRow
        key={`${event.kind}-${event.ix ?? event.at}-${i}`}
        tabIndex={-1}
        event={event}
        pending={waiting && openAsk(event) && events.indexOf(event) > lastEnd}
        edge={edgeOf(i === 0, i === shown.length - 1)}
      />,
    );
  });
  const facts = [
    !!thread.answered && (
      <>
        <span className="font-medium text-body">{thread.answered}</span>{' '}
        {thread.answered === 1 ? 'question' : 'questions'} answered
      </>
    ),
    !ended && lastTurn && <>Last turn {childEnd(lastTurn.end).words}</>,
    !!events[lastEnd]?.files && (
      <span className="inline-flex items-center gap-1">
        <FileDiff aria-hidden="true" className="size-3 text-faint" />
        {filesChanged(events[lastEnd].files!)}
      </span>
    ),
  ].filter(Boolean);
  return (
    <section
      ref={frame}
      aria-label={`Started thread ${name}`}
      className="flex max-w-[720px] flex-col gap-1.5 rounded-md bg-tint-well px-3 pt-2.5 pb-2 shadow-raised"
    >
      <div className="grid min-h-6 grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 max-sm:grid-cols-[14px_minmax(0,1fr)]">
        {ended || waiting ? (
          <Mark aria-hidden="true" className={cn('size-3.5', ended ? ended.tone : 'text-attention')} />
        ) : (
          <span aria-hidden="true" className="mx-auto size-1.5 rounded-full bg-accent" />
        )}
        <button
          type="button"
          className="min-w-0 justify-self-start truncate text-left text-ui font-medium text-ink underline decoration-hairline-strong underline-offset-2 hover:decoration-ink max-sm:whitespace-normal pointer-coarse:min-h-11"
          onClick={() => actions.select(thread.id)}
        >
          {name}
        </button>
        {waiting ? (
          <Chip tone="attention" className="max-sm:col-start-2 max-sm:justify-self-start">
            Waiting for you
          </Chip>
        ) : (
          <span
            className={cn('text-caption whitespace-nowrap max-sm:col-start-2', ended ? 'text-muted' : 'text-accent')}
          >
            {ended ? ended.state : 'Working'}
          </span>
        )}
      </div>
      {waiting && (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 rounded-sm bg-sunken py-1.5 pr-1.5 pl-2.5 max-sm:grid-cols-1 max-sm:p-2">
          <p className="m-0 text-ui break-words text-ink">{question}</p>
          <Button
            variant="ink"
            size="sm"
            aria-label={`Answer in ${name}`}
            className="max-sm:h-11 max-sm:w-full"
            onClick={() => actions.select(thread.id)}
          >
            Answer
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      )}
      <div className="flex min-h-[22px] flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted max-sm:flex-col max-sm:items-start">
        {facts.map((fact, i) => (
          <Fragment key={i}>
            <span>{fact}</span>
            <span aria-hidden="true" className="text-faint max-sm:hidden">
              ·
            </span>
          </Fragment>
        ))}
        <button
          type="button"
          aria-expanded={view.open}
          aria-controls={listId}
          className={cn(
            rowClass,
            '-mx-1 inline-flex h-5 w-auto gap-1 px-1 py-0 text-caption text-muted pointer-coarse:min-h-11',
          )}
          onClick={() => setView((v) => ({ ...v, open: !v.open }))}
        >
          <span>
            <span className="font-medium text-body">{total}</span> {total === 1 ? 'event' : 'events'}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={cn('size-3 text-faint transition-transform duration-160 ease-app', view.open && 'rotate-z-90')}
          />
        </button>
      </div>
      {view.open && (
        <div
          ref={list}
          id={listId}
          role="list"
          aria-label={`Events of ${name}`}
          className="flex flex-col border-t border-hairline pt-1.5"
        >
          {rows}
        </div>
      )}
    </section>
  );
});

/** The turn uam started to deliver a started Thread's end note (DESIGN.md wake caption): a caption, not the owner's message, so it has no Edit. */
function WakeCaption({ timing, className }: Readonly<{ timing: Wake; className?: string }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  return (
    <div role="note" className={cn('flex min-h-7 items-start gap-1.5 text-caption text-muted', className)}>
      <Zap aria-hidden="true" className="mt-1.5 size-3 shrink-0 text-faint" />
      <span className="py-1">
        uam woke this Thread:{' '}
        {(timing.woke ?? []).map((w, i) => {
          const live = sessions.find((s) => s.id === w.thread);
          const name = live?.name || live?.title || w.name || 'a thread it started';
          return (
            <Fragment key={i}>
              {i > 0 && ' and '}
              {w.thread ? (
                <button
                  type="button"
                  className="font-medium text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
                  onClick={() => actions.select(w.thread)}
                >
                  {name}
                </button>
              ) : (
                name
              )}
              {w.end === 'finished' ? ' finished' : ` was ${w.end}`}
            </Fragment>
          );
        })}
        <span className="text-faint"> · </span>
        <time dateTime={timing.started_at} title={dateTime(timing.started_at)} className="text-meta">
          {clockTime(timing.started_at)}
        </time>
      </span>
    </div>
  );
}

/** A clipped message's whole text, plain: as Markdown, megabytes of it would hold the page for seconds. Its file references still link. */
const plainText = (text: string) => <PlainText text={text} />;

/** A message the service holds shortened (`clipped`, a text over its memory bound): the part held, then the way to the whole text, read only on request. */
function ClippedMessage({
  item,
  sessionId,
  streaming,
  className,
  asideTurn,
  edit,
}: Readonly<{
  item: Item;
  sessionId?: string;
  streaming?: boolean;
  className?: string;
  asideTurn?: string;
  edit?: ReactNode;
}>) {
  const whole = useWholeText(item);
  const parts = { item, text: whole.text, sessionId, streaming, className, whole, asideTurn, edit };
  if (item.kind === 'user') return userBubble(parts);
  if (item.kind === 'notice') return noticeRow(parts);
  return assistantMessage(parts);
}

function WholeNote({ whole }: Readonly<{ whole: WholeText }>) {
  if (whole.status === 'whole') return null;
  if (whole.status === 'loading')
    return (
      <p role="status" className="text-caption text-muted">
        Loading the full message…
      </p>
    );
  if (whole.status === 'error')
    return (
      <p role="alert" className="text-caption text-error">
        {whole.error}{' '}
        <button type="button" onClick={whole.show} className="rounded-xs underline">
          Retry
        </button>
      </p>
    );
  return (
    <p className="text-caption text-muted">
      Shortened here to save memory.{' '}
      <Button variant="link" onClick={whole.show} className="h-auto">
        Show full message
      </Button>
    </p>
  );
}

function toolProgress(tool: Item['tool'], named = false) {
  if (!tool?.progress || !openCall(tool.status)) return null;
  return (
    <p className="ml-6 break-words whitespace-pre-wrap text-caption text-muted">
      {named && `${toolLabel(tool).name}: `}
      {tool.progress}
    </p>
  );
}

/** A call's state as a glyph: three dots that light in turn while it runs, a still dashed circle while it waits to start, a check, a cross, or a dash for a call that never reported. */
export function ToolMark({ tone }: Readonly<{ tone: string }>) {
  if (tone === 'running') return <StepDots />;
  if (tone === 'pending') return <CircleDashed aria-hidden="true" className="size-3.5 text-muted" strokeWidth={2.5} />;
  if (tone === 'completed' || tone === 'decided')
    return <Check aria-hidden="true" className="size-3.5 text-success" strokeWidth={2.5} />;
  if (tone === 'failed') return <X aria-hidden="true" className="size-3.5 text-error" strokeWidth={2.5} />;
  return <Minus aria-hidden="true" className="size-3.5 text-faint" strokeWidth={2.5} />;
}

/**
 * A tool call's details: its text, then the input and output as code blocks; "No details yet."
 * with none of them. The input reads as its command, or decoded; "Raw" shows it as recorded.
 */
export function ToolDetails({ item, className }: Readonly<{ item: Item; className?: string }>) {
  const t = item.tool;
  const [raw, setRaw] = useState(false);
  const input = t?.input ? readableInput(t.name, t.input) : null;
  const rawToggle = input && input.text !== t?.input && (
    <>
      <span className="flex-1" />
      <button
        type="button"
        aria-pressed={raw}
        className={cn('rounded-xs font-mono transition-colors duration-100 hover:text-body', raw && 'text-body')}
        onClick={() => setRaw((r) => !r)}
      >
        Raw
      </button>
    </>
  );
  return (
    <div className={cn('my-1 flex flex-col gap-1 text-ui', className)}>
      {item.text && <Markdown text={item.text} />}
      {t?.input && input && (
        <CodeBlock language={raw ? 'input' : input.kind} head={rawToggle || undefined}>
          {raw ? t.input : input.text}
        </CodeBlock>
      )}
      {t?.output && (
        <CodeBlock language="output">
          {isDiff(t.output) ? <Highlighted language="diff" code={t.output} /> : t.output}
        </CodeBlock>
      )}
      {!item.text && !t?.input && !t?.output && <p className="text-caption text-muted">No details yet.</p>}
    </div>
  );
}

/**
 * The decided requests that sit on a tool row, as one mark: a shield and the latest
 * request's word ("auto" for yolo, "allowed" or "denied" for a person), never a line of
 * its own. The tooltip and the accessible name carry every request's full resolution.
 */
/** The state as a word for assistive tech: "no result" for a call the turn ended on, "done" for a completed one, else the status. */
function statusWord(status: ToolStatus, ended: boolean): string {
  if (ended) return 'no result';
  return status === 'completed' ? 'done' : status;
}

function ApprovalMark({ interactions }: Readonly<{ interactions: Interaction[] }>) {
  const marks = interactions.map(approvalMark).reverse();
  const [latest, ...earlier] = marks;
  const Icon = APPROVAL_ICONS[latest.tone];
  const label = earlier.length ? (
    <>
      {latest.full}
      {earlier.map((m, i) => (
        <span key={i} className="block text-on-primary/70">
          earlier: {m.full}
        </span>
      ))}
    </>
  ) : (
    latest.full
  );
  return (
    <Tip label={label}>
      <Chip className="ml-auto gap-1 px-1 font-sans transition-colors duration-100 group-hover/tool:text-body">
        <Icon aria-hidden="true" className="size-3 text-faint" strokeWidth={2} />
        {latest.word}
        {earlier.length > 0 && <span className="tabular-nums">+{earlier.length}</span>}
        <span className="sr-only">: {marks.map((m) => m.full).join('; earlier: ')}</span>
      </Chip>
    </Tip>
  );
}

/**
 * A finished step's result at the end of its row (DESIGN.md steps), from what the call recorded:
 * its test counts ("✓ 12 passed", "✗ 14 passed · 1 failed"), its exit code ("✓ exit 0", "✗ exit 2";
 * a pipe's exit 0 neutral, "exit 0 · piped") or that it failed, each a block; its edits' line counts
 * as coloured numbers ("+12 −3") when it has no file rows under it to carry them. The block's
 * words carry it all, never the colour alone; a phone keeps a test run's failures alone.
 */
function StepOutcome({ tool }: Readonly<{ tool: Item['tool'] }>) {
  const result = stepResult(tool);
  if (!result) return null;
  if (result.kind === 'diff') {
    // A step with file rows of its own leaves the counts to them: one count per file, never twice.
    if (tool?.edit_event_id) return null;
    return (
      <span className="shrink-0 font-sans text-caption tabular-nums">
        <LineCounts additions={result.additions} deletions={result.deletions} />
      </span>
    );
  }
  if (result.kind === 'tests') {
    const failed = result.failed > 0;
    const words = !failed
      ? `${result.passed} passed`
      : result.passed > 0
        ? `${result.passed} passed · ${result.failed} failed`
        : `${result.failed} failed`;
    const label =
      failed && result.passed > 0 ? (
        <>
          <span className="max-sm:hidden">{result.passed} passed · </span>
          {result.failed} failed
        </>
      ) : (
        words
      );
    return (
      <Blocks
        className="font-sans"
        items={[{ key: 'tests', tone: failed ? 'error' : 'success', Icon: failed ? X : Check, label, title: words }]}
      />
    );
  }
  if (result.kind === 'budget')
    return (
      <Blocks
        className="font-sans"
        items={[{ key: 'result', tone: 'none', Icon: Minus, label: BUDGET_STOPPED, title: BUDGET_STOPPED }]}
      />
    );
  // A pipe exits with its last command: exit 0 is no pass for the ones before it.
  if (result.kind === 'piped')
    return (
      <Blocks
        className="font-sans"
        items={[
          {
            key: 'result',
            tone: 'none',
            label: 'exit 0 · piped',
            title: 'exit 0 · piped: the exit code is the last piped command’s',
          },
        ]}
      />
    );
  const ok = result.kind === 'exit' && result.code === 0;
  const words = result.kind === 'exit' ? `exit ${result.code}` : 'failed';
  return (
    <Blocks
      className="font-sans"
      items={[{ key: 'result', tone: ok ? 'success' : 'error', Icon: ok ? Check : X, label: words, title: words }]}
    />
  );
}

/**
 * One tool call: mark, tool name (weight 500), its main argument in `code-sm` on one line,
 * and its approval when a request named it; expands to the full input and output, and while
 * it runs its newest output lines (`tail`; the live step shows them under the row instead). The
 * images its result returned sit under the row, visible without expanding it.
 */
export const ToolRow = memo(function ToolRow({
  item,
  live,
  sessionId,
  approvals,
  className,
  tail = true,
  step = false,
}: {
  item: Item;
  live: boolean;
  sessionId?: string;
  approvals?: Interaction[];
  className?: string;
  tail?: boolean;
  /** The step in progress (the live foot): its mark turns even before the call reports running. */ step?: boolean;
}) {
  const [open, setOpen] = useDisclosure(`tool:${item.agent_id ?? ''}:${item.id}`);
  // The details (code blocks) are mounted on the first open only.
  const [opened, setOpened] = useState(open);
  const toggle = () => {
    setOpened(true);
    setOpen((o) => !o);
  };
  const { item: fullItem, body, attach, retry } = useItemBody(item, open);
  const t = item.tool;
  const { items, anchor: toggleButton, label, copyError } = useToolActions(item, open, toggle, sessionId);
  const status = t?.status ?? 'pending';
  // Display only: a tool still pending/running after the turn ended never reported a result.
  const ended = !live && openCall(status);
  const tone = ended || t?.budget_stopped ? 'ended' : status;
  const { name, arg } = toolLabel(t);
  const word = statusWord(status, ended);
  const images = item.images ?? [];
  const decided = approvals?.filter((ix) => ix.state !== 'pending') ?? [];
  const context = useLazyContextMenu();
  return (
    <div className={cn('group/tool relative', className)} {...context.shell}>
      <div ref={attach} id={`item-${item.id}`} className={cn('rounded-sm', tone === 'failed' && 'text-error')}>
        <div className="flex items-center gap-1">
          <button
            ref={toggleButton}
            type="button"
            aria-expanded={open}
            className={cn(
              rowClass,
              'h-6 w-auto flex-1 rounded-full py-0 pr-8 pl-1.5 font-mono text-code-sm text-muted pointer-coarse:min-h-11 pointer-coarse:pr-11',
              tone === 'running' && 'text-body',
              tone === 'failed' && 'text-error',
            )}
            title={ended ? 'The turn ended before this tool reported a result' : undefined}
            onClick={toggle}
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              <ToolMark tone={step && tone === 'pending' ? 'running' : tone} />
            </span>
            <span className={cn('shrink-0 font-medium', tone !== 'failed' && 'text-body')}>{name}</span>
            {arg && (
              <span className="min-w-0 truncate" title={arg}>
                {arg}
              </span>
            )}
            <span className="sr-only">, {word}</span>
            <span className="min-w-2 flex-1" />
            {decided.length > 0 && <ApprovalMark interactions={decided} />}
            <StepOutcome tool={t} />
          </button>
        </div>
        {t?.edit_event_id && <NativeEdits item={item} />}
        {live && toolProgress(t)}
        {opened && (
          <Collapse open={open} appear>
            <div className="ml-6">
              <BodyNotice body={body} retry={retry} />
              {fullItem && <ToolDetails item={fullItem} />}
              {tail && live && openCall(status) && <LiveOutput lines={t?.tail} className="mb-1" />}
            </div>
          </Collapse>
        )}
      </div>
      {copyError && (
        <p role="alert" className="text-caption text-error">
          {copyError}
        </p>
      )}
      {(images.length > 0 || item.images_note) && (
        <ToolImages item={item} sessionId={sessionId} className="mt-1 mb-1.5 ml-7" />
      )}
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <Button
              size="icon-sm"
              className="absolute top-0 right-0 text-muted opacity-0 transition-opacity group-hover/tool:opacity-100 focus-visible:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Actions for ${label}`}
            />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Content align="end" side="bottom">
          <Menu.Actions items={items} />
        </Menu.Content>
      </Menu.Root>
      {context.menu(<ContextMenu.Actions items={items} />)}
    </div>
  );
});

const EDIT_UNAVAILABLE: Record<string, string> = {
  missing: 'This edit has no recorded native patch.',
  binary: 'A textual diff is unavailable for this binary edit.',
  too_large: 'This recorded diff exceeds the display limit.',
  unsupported: 'The native detail is not a complete supported textual diff.',
};
function NativeEdits({ item }: Readonly<{ item: Item }>) {
  return (
    <div className="ml-6">
      {item.tool!.file_edits?.map((edit, index) => (
        <NativeEdit key={`${item.tool!.edit_event_id}:${index}:${edit.path}`} item={item} edit={edit} />
      ))}
      {item.tool!.file_edits_truncated && (
        <p className="text-caption text-muted">Some committed file edits exceed the metadata limit.</p>
      )}
    </div>
  );
}
function NativeEdit({ item, edit }: Readonly<{ item: Item; edit: NativeFileEdit }>) {
  const event = item.tool!.edit_event_id!;
  const [open, setOpen] = useDisclosure(JSON.stringify(['edit', item.agent_id ?? '', item.id, event, edit.path]));
  const known = edit.diff_status === 'available';
  const { state, visible, retry } = useEditDiff(item, event, edit.path, open && known);
  const label = `${edit.path} ${known ? lineCountsText(edit.additions ?? 0, edit.deletions ?? 0) : 'counts unavailable'}`;
  return (
    <div className="mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(rowClass, 'min-h-6 px-1 py-0 font-mono text-code-sm text-muted pointer-coarse:min-h-11')}
        title={edit.path}
      >
        <ChevronRight className={cn('size-3 shrink-0', open && 'rotate-90')} />
        <span className="min-w-0 flex-1 truncate">{edit.path}</span>
        {known ? (
          <span className="shrink-0">
            <LineCounts additions={edit.additions ?? 0} deletions={edit.deletions ?? 0} />
          </span>
        ) : (
          <span className="shrink-0 font-sans text-meta">counts unavailable</span>
        )}
        <span className="sr-only">{edit.kind} diff</span>
      </button>
      {open && !known && (
        <p role="status" className="p-2 text-caption text-muted">
          {EDIT_UNAVAILABLE[edit.diff_status] ?? 'This edit has no supported recorded diff.'}
        </p>
      )}
      {visible && (
        <div role="region" aria-label={`Diff for ${label}`} className="overflow-x-auto rounded-sm">
          {state?.status === 'loaded' ? (
            state.data.status === 'available' && state.data.patch ? (
              <Suspense
                fallback={
                  <p role="status" className="p-2 text-caption text-muted">
                    Loading the diff viewer…
                  </p>
                }
              >
                <InlinePatch path={edit.path} text={state.data.patch} />
              </Suspense>
            ) : (
              <p role="status" className="p-2 text-caption text-muted">
                {EDIT_UNAVAILABLE[state.data.status] ?? 'This edit has no supported recorded diff.'}
              </p>
            )
          ) : state?.status === 'loading' ? (
            <p role="status" className="p-2 text-caption text-muted">
              Loading the recorded diff…
            </p>
          ) : (
            <p role={state?.status === 'error' ? 'alert' : 'status'} className="p-2 text-caption text-muted">
              {state?.status === 'error' ? state.error : 'The diff is no longer cached.'}{' '}
              <button type="button" onClick={retry} className="underline">
                Retry
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The images a tool's result returned, as thumbnails that open the viewer, and its note on any left out. A lone image without a name takes the image file the call named (a view of `shot.png`). */
function ToolImages({ item, sessionId, className }: Readonly<{ item: Item; sessionId?: string; className?: string }>) {
  const arg = toolLabel(item.tool).arg;
  const file = /\.(?:png|jpe?g|gif|webp)$/i.test(arg)
    ? arg.slice(Math.max(arg.lastIndexOf('/'), arg.lastIndexOf('\\')) + 1)
    : '';
  const images =
    item.images?.length === 1 && !item.images[0].name && file
      ? [{ ...item.images[0], name: file }]
      : (item.images ?? []);
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      {sessionId && <ImageThumbs sessionId={sessionId} images={images} />}
      {item.images_note && <p className="text-caption text-muted">{item.images_note}</p>}
    </div>
  );
}

/**
 * What a folded call produced for the person (DESIGN.md promotion), standing in the answer
 * without the call's row, which is in the turn's activity: a chart, or the
 * images its result returned. Memoised on the call, which a streamed delta elsewhere leaves alone.
 */
const CallProduct = memo(function CallProduct({
  item,
  sessionId,
  className,
}: {
  item: Item;
  sessionId?: string;
  className?: string;
}) {
  return (
    <div data-history-anchor={item.id} className={className}>
      {isChartCall(item) && sessionId ? (
        <Suspense
          fallback={<Skeleton label="Loading the chart…" rows={3} className="rounded-lg bg-raised p-4 shadow-raised" />}
        >
          <ChartCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : isSurfaceCall(item) && sessionId ? (
        <Suspense
          fallback={<Skeleton label="Loading the card…" rows={3} className="rounded-lg bg-raised p-4 shadow-raised" />}
        >
          <SurfaceCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : isPublishCall(item) && sessionId ? (
        <Suspense
          fallback={<Skeleton label="Loading the page…" rows={2} className="rounded-lg bg-raised p-4 shadow-raised" />}
        >
          <ArtifactCard sessionId={sessionId} callId={item.id} />
        </Suspense>
      ) : (
        <ToolImages item={item} sessionId={sessionId} />
      )}
    </div>
  );
});

/**
 * A question the agent asked, from its interaction (any provider) or Copilot's `ask_user`
 * call (input and output, so it reads the same after a reload and a restart). While it
 * waits (the action card below the transcript takes the answer) it shows the text and
 * choices in full. Once settled it is one compact card of at most two lines, the question
 * and what it got ("You chose", "You wrote", "Declined", "Not answered"), that opens onto
 * the full question, every choice with the chosen ones marked and the whole answer.
 */
// `asked` is rebuilt on every transcript render; equal content means nothing to redraw.
export const QuestionBlock = memo(
  function QuestionBlock({ id, asked, className }: { id: string; asked: AskedQuestion; className?: string }) {
    const [, copy] = useCopied();
    const text = asked.questions.map((q) => q.text).join('\n') || 'The agent asked a question.';
    const items: ActionItem[] = [
      { key: 'q', label: 'Copy question', icon: <Copy />, onSelect: () => copy(text) },
      {
        key: 'a',
        label: 'Copy answer',
        icon: <Copy />,
        disabled: !asked.answer,
        onSelect: () => copy(asked.answer ?? ''),
      },
    ];
    const pending = asked.outcome === 'pending';
    const context = useLazyContextMenu();
    return (
      <section
        id={`item-${id}`}
        aria-label="Question"
        className={cn(
          'rounded-md text-ui shadow-raised',
          pending ? 'flex flex-col gap-1.5 bg-raised px-3.5 py-3' : 'bg-tint-well',
          className,
        )}
        {...context.shell}
      >
        {pending ? (
          <>
            <div className="flex items-center gap-1.5 text-caption text-muted">
              <MessageCircleQuestion aria-hidden="true" className="size-3.5 text-faint" />
              <span>Question</span>
              <span aria-hidden="true">·</span>
              <span className="text-attention">Waiting for your answer</span>
            </div>
            <QuestionDetail asked={asked} />
          </>
        ) : (
          <SettledQuestion id={id} asked={asked} />
        )}
        {context.menu(<ContextMenu.Actions items={items} />)}
      </section>
    );
  },
  (a, b) => a.id === b.id && a.className === b.className && JSON.stringify(a.asked) === JSON.stringify(b.asked),
);

/** What a settled question got, in plain words: a marker ("You chose", "You wrote") and the answer, or the outcome alone. */
function settledAnswer(asked: AskedQuestion): { marker?: string; answer: string; tone: string } {
  const answer = asked.answer ?? '';
  switch (asked.outcome) {
    case 'declined':
      return { answer: 'Declined', tone: 'text-muted' };
    case 'cancelled':
      return { answer: asked.form ? 'Dismissed' : 'Cancelled', tone: 'text-muted' };
    case 'failed':
      return { answer: asked.error ? `Failed: ${asked.error}` : 'Failed', tone: 'text-error' };
    case 'answered':
      break;
    default:
      return { answer: 'Not answered', tone: 'text-muted' };
  }
  if (asked.link) return { answer: 'Done', tone: 'text-muted' };
  if (!answer) return { answer: 'Answered', tone: 'text-muted' };
  if (asked.questions.length > 1 || asked.form) return { marker: 'You answered', answer, tone: 'text-ink' };
  // Picked: the answer is chosen labels and nothing else; anything more was typed.
  const choices = asked.questions[0]?.choices ?? [];
  const picked =
    asked.chosen.length > 0 &&
    (asked.chosen.includes(answer) || answer.split(/;\s*|,\s*/).every((p) => choices.includes(p.trim())));
  return picked
    ? { marker: 'You chose', answer: asked.chosen.join(', '), tone: 'text-ink' }
    : { marker: 'You wrote', answer, tone: 'text-ink' };
}

/**
 * A settled question as one compact card (DESIGN.md question block): the question on the
 * first line and the answer on the second, side by side where the card is wide, each
 * truncated with the whole text in its tooltip and in the button's accessible name. The
 * button opens the full question below; the disclosure outlives re-renders and history pages.
 */
/** The most characters a settled question's button name has. */
const NAME_MAX = 80;
/** `text` cut to `max` characters, an ellipsis marking the cut. */
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

function SettledQuestion({ id, asked }: Readonly<{ id: string; asked: AskedQuestion }>) {
  const [open, setOpen] = useDisclosure(`question:${id}`);
  const [opened, setOpened] = useState(open);
  const bodyId = useId();
  const many = asked.questions.length > 1;
  const flat = (s: string) => s.replaceAll(/\s+/g, ' ').trim();
  const question =
    (many ? asked.questions.map((q) => flat(q.text)).join(' · ') : flat(asked.questions[0]?.text ?? '')) ||
    'The agent asked a question.';
  const { marker, answer, tone } = settledAnswer(asked);
  const lead = many ? `${asked.questions.length} questions` : '';
  // The name stays short (at most NAME_MAX): the whole question and answer are in the body it opens.
  const said = clip(`${marker ? `${marker}: ` : ''}${answer}`, NAME_MAX / 2);
  const head = `${lead || 'Question'}: `;
  const short = clip(question, NAME_MAX - head.length - said.length - 2);
  const name = `${head}${short}${/[.?!:…]$/.test(short) ? '' : '.'} ${said}`;
  return (
    <div className="@container">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={opened ? bodyId : undefined}
        aria-label={name}
        className={cn(rowClass, 'px-3 py-1.5 text-[length:inherit] text-[color:inherit] pointer-coarse:min-h-11')}
        onClick={() => {
          setOpened(true);
          setOpen((o) => !o);
        }}
      >
        <MessageCircleQuestion aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
        {open ? (
          <span className="min-w-0 flex-1 text-caption text-muted">{lead || 'Question'}</span>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col @2xl:flex-row @2xl:items-baseline @2xl:gap-3">
            <span className="min-w-0 truncate text-ink" title={question}>
              {lead && <span className="mr-1.5 text-muted">{lead}</span>}
              {question}
            </span>
            <span className="flex min-w-0 items-baseline gap-1.5 @2xl:max-w-1/2 @2xl:shrink-0">
              {marker && <span className="shrink-0 text-caption text-muted">{marker}</span>}
              <span className={cn('min-w-0 truncate', tone)} title={answer}>
                {answer}
              </span>
            </span>
          </span>
        )}
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3 shrink-0 text-faint transition-transform duration-160 ease-app', open && 'rotate-z-90')}
        />
      </button>
      {opened && (
        <Collapse open={open} appear>
          <div id={bodyId} className="flex flex-col gap-1.5 pt-0.5 pr-3.5 pb-3 pl-[2.125rem]">
            <QuestionDetail asked={asked} />
          </div>
        </Collapse>
      )}
    </div>
  );
}

/** Every question in full with its choices (a check on the chosen ones), then what it got once settled. */
function QuestionDetail({ asked }: Readonly<{ asked: AskedQuestion }>) {
  const settled = asked.outcome === 'pending' ? null : settledAnswer(asked);
  return (
    <>
      {asked.questions.length === 0 && <p className="text-body">The agent asked a question.</p>}
      {asked.questions.map((q, k) => (
        <div key={k} className="flex flex-col gap-1">
          {q.header && <span className="text-caption text-muted">{q.header}</span>}
          <Markdown text={q.text} className="text-body" />
          {q.choices.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {q.choices.map((c) => {
                const chosen = asked.chosen.includes(c);
                return (
                  <li key={c} className={cn('flex items-start gap-2', chosen ? 'text-ink' : 'text-muted')}>
                    <span className="mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
                      {chosen ? (
                        <Check aria-hidden="true" className="size-3.5 text-success" strokeWidth={2.5} />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="size-2 rounded-full border-[1.5px] border-current opacity-60"
                        />
                      )}
                    </span>
                    <span className={cn(chosen && 'font-medium')}>{c}</span>
                    {chosen && <span className="sr-only">(chosen)</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
      {settled && <div className="fade-rule mt-0.5" aria-hidden="true" />}
      {settled?.marker && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-caption text-muted">{settled.marker}</span>
          <span className="min-w-0 whitespace-pre-wrap break-words text-ink">{settled.answer}</span>
        </div>
      )}
      {settled && !settled.marker && <p className={cn('text-caption', settled.tone)}>{settled.answer}</p>}
    </>
  );
}

/** One non-user item. Everything from the provider is markdown, rendered without raw HTML, also while it streams. */
export const Turn = memo(function Turn({
  item,
  sessionId,
  planVersion,
  planAvailable,
  streaming,
  endedAt,
  className,
  stamps,
  note,
  ends = false,
  replied,
}: {
  /** A receipt whose summary is the reply above it. */ replied?: boolean;
  /** Drawn as a process note (DESIGN.md process notes). */ note?: boolean;
  /** The reply ends its turn: it holds the turn's sign-off after its last words. */ ends?: boolean;
  item: Item;
  sessionId?: string;
  planVersion?: number;
  planAvailable?: boolean;
  streaming: boolean;
  endedAt?: string;
  /** The reply's receipts, when it ends its turn. */ stamps?: Stamp[];
  className?: string;
}) {
  const signOff = useContext(SignOffSlotRef);
  switch (item.kind) {
    case 'user':
      return <UserBubble item={item} sessionId={sessionId} className={className} />;
    case 'assistant':
    case 'notice':
      if (item.kind === 'notice' && item.plan)
        return (
          <PlanNotice
            item={item}
            sessionId={sessionId}
            planVersion={planVersion}
            draftAvailable={planAvailable}
            className={className}
          />
        );
      if (item.clipped) return <ClippedMessage item={item} streaming={streaming} className={className} />;
      if (item.kind === 'notice' && UAM_NOTES.test(item.text ?? ''))
        return <UamNotes text={item.text ?? ''} className={className} />;
      if (item.kind === 'notice' && RESUME_WARNING.test(item.text ?? ''))
        return <ResumeWarning text={item.text ?? ''} className={className} />;
      return item.kind === 'assistant'
        ? assistantMessage({
            item,
            text: item.text ?? '',
            sessionId: ends ? sessionId : undefined,
            streaming,
            className,
            stamps,
            note,
            signOff: ends ? signOff : undefined,
          })
        : noticeRow({ item, text: item.text ?? '', className, replied });
    case 'reasoning':
      return <Thinking item={item} streaming={streaming} endedAt={endedAt} className={className} />;
    case 'tool':
      return <ToolRow item={item} live={false} sessionId={sessionId} />;
    default:
      return null;
  }
});

const THINKING_KEY = 'uam.thinking:';

export { duration };

/**
 * A reasoning item: one 24px row, a quiet ring and "Thinking…" while it streams and "Thought for
 * 12s" once the next item's timestamp is known, which opens the text (`muted`, behind a
 * hairline rule) on click with a height collapse. Nothing of the text shows while it is
 * closed, so streaming never resizes the row. The choice is remembered per item for the
 * browser session.
 */
/** The row's word: "Thinking…" while it streams, the time it took once known, else just that it thought. */
function thinkingLabel(streaming: boolean, took: string | null | undefined): string {
  if (streaming) return 'Thinking…';
  return took ? `Thought for ${took}` : 'Thought';
}

export function Thinking({
  item,
  streaming,
  endedAt,
  className,
}: Readonly<{ item: Item; streaming: boolean; endedAt?: string; className?: string }>) {
  const key = THINKING_KEY + (item.agent_id ? `${item.agent_id}:` : '') + item.id;
  const [expanded, setExpanded] = useState(() => {
    try {
      return sessionStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const { item: fullItem, body, attach, retry } = useItemBody(item, expanded);
  const text = fullItem?.text ?? '';
  const took = !streaming && endedAt ? duration(item.time, endedAt) : null;
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    sessionStorage.setItem(key, next ? '1' : '0');
  };
  return (
    <div ref={attach} className={cn('flex flex-col text-ui text-muted', className)}>
      <button
        type="button"
        aria-expanded={expanded}
        className="flex h-6 w-fit items-center gap-1.5 rounded-sm pr-1 text-left transition-colors duration-100 hover:text-body pointer-coarse:min-h-11"
        onClick={toggle}
      >
        {streaming ? (
          <span aria-hidden="true" className="mx-0.75 size-1.5 shrink-0 rounded-full bg-accent" />
        ) : (
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0 text-faint transition-transform duration-160 ease-app',
              expanded && 'rotate-z-90',
            )}
          />
        )}
        <span className="tabular-nums">{thinkingLabel(streaming, took)}</span>
      </button>
      <Collapse open={expanded}>
        {/* A closed thought is not read, so it has no body on its way to tell of. */}
        {expanded && <BodyNotice body={body} retry={retry} />}
        {fullItem && (
          <Copyable
            text={text}
            label="Copy thinking"
            className="mt-1 pr-6 pl-3 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:fade-rule-y before:content-['']"
          >
            <Markdown text={text} className="md-quiet" streaming={streaming} />
          </Copyable>
        )}
      </Collapse>
    </div>
  );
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
    <div className="flex flex-col gap-4">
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
