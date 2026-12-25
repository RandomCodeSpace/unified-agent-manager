import { memo, useContext, type ReactNode } from 'react';
import type { Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import { sameProps } from '../../lib/sameProps';
import { namedSubagent } from '../../lib/subagents';
import {
  ASK_TOOL,
  askedOn,
  callProduct,
  changedFiles,
  editCounts,
  itemLive,
  promoted,
  questionOf,
  summarizeTurn,
  type Entry,
} from '../../lib/transcript';
import type { GitLabOrigin } from '../../lib/gitlabRefs';
import { SubagentLinkContext } from '../common';
import { GitLabItemsContext } from '../GitLabStrip';
import { SubagentTag } from '../Subagents';
import { foldsOf, isError, kept, madeGood, samePeers, sameTurn, useSteady, type BlockTurn } from './folds';
import { Turn, UserBubble } from './messages';
import { Early, earlyEnd } from './earlyEnd';
import { isNews, threadNews } from './news';
import { QuestionBlock } from './question';
import {
  contained,
  gitLabCallsFor,
  sameList,
  thoughtEnds,
  turnChangeFor,
  type RenderContext,
  type ReplyActions,
  type StepContext,
  type TurnChange,
  type TurnEnding,
} from './shared';
import { CallProduct, ToolRow, ownsProduct } from './tools';
import { TurnHead, TurnShell } from './turnHead';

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
  for (const entry of entries) {
    // A pending request is the action card under the transcript; it is not drawn twice.
    if (entry.interaction?.state === 'pending' || !promoted(entry, ctx, own)) continue;
    if (entry.interaction) {
      const ix = entry.interaction;
      out.push(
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
      out.push(contained(item, <UserBubble item={item} sessionId={ctx.sessionId} className={ctx.arrival(item.id)} />));
      continue;
    }
    if (item.kind !== 'tool') {
      out.push(
        contained(
          item,
          <Turn
            item={item}
            sessionId={ctx.sessionId}
            planVersion={ctx.planVersion}
            planAvailable={ctx.planAvailable}
            streaming={item.id === ctx.streamingId && !!item.partial}
            endedAt={ctx.thoughtEnd.get(item.id)}
            ends={item.id === final}
            replied={!!item.completion?.summary && entries.some((e) => e.item?.id === `completion-reply:${item.id}`)}
            className={ctx.arrival(item.id)}
          />,
        ),
      );
      continue;
    }
    const live = itemLive(item, ctx);
    const node = special(item);
    if (node) {
      // A question answered with images alone keeps its question row above them.
      const question = item.tool?.name === ASK_TOOL ? askedOn(item, ctx.approvals, live) : null;
      out.push(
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
    const asked = askedOn(item, ctx.approvals, live);
    if (asked && asked.outcome !== 'pending')
      out.push(contained(item, <QuestionBlock id={item.id} asked={asked} className={ctx.arrival(item.id)} />));
    else
      out.push(
        contained(
          item,
          <ToolRow
            item={item}
            live={live}
            sessionId={ctx.sessionId}
            approvals={ctx.approvals.get(item.id)}
            className={ctx.arrival(item.id)}
          />,
        ),
      );
  }
  return out;
}

interface Shared {
  agentId?: string;
  /** What has its place on a card or a line of its own (`CardedThreads`). */
  carded: ReadonlySet<string>;
  sessionId: string;
  planVersion?: number;
  planAvailable?: boolean;
  approvals: Map<string, Interaction[]>;
  peers?: ReadonlyMap<string, TurnPeer>;
  arrival: (id: string) => string;
  replyActions: ReplyActions;
  subagentOf: (item: Item) => Subagent | undefined;
}

export interface SettledTurnProps extends Shared {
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
  scratch?: (path: string) => boolean;
  changedLine: boolean;
  onOpenChanges?: (turn: { files: string[]; latest: boolean }) => void;
  /** How the Thread's last turn ended early, when it did. */
  ending?: TurnEnding;
}

/** What stands only in the details of a turn: news, always, and the texts that fold. */
function stepsOf(
  turn: BlockTurn,
  { agentId, peers, carded, sessionId, replyActions, approvals, subagentOf }: Shared,
  folded: Item[],
  retried: boolean,
): StepContext {
  const news = agentId
    ? []
    : turn.entries.flatMap(({ item }) =>
        item && (isNews(item, peers, turn.began, carded) || (retried && isError(item))) ? [item] : [],
      );
  return {
    notes: new Set([...news, ...folded]),
    began: turn.began,
    peers,
    agent: !!agentId,
    replyActions,
    sessionId,
    live: turn.live,
    liveSince: turn.liveSince,
    streamingId: turn.streamingId,
    approvals,
    subagentOf,
  };
}

/**
 * The files that the turns of a block changed: those of the one turn that changed some, with its own record of them,
 * else the sum of all, by name, and with those that a turn's record counts but its calls do not name. Of the turns
 * `away` on other pages only the records are here.
 */
function filesOf(
  turns: { turn: BlockTurn; edits?: TurnChange }[],
  away: TurnTiming[],
): { edits?: TurnChange; changed: TurnTiming | null } {
  const all: { timing?: TurnTiming; edits?: TurnChange }[] = [
    ...away.map((timing) => ({ timing })),
    ...turns.map(({ turn, edits }) => ({ timing: turn.record?.own, edits })),
  ];
  const changers = all.flatMap(({ timing, edits }) => {
    const changes = timing?.changes;
    const captured = changes?.status === 'available' && changes.files ? changes : undefined;
    return edits || captured ? [{ edits, captured, timing }] : [];
  });
  if (changers.length < 2) return { edits: changers[0]?.edits, changed: changers[0]?.timing ?? null };
  const files = [...new Set(changers.flatMap((c) => c.edits?.files ?? []))];
  const unnamed = changers.reduce(
    (n, c) => n + Math.max(0, (c.captured?.files ?? 0) - (c.edits?.files.length ?? 0)),
    0,
  );
  const counts = changers.map((c) => c.captured ?? c.edits?.counts);
  const sum = (key: 'additions' | 'deletions') => counts.reduce((n, c) => n + (c?.[key] ?? 0), 0);
  return {
    edits: {
      files,
      count: files.length + unnamed,
      counts: counts.every(Boolean) ? { additions: sum('additions'), deletions: sum('deletions') } : null,
      latest: changers.some((c) => c.edits?.latest),
      onOpen: files.length ? changers.find((c) => c.edits?.onOpen)?.edits?.onOpen : undefined,
    },
    changed: null,
  };
}

/** One turn of a block, as its part of the conversation and its head read it. */
const viewOf = kept(
  (
    told: Shared &
      Pick<SettledTurnProps, 'scratch' | 'changedLine' | 'onOpenChanges' | 'latest' | 'ending'> & {
        turn: BlockTurn;
        folded: Item[];
        exchange: boolean;
        caption: boolean;
        retried: boolean;
        working: boolean;
        /** The Thread's project, when it is a signed-in GitLab one. */ origin?: GitLabOrigin;
      },
  ) => {
    const { turn, folded, exchange, caption, retried, working, agentId, scratch, origin } = told;
    const { entries, lastReply, end, final, spawned } = turn;
    const steps = stepsOf(turn, told, folded, retried);
    const changed = changedFiles(entries, scratch);
    return {
      turn,
      folded,
      exchange,
      caption,
      retried,
      steps,
      summary: summarizeTurn(entries, {
        live: turn.live,
        liveSince: turn.liveSince,
        streamingId: turn.streamingId,
        approvals: told.approvals,
        scratch,
        // The answer itself is no remark.
        notes: exchange && lastReply ? new Set([...steps.notes!].filter((item) => item !== lastReply)) : steps.notes,
        subagentOf: told.subagentOf,
      }),
      edits:
        told.changedLine && changed.length > 0
          ? turnChangeFor(
              lastReply ?? entries[0].item,
              changed,
              told.latest,
              told.onOpenChanges,
              editCounts(entries, scratch),
            )
          : undefined,
      // The GitLab items the turn touched, once it is over.
      gitlab:
        origin && !agentId && !turn.open && lastReply && end
          ? gitLabCallsFor(
              lastReply,
              entries.flatMap((e) => e.item ?? []),
              origin,
            )
          : undefined,
      // A turn that left subagents at work is not done: the agent goes on when they end.
      noReply: !agentId && !turn.open && !lastReply && !final && !spawned.some((s) => s.status === 'running'),
      working,
      early: working ? undefined : earlyEnd(turn.timing, told.ending),
      /** Something of it stands in the conversation. */
      stands: entries.some((entry) => promoted(entry, steps, ownsProduct)),
    };
  },
);

/** What of a turn stands in the conversation. Nothing, when all of it is news or the answer to another Thread. */
const TurnBody = memo(
  function TurnBody({
    turn,
    folded,
    caption,
    retried,
    early,
    ...shared
  }: Readonly<
    Shared & {
      turn: BlockTurn;
      folded: Item[];
      /** Its last text only names the visual before it. */ caption: boolean;
      retried: boolean;
      /** It ended early, and another turn came after it. */ early?: TurnEnding['word'];
    }
  >) {
    const { sessionId, arrival } = shared;
    const items = turn.entries.flatMap((e) => e.item ?? []);
    const ctx: RenderContext = {
      ...stepsOf(turn, shared, folded, retried),
      planVersion: shared.planVersion,
      planAvailable: shared.planAvailable,
      thoughtEnd: thoughtEnds(items),
      arrival,
    };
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
    const entries = caption ? turn.entries.filter(({ item }) => item !== turn.lastReply) : turn.entries;
    return (
      <div data-turn-part={turn.key} className="flex flex-col gap-3 empty:hidden">
        <SubagentLinkContext.Provider value={subagentLinker(turn.spawned)}>
          {renderCompact(entries, ctx, product, ownsProduct, turn.final)}
        </SubagentLinkContext.Provider>
        {early && (
          <p className="text-caption">
            <Early early={{ word: early }} />
          </p>
        )}
      </div>
    );
  },
  (a, b) => sameProps(a, b, { turn: sameTurn, folded: sameList, peers: samePeers([a.turn]) }),
);

/**
 * A block: what a message of the owner started, and the turns that other agents or UAM started before the owner's next
 * one. What of each turn stands in the conversation, then one head for all of them. It draws again only when its entries
 * or what it is told changes, so while a reply streams the blocks that ended hold and only the open one draws.
 */
export const SettledTurn = memo(
  function SettledTurn({
    id,
    turns,
    away,
    timing,
    runs,
    latest,
    subagentsEnded,
    hold,
    scratch,
    changedLine,
    onOpenChanges,
    ending,
    ...shared
  }: Readonly<SettledTurnProps>) {
    const { agentId, sessionId, peers } = shared;
    const gitlab = useContext(GitLabItemsContext);
    const last = turns.at(-1)!;
    const folds = turns.map((turn) =>
      foldsOf({
        turn,
        sessionId,
        agentId,
        runs: runs && turn === last,
        ending: turn === last ? ending : undefined,
      }),
    );
    const steady = useSteady(
      new Map(
        turns.flatMap((turn, i): [string, boolean][] => [
          ...folds[i].texts.map((text): [string, boolean] => [text.id, folds[i].folds.includes(text)]),
          [`caption ${turn.lastReply?.id}`, folds[i].caption],
          [`failure ${turn.key}`, madeGood(turns, i, ending)],
        ]),
      ),
      hold,
    );
    const views = turns.map((turn, i) => {
      const folded = folds[i].texts.filter((text) => steady.get(text.id));
      return viewOf({
        ...shared,
        turn,
        folded,
        /** It answered another Thread, and none of its texts stand in the conversation. */
        exchange: folds[i].answers && folded.length === folds[i].texts.length,
        caption: !!steady.get(`caption ${turn.lastReply?.id}`),
        retried: !!steady.get(`failure ${turn.key}`),
        working: runs && turn === last,
        latest: latest && turn === last,
        ending: turn === last ? ending : undefined,
        scratch,
        changedLine,
        onOpenChanges,
        origin: gitlab?.origin,
      });
    });
    /** What the head of one turn is told: the block's, when it has no other turn. */
    const headOf = ({ turn, steps, early, summary, edits, caption, gitlab, noReply }: ReturnType<typeof viewOf>) => ({
      early,
      agentId,
      at: turn.timing?.ended_at ?? turn.end?.at,
      summary,
      entries: turn.entries,
      ctx: steps,
      subagents: turn.spawned,
      calls: turn.calls,
      replyKey: turn.key,
      reply: turn.end ? turn.lastReply : undefined,
      noReply,
      caption,
      end: turn.end,
      changed: turn.record?.own,
      edits,
      gitlab,
    });
    const several = turns.length + away.length > 1;
    const view = views.at(-1)!;
    const answered = views.every((v) => v.exchange && !v.stands);
    const threads = agentId || runs ? [] : threadNews(turns, away, peers);
    let head: ReactNode = null;
    if (several) {
      // The line's copy and menu are for the last reply that stands above it.
      const said = views.filter((v) => v.turn.end && !v.exchange).at(-1) ?? view;
      const of = headOf(said);
      head = (
        <TurnHead
          {...of}
          id={id}
          working={runs}
          timing={timing}
          at={view.turn.timing?.ended_at ?? view.turn.end?.at}
          entries={turns.flatMap((t) => t.entries)}
          early={view.early}
          noReply={view.noReply && views.every((v) => !v.turn.lastReply && !v.turn.final)}
          caption={false}
          {...filesOf(views, away)}
          subagents={turns.flatMap((t) => t.spawned)}
          ending={ending}
          answered={answered}
          threads={threads}
          subagentsEnded={subagentsEnded}
          replies={turns.flatMap((t) => (t.end && t.lastReply?.text ? [t.lastReply.id] : []))}
          away={away.length}
        >
          {views.map((v) => (
            <TurnHead
              key={v.turn.key}
              {...headOf(v)}
              // The cause is in the block's line and in its details.
              early={v.early && { word: v.early.word }}
              inner
              id={v.turn.key}
              working={false}
              timing={v.working ? undefined : v.turn.timing}
            />
          ))}
        </TurnHead>
      );
    } else if (
      runs ||
      last.showEnd ||
      view.summary.count > 0 ||
      last.spawned.length > 0 ||
      last.end ||
      view.edits ||
      view.noReply ||
      ending
    )
      head = (
        <TurnHead
          {...headOf(view)}
          id={id}
          working={runs}
          timing={timing}
          ending={ending}
          answered={answered}
          threads={threads}
          subagentsEnded={subagentsEnded}
        />
      );
    return (
      <TurnShell replyKey={turns[0].key} live={last.live || runs} head={head}>
        {views.map(({ turn, folded, caption, retried }) => (
          <TurnBody
            key={turn.key}
            {...shared}
            turn={turn}
            folded={folded}
            caption={caption}
            retried={retried}
            early={turn !== last && !retried ? earlyEnd(turn.timing)?.word : undefined}
          />
        ))}
      </TurnShell>
    );
  },
  (a, b) =>
    sameProps(a, b, {
      turns: (x, y) => x.length === y.length && x.every((turn, i) => sameTurn(turn, y[i])),
      away: sameList,
      peers: samePeers(a.turns),
    }),
);
