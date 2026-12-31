// What a turn of a block shows and what its head tells of it, as data: made one time for each turn, and again only when the
// turn or what it is told changes.
import type { Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import type { GitLabOrigin } from '../gitlabRefs.ts';
import { changedFiles, editCounts, promoted, summarizeTurn } from './activity.ts';
import type { Block } from './conversation.ts';
import { foldsOf, isError, kept, madeGood, type BlockTurn } from './folds.ts';
import { isNews } from './news.ts';
import { callProduct } from './tools.ts';
import {
  earlyEnd,
  gitLabCallsFor,
  turnChangeFor,
  type ReplyActions,
  type StepContext,
  type TurnChange,
} from './turns.ts';

/** Whether a call's product stands in the answer in its own card (`CallProduct`). */
export const ownsProduct = (item: Item) => callProduct(item) === 'chart' || callProduct(item) === 'artifact';

/** What all turns of a conversation are told. */
export interface Shared {
  agentId?: string;
  /** What has its place on a card or a line of its own (`CardedThreads`). */
  carded: ReadonlySet<string>;
  sessionId: string;
  planVersion?: number;
  planAvailable?: boolean;
  approvals: Map<string, Interaction[]>;
  peers?: ReadonlyMap<string, TurnPeer>;
  replyActions: ReplyActions;
  subagentOf: (item: Item) => Subagent | undefined;
  scratch?: (path: string) => boolean;
  /** Whether a turn tells of the files that its calls named. */
  changedLine: boolean;
  onOpenChanges?: (turn: { files: string[]; latest: boolean }) => void;
}

/** What stands only in the details of a turn: news, always, and the texts that fold. */
export function stepsOf(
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
export function filesOf(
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
export const viewOf = kept(
  (
    told: Shared &
      Pick<Block, 'latest' | 'ending'> & {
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

export type TurnView = ReturnType<typeof viewOf>;

/** What folds in a block, by name: what stands in the conversation can hold still for a reader who is further up. */
export function blockFolds(block: Block, { sessionId, agentId }: Pick<Shared, 'sessionId' | 'agentId'>) {
  const { turns, runs, ending } = block;
  const last = turns.at(-1);
  const folds = turns.map((turn) =>
    foldsOf({ turn, sessionId, agentId, runs: runs && turn === last, ending: turn === last ? ending : undefined }),
  );
  const names = new Map(
    turns.flatMap((turn, i): [string, boolean][] => [
      ...folds[i].texts.map((text): [string, boolean] => [text.id, folds[i].folds.includes(text)]),
      [`caption ${turn.lastReply?.id}`, folds[i].caption],
      [`failure ${turn.key}`, madeGood(turns, i, ending)],
    ]),
  );
  return { folds, names };
}

/** The turns of a block as the conversation and their heads read them. `folded`: what folds, by its name in `blockFolds`. */
export function blockViews(
  { turns, runs, latest, ending }: Block,
  shared: Shared,
  { folds }: ReturnType<typeof blockFolds>,
  folded: ReadonlyMap<string, boolean>,
  origin?: GitLabOrigin,
): TurnView[] {
  const last = turns.at(-1);
  return turns.map((turn, i) => {
    const texts = folds[i].texts.filter((text) => folded.get(text.id));
    return viewOf({
      ...shared,
      turn,
      folded: texts,
      /** It answered another Thread, and none of its texts stand in the conversation. */
      exchange: folds[i].answers && texts.length === folds[i].texts.length,
      caption: !!folded.get(`caption ${turn.lastReply?.id}`),
      retried: !!folded.get(`failure ${turn.key}`),
      working: runs && turn === last,
      latest: latest && turn === last,
      ending: turn === last ? ending : undefined,
      origin,
    });
  });
}

/** Whether the block has a line of its own at its end. */
export const hasHead = ({ turns, away, runs, ending }: Block, view: TurnView) => {
  const last = turns.at(-1)!;
  return (
    turns.length + away.length > 1 ||
    runs ||
    last.showEnd ||
    view.summary.count > 0 ||
    last.spawned.length > 0 ||
    !!last.end ||
    !!view.edits ||
    view.noReply ||
    !!ending
  );
};
