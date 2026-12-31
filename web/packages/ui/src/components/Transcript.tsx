import { memo, useMemo, useState } from 'react';
import type { Interaction, Item } from '../api';
import { duration } from '../lib/transcript';
import { conversationParts, type Conversation, type Part } from '../lib/transcript/conversation';
import { thoughtEnds, type BranchReply } from '../lib/transcript/turns';
import { SessionContext, WorkdirContext } from './common';
import { useSubagentReplies } from './Subagents';
import { CutLine, PaleRest, turnAt } from './transcript/cutLine';
import { Thinking, Turn, UserBubble } from './transcript/messages';
import { QuestionBlock } from './transcript/question';
import { SettledTurn } from './transcript/settledTurn';
import { CardedThreads, StartedThreads, contained } from './transcript/shared';
import { ToolRow } from './transcript/toolStep';
import { ToolDetails } from './transcript/tools';
import { TurnStatus } from './transcript/turnHead';

export { duration, thoughtEnds, ToolDetails, ToolRow, QuestionBlock, Turn, Thinking };

interface Props extends Omit<Conversation, 'replies'> {
  /** The Task, for the attachment routes. */
  sessionId: string;
  planVersion?: number;
  planAvailable?: boolean;
  /** Provider id used to resolve subagent model names. */
  provider: string;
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
  /** The message that a rewind would take away with all after it; '' for none. */
  cut?: string;
}

/**
 * A turn is one group: 14px (the log's gap) from the owner's message to the reply, 34px from a turn's end to the next
 * message. The next turn's first row takes the difference.
 */
const TURN_START = 'not-first:mt-5';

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
  onOpenChanges,
  onOpenThreadChanges,
  readersActive = true,
  readerGeneration = '',
  changedLine = true,
  onBranch,
  onRewind,
  onEdit,
  editBlocked = '',
  cut = '',
  agentId,
  turnTimings,
  working,
  workdir,
  ...given
}: Readonly<Props>) {
  // Which reply spawned which subagent comes from the identity index (the Task's `SubagentScope`), never from the window.
  const replies = useSubagentReplies();
  const [partsOf] = useState(conversationParts);
  const { parts, running, approvals, peers, carded, started, subagentOf, scratch } = partsOf({
    ...given,
    agentId,
    turnTimings,
    working,
    workdir,
    replies,
  });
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
  // At the message, or at the block that has its turn: that one draws the line itself when the turn is not its first.
  const cutAt = cut
    ? parts.findIndex((part) =>
        part.kind === 'message' ? part.item.id === cut : part.kind === 'block' && turnAt(part.block.turns, cut) >= 0,
      )
    : -1;
  const cutPart = parts[cutAt];
  const cutInside = cutPart?.kind === 'block' && turnAt(cutPart.block.turns, cut) > 0;
  const cutLast = !!given.liveCard && !parts.slice(cutAt + 1).some((part) => part.kind === 'message');
  const draw = (part: Part) => {
    if (part.kind === 'message')
      return contained(
        part.item,
        <UserBubble
          item={part.item}
          sessionId={sessionId}
          className={TURN_START}
          asideTurn={part.asideTurn}
          onEdit={agentId ? undefined : onEdit}
          editBlocked={editBlocked}
        />,
      );
    if (part.kind === 'empty')
      return part.runs ? (
        <TurnStatus key={part.key} working timing={part.timing} main />
      ) : (
        <TurnStatus key={part.key} timing={part.timing} empty={part.empty} ending={part.ending} />
      );
    return (
      <SettledTurn
        key={`turn-${part.block.id}`}
        {...part.block}
        agentId={agentId}
        carded={carded}
        sessionId={sessionId}
        planVersion={planVersion}
        planAvailable={planAvailable}
        approvals={approvals}
        peers={agentId ? undefined : peers}
        replyActions={replyActions}
        subagentOf={subagentOf}
        scratch={scratch}
        changedLine={changedLine}
        onOpenChanges={onOpenChanges}
        cut={cutInside && part === cutPart ? { at: cut, last: cutLast } : undefined}
      />
    );
  };
  const drawn = parts.map(draw);
  if (cutAt >= 0)
    if (cutInside) drawn.splice(cutAt + 1, 0, <PaleRest key="cut" />);
    else drawn.splice(cutAt, 0, <CutLine key="cut" last={cutLast} />);
  return (
    <SessionContext.Provider value={sessionId}>
      <WorkdirContext.Provider value={workdir}>
        <CardedThreads.Provider value={carded}>
          <StartedThreads.Provider value={started}>{drawn}</StartedThreads.Provider>
        </CardedThreads.Provider>
        {agentId && working && !running && (
          <TurnStatus working timing={turnTimings?.at(-1)?.state === 'working' ? turnTimings.at(-1) : undefined} />
        )}
      </WorkdirContext.Provider>
    </SessionContext.Provider>
  );
});

/** A subagent's own transcript in the Conversation pane: the same rows, blocks, bubbles and sizes as a Thread's, with its own requests. */
export function AgentItems({
  sessionId,
  workdir,
  provider,
  agentId,
  items,
  identityItems = items,
  interactions,
  live,
}: Readonly<{
  sessionId: string;
  workdir: string;
  provider: string;
  agentId: string;
  items: Item[];
  identityItems?: Item[];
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
        interactions={interactions}
        subagents={[]}
        live={live}
        working={live}
      />
    </div>
  );
}
