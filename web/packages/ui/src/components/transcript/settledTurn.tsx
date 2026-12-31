import { Fragment, memo, useContext, useState, type ReactNode } from 'react';
import type { Item, Subagent } from '../../api';
import { sameData, sameProps } from '../../lib/sameProps';
import { namedSubagent } from '../../lib/subagents';
import { ASK_TOOL, askedOn, callProduct, itemLive, promoted, questionOf, type Entry } from '../../lib/transcript';
import type { Block } from '../../lib/transcript/conversation';
import { samePeers, sameTurn, type BlockTurn } from '../../lib/transcript/folds';
import { threadNews } from '../../lib/transcript/news';
import { earlyEnd, sameList, thoughtEnds, type TurnEnding } from '../../lib/transcript/turns';
import {
  blockFolds,
  blockViews,
  filesOf,
  hasHead,
  ownsProduct,
  stepsOf,
  type Shared,
  type TurnView,
} from '../../lib/transcript/views';
import { SubagentLinkContext } from '../common';
import { GitLabItemsContext } from '../GitLabStrip';
import { SubagentTag } from '../Subagents';
import { CutLine } from './cutLine';
import { Early } from './earlyEnd';
import { Turn, UserBubble } from './messages';
import { QuestionBlock } from './question';
import { contained, type RenderContext } from './shared';
import { ToolRow } from './toolStep';
import { CallProduct } from './tools';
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
        contained(ix, <QuestionBlock id={ix.id} asked={questionOf(undefined, ix, ctx.live)!} agentId={ix.agent_id} />),
      );
      continue;
    }
    const item = entry.item;
    if (item.kind === 'user') {
      out.push(contained(item, <UserBubble item={item} sessionId={ctx.sessionId} />));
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
              <QuestionBlock id={item.id} asked={question} />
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
    if (asked && asked.outcome !== 'pending') out.push(contained(item, <QuestionBlock id={item.id} asked={asked} />));
    else
      out.push(
        contained(
          item,
          <ToolRow item={item} live={live} sessionId={ctx.sessionId} approvals={ctx.approvals.get(item.id)} />,
        ),
      );
  }
  return out;
}

/**
 * What folds, by name, so that nothing moves for a reader who is further up (`hold`): what stood in the conversation
 * stays there, and what was folded stays folded, until the end of the conversation is in view again.
 */
function useSteady(folds: ReadonlyMap<string, boolean>, hold: boolean): ReadonlyMap<string, boolean> {
  const [steady, setSteady] = useState(folds);
  const next = hold ? new Map([...folds].map(([name, is]) => [name, steady.get(name) ?? is])) : folds;
  if (next.size !== steady.size || [...next].some(([name, is]) => steady.get(name) !== is)) setSteady(next);
  return next;
}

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
    const { sessionId } = shared;
    const items = turn.entries.flatMap((e) => e.item ?? []);
    const ctx: RenderContext = {
      ...stepsOf(turn, shared, folded, retried),
      planVersion: shared.planVersion,
      planAvailable: shared.planAvailable,
      thoughtEnd: thoughtEnds(items),
    };
    // What a call produced for the person stands in the answer while the call folds like any
    // other: a chart or the images its result returned.
    const product = (item: Item) =>
      callProduct(item) ? (
        <CallProduct key={`${item.agent_id ?? 'main'}:${item.id}`} item={item} sessionId={sessionId} />
      ) : null;
    const entries = caption ? turn.entries.filter(({ item }) => item !== turn.lastReply) : turn.entries;
    return (
      <div data-turn-part={turn.key} className="flex flex-col gap-3 empty:hidden">
        <SubagentLinkContext.Provider value={subagentLinker(turn.spawned)}>
          {renderCompact(entries, ctx, product, ownsProduct, turn.final)}
        </SubagentLinkContext.Provider>
        {early && <Early early={{ word: early }} />}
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
    ending,
    cut,
    ...shared
  }: Readonly<
    Shared & Block & { /** The turn from which a rewind would take all away. */ cut?: { at: string; last: boolean } }
  >) {
    const { agentId, peers } = shared;
    const gitlab = useContext(GitLabItemsContext);
    const block: Block = { id, turns, away, timing, runs, latest, subagentsEnded, hold, ending };
    const last = turns.at(-1)!;
    const folds = blockFolds(block, shared);
    const views = blockViews(block, shared, folds, useSteady(folds.names, hold), gitlab?.origin);
    /** What the head of one turn is told: the block's, when it has no other turn. */
    const headOf = ({ turn, steps, early, hasSteps, edits, caption, gitlab, noReply }: TurnView) => ({
      early,
      agentId,
      at: turn.timing?.ended_at ?? turn.end?.at,
      hasSteps,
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
    } else if (hasHead(block, view))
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
          <Fragment key={turn.key}>
            {turn.key === cut?.at && <CutLine last={cut.last} />}
            <TurnBody
              {...shared}
              turn={turn}
              folded={folded}
              caption={caption}
              retried={retried}
              early={turn !== last && !retried ? earlyEnd(turn.timing)?.word : undefined}
            />
          </Fragment>
        ))}
      </TurnShell>
    );
  },
  (a, b) =>
    sameProps(a, b, {
      turns: (x, y) => x.length === y.length && x.every((turn, i) => sameTurn(turn, y[i])),
      away: sameList,
      peers: samePeers(a.turns),
      cut: sameData,
    }),
);
