import { memo, useContext, useState, type ReactNode } from 'react';
import type { Interaction, Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import { plainWords, proseOnly } from '../../lib/richMarkdown';
import { sameData, sameProps, type SameRules } from '../../lib/sameProps';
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
import { SubagentLinkContext } from '../common';
import { GitLabItemsContext } from '../GitLabStrip';
import { SubagentTag } from '../Subagents';
import { Turn, UserBubble } from './messages';
import { Early, earlyEnd } from './earlyEnd';
import { askedBy, isNews, threadNews, type Began } from './news';
import { QuestionBlock } from './question';
import {
  contained,
  gitLabCallsFor,
  sameEntries,
  sameList,
  thoughtEnds,
  turnChangeFor,
  type RenderContext,
  type ReplyActions,
  type ReplyEnd,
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
 * The texts that fold, so that nothing moves for a reader who is further up (`hold`): a text that stood in the
 * conversation stays there, and a folded one stays folded, until the end of the conversation is in view again.
 */
function useSteady(texts: Item[], folds: ReadonlySet<Item>, hold: boolean): Item[] {
  const read = (was?: ReadonlyMap<string, boolean>) =>
    new Map(texts.map((t) => [t.id, was?.get(t.id) ?? folds.has(t)]));
  const [steady, setSteady] = useState(() => read());
  const next = read(hold ? steady : undefined);
  if (next.size !== steady.size || [...next].some(([id, is]) => steady.get(id) !== is)) setSteady(next);
  return texts.filter((t) => next.get(t.id));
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

/** One turn of a block: what a message started, with what the provider went on with on its own after it. */
export interface BlockTurn {
  /** Its message's id, "start" before any. */
  key: string;
  /** Its message's id, also while that is on an earlier page. */
  prompt?: string;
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
  /** Texts before that one that answered too: the turn was over, and the provider went on by itself later. */
  answers: Item[];
  /** What began the turn, when the owner did not. */
  began?: Began;
  spawned: Subagent[];
  calls?: number;
}

interface Shared {
  agentId?: string;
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

/** UAM tried the turn before again: how that ended is told by this one. */
const isRetry = (turn: BlockTurn | undefined) =>
  !!turn?.began && 'uam' in turn.began && turn.began.uam[0].kind === 'retry';
/** What the provider said of a failure. */
const isError = (item: Item) => item.kind === 'notice' && !!item.text?.startsWith('Error: ');

/** The texts of a turn that go into its details, and whether it only answers another Thread. */
function foldsOf(turn: BlockTurn, { agentId, peers }: Shared, runs: boolean, ending?: TurnEnding) {
  const { entries, timing, began, final } = turn;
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
    // The owner wrote in it too, so its answer is also for them.
    entries.every(({ item }) => item?.kind !== 'user' || isNews(item, peers, began));
  if (answers) return { texts, folds: texts, answers };
  const done = goesOn ? entries.filter(({ item }) => item && Date.parse(item.time) < turn.liveSince) : entries;
  const folds = [...progressNotes(entries, final), ...(over && (goesOn || final) ? remarks(done, final) : [])];
  return { texts, folds: folds.filter((text) => !turn.answers.includes(text)), answers };
}

/** What stands only in the details of a turn: news, always, and the texts that fold. */
function stepsOf(
  turn: BlockTurn,
  { agentId, peers, sessionId, replyActions, approvals, subagentOf }: Shared,
  folded: Item[],
  retried: boolean,
): StepContext {
  const news = agentId
    ? []
    : turn.entries.flatMap(({ item }) =>
        item && (isNews(item, peers, turn.began) || (retried && isError(item))) ? [item] : [],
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
 * else the sum of all, by name, and with those that a turn's record counts but its calls do not name.
 */
function filesOf(turns: { turn: BlockTurn; edits?: TurnChange }[]): { edits?: TurnChange; changed: TurnTiming | null } {
  const changers = turns.flatMap(({ turn, edits }) => {
    const changes = turn.end?.timing?.changes;
    const captured = changes?.status === 'available' && changes.files ? changes : undefined;
    return edits || captured ? [{ edits, captured, timing: turn.end?.timing }] : [];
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

const SAME_TURN: SameRules<BlockTurn> = {
  entries: sameEntries,
  answers: sameList,
  began: sameData,
  // Rebuilt with every history page (the identity index grows); only this reply's subagents and their tones draw here.
  spawned: sameList,
};
const sameTurn = (a: BlockTurn, b: BlockTurn) => sameProps(a, b, SAME_TURN);
const samePeers = (turns: BlockTurn[]) => (x: Shared['peers'], y: Shared['peers']) =>
  turns.every((t) => t.entries.every(({ item }) => item?.kind !== 'user' || x?.get(item.id) === y?.get(item.id)));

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
    const entries = caption ? turn.entries.slice(0, -1) : turn.entries;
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
    const { agentId, sessionId, approvals, peers } = shared;
    const gitlab = useContext(GitLabItemsContext);
    const last = turns.at(-1)!;
    const folds = turns.map((turn) => foldsOf(turn, shared, runs && turn === last, turn === last ? ending : undefined));
    const steady = new Set(
      useSteady(
        folds.flatMap((f) => f.texts),
        new Set(folds.flatMap((f) => f.folds)),
        hold,
      ),
    );
    const views = turns.map((turn, i) => {
      const { entries, lastReply, end, final, spawned } = turn;
      const folded = folds[i].texts.filter((text) => steady.has(text));
      const retried = isRetry(turns[i + 1]);
      const steps = stepsOf(turn, shared, folded, retried);
      /** It answered another Thread, and none of its texts stand in the conversation. */
      const exchange = folds[i].answers && folded.length === folds[i].texts.length;
      const working = runs && turn === last;
      const changed = changedFiles(entries, scratch);
      return {
        turn,
        folded,
        retried,
        steps,
        exchange,
        summary: summarizeTurn(entries, {
          live: turn.live,
          liveSince: turn.liveSince,
          streamingId: turn.streamingId,
          approvals,
          scratch,
          // The answer itself is no remark.
          notes: exchange && lastReply ? new Set([...steps.notes!].filter((item) => item !== lastReply)) : steps.notes,
          subagentOf: shared.subagentOf,
        }),
        edits:
          changedLine && changed.length > 0
            ? turnChangeFor(
                lastReply ?? entries[0].item,
                changed,
                latest && turn === last,
                onOpenChanges,
                editCounts(entries, scratch),
              )
            : undefined,
        caption:
          !exchange &&
          !!sessionId &&
          !agentId &&
          !!lastReply &&
          lastReply.id === final &&
          (!turn.timing || turn.timing.state === 'completed') &&
          visualCaption(entries, lastReply),
        // The GitLab items the turn touched, once it is over, when the Thread's project is a signed-in GitLab one.
        gitlab:
          gitlab && !agentId && !turn.open && lastReply && end
            ? gitLabCallsFor(
                lastReply,
                entries.flatMap((e) => e.item ?? []),
                gitlab.origin,
              )
            : undefined,
        // A turn that left subagents at work is not done: the agent goes on when they end.
        noReply: !agentId && !turn.open && !lastReply && !final && !spawned.some((s) => s.status === 'running'),
        working,
        early: working ? undefined : earlyEnd(turn.timing, turn === last ? ending : undefined),
      };
    });
    /** What the head of one turn is told: the block's, when it has no other turn. */
    const headOf = ({ turn, steps, early, summary, edits, caption, gitlab, noReply }: (typeof views)[number]) => ({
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
      edits,
      gitlab,
    });
    const several = turns.length + away.length > 1;
    const view = views.at(-1)!;
    const answered =
      views.every((v) => v.exchange) &&
      !views.some((v) => v.turn.entries.some((entry) => promoted(entry, v.steps, ownsProduct)));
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
          {...filesOf(views)}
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
