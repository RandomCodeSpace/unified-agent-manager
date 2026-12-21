import { memo, useContext, type ReactNode } from 'react';
import type { Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import type { Stamp } from '../../lib/receipts';
import { proseOnly } from '../../lib/richMarkdown';
import { namedSubagent, type IdentityTone } from '../../lib/subagents';
import {
  ASK_TOOL,
  askedOn,
  callProduct,
  changedFiles,
  editCounts,
  promoted,
  questionOf,
  summarizeTurn,
  type Entry,
} from '../../lib/transcript';
import { SubagentLinkContext, Summary } from '../common';
import { GitLabItemsContext } from '../GitLabStrip';
import { SubagentTag } from '../Subagents';
import { TurnTodoCard } from '../Todos';
import { Turn, UserBubble } from './messages';
import { QuestionBlock } from './question';
import {
  contained,
  gitLabCallsFor,
  sameEntries,
  sameList,
  sameTones,
  stampsFor,
  thoughtEnds,
  turnChangeFor,
  type RenderContext,
  type ReplyActions,
  type ReplyEnd,
} from './shared';
import { CallProduct, ToolRow, ownsProduct } from './tools';
import { TurnHead, TurnShell } from './turnHead';
import { SpecHookCommandsContext } from '../spec/useSpec';
import { turnHooks } from '../../lib/specHooks';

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

/** Each reply's verdict, kept while its text is unchanged: the parse runs once per reply. */
const proseOf = new WeakMap<Item, { text: string; prose: boolean }>();
/** Whether a main-agent reply held whole is prose alone (`proseOnly`). */
function isNote(item: Item): boolean {
  if (item.kind !== 'assistant' || item.agent_id || item.clipped || !item.text) return false;
  let held = proseOf.get(item);
  if (held?.text !== item.text) proseOf.set(item, (held = { text: item.text, prose: proseOnly(item.text) }));
  return held.prose;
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

/** A run of process notes: 4px apart on a fading rail, 10px from the head above and the reply below. */
const NOTES =
  "relative mt-0.5 -mb-0.5 flex flex-col gap-1 pl-3 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:fade-rule-y before:content-['']";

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
  replyTo?: string,
): ReactNode[] {
  const out: ReactNode[] = [];
  // Process notes (DESIGN.md process notes): an ended turn's replies before the one that ends it, when they are prose alone,
  // read quieter on one rail, each run of them together. Only an ended turn has any, so nothing changes size while it streams.
  let notes: ReactNode[] = [];
  let firstNote = '';
  const push = (node: ReactNode) => {
    if (notes.length)
      out.push(
        <details key={`notes-${firstNote}`} data-notes="" className="text-caption text-muted">
          <Summary>{notes.length === 1 ? 'Progress update' : notes.length + ' progress updates'}</Summary>
          <div className={NOTES}>{notes}</div>
        </details>,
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
          <QuestionBlock
            id={ix.id}
            asked={questionOf(undefined, ix, ctx.live)!}
            agentId={ix.agent_id}
            className={ctx.arrival(ix.id)}
          />,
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
      if (replyTo && item.id === final && item.kind === 'assistant') {
        push(
          contained(
            item,
            <details className="text-caption text-muted">
              <Summary>Reply to {replyTo}</Summary>
              <Turn item={item} sessionId={ctx.sessionId} streaming={false} stamps={ctx.receipts?.get(item.id)} ends />
            </details>,
          ),
        );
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
      // A question answered with images alone keeps its question row above them.
      const question = item.tool?.name === ASK_TOOL ? askedOn(item, ctx.approvals, ctx.live) : null;
      push(
        contained(
          item,
          question && question.outcome !== 'pending' ? (
            <>
              <QuestionBlock id={item.id} asked={question} className={ctx.arrival(item.id)} />
              {node}
            </>
          ) : (
            node
          ),
        ),
      );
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

export interface SettledTurnProps {
  id: string;
  entries: Entry[];
  agentId?: string;
  sessionId: string;
  planVersion?: number;
  planAvailable?: boolean;
  timing?: TurnTiming;
  /** The timing the turn's todo card reads its kept list from (`todoTimingForTurn`). */
  todoTiming?: TurnTiming;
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
  /** The notices uam delivered as the turn began, logged just before its message: records for the reply's receipts. */
  delivered?: Item[];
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
export const SettledTurn = memo(
  function SettledTurn({
    id,
    entries,
    agentId,
    sessionId,
    planVersion,
    planAvailable,
    timing,
    todoTiming,
    open,
    runs,
    showEnd,
    live,
    streamingId,
    replyKey,
    lastReply,
    delivered,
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
    // Spec Kit's hook blocks leave the replies for the timeline (Settings → SDD); the raw items are unchanged.
    const registered = useContext(SpecHookCommandsContext);
    const hooks = registered ? turnHooks(entries, registered) : null;
    const shown = hooks?.entries ?? entries;
    const items = entries.flatMap((e) => (e.item ? [e.item] : []));
    const receipts = new Map<string, Stamp[]>();
    let refs: Item[] | undefined;
    // The turn's last reply, once the turn is over, gets its receipts from the turn's calls (the main agent's, held here),
    // and the GitLab items the turn touched, when the Thread's project is a signed-in GitLab one.
    if (!agentId && !open && lastReply && end) {
      if (lastReply.text) receipts.set(lastReply.id, stampsFor(lastReply, items, delivered));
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
      ...(hooks && { specHooks: hooks.hooks }),
    };
    // One status row heads the turn and keeps its slot while it runs, so "Took 12s" lands there
    // at the end and streamed content lands below it: nothing on screen moves at either moment.
    // Compact: the head row carries the turn's counts and opens its timeline; only promoted
    // entries stand in the answer, and a steer bubble sits in the turn at its place.
    const summary = summarizeTurn(entries, {
      live,
      streamingId,
      approvals,
      scratch,
      ...(hooks && { hooks: [...hooks.hooks.byItem.values()].flat().length }),
    });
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
    const caption =
      !!sessionId &&
      !agentId &&
      !!lastReply &&
      lastReply.id === final &&
      (!timing || timing.state === 'completed') &&
      visualCaption(entries, lastReply);
    // Only a successful turn started by a peer sends its final reply back.
    // A steer into the owner's turn must never hide the owner's answer.
    const replyTo =
      !agentId &&
      timing?.state === 'completed' &&
      timing.peer &&
      !timing.peer.reply &&
      !entries.some(({ item }) => item?.kind === 'user' && !peers?.has(item.id))
        ? timing.peer.from_name || 'another thread'
        : undefined;
    const body = renderCompact(caption ? shown.slice(0, -1) : shown, ctx, product, ownsProduct, final, replyTo);
    // The turn's todo card stands under the message that started it: live while it works, one line once it ended.
    if (!agentId && timing)
      body.splice(
        entries[0]?.item?.kind === 'user' ? 1 : 0,
        0,
        // Keyed by the timing it reads, so a list opened from an earlier part of the turn is never shown under the later counts.
        <TurnTodoCard key={`turn-todo-${todoTiming?.id ?? ''}`} timing={timing} last={todoTiming} working={runs} />,
      );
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
              caption={caption}
              end={end}
              edits={edits}
              gitlab={refs}
            />
          ) : null
        }
      >
        <SubagentLinkContext.Provider value={subagentLinker(spawned)}>{body}</SubagentLinkContext.Provider>
      </TurnShell>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof SettledTurnProps)[]).every((key) => {
      if (key === 'entries') return sameEntries(a.entries, b.entries);
      // Rebuilt with every history page (the identity index grows); only this reply's subagents and their tones draw here.
      if (key === 'spawned') return sameList(a.spawned, b.spawned);
      if (key === 'delivered') return sameList(a.delivered ?? [], b.delivered ?? []);
      if (key === 'tones') return sameTones(a.tones, b.tones, b.spawned);
      return Object.is(a[key], b[key]);
    }),
);
