import { Fragment, useMemo, type ReactNode, type RefObject } from 'react';
import { Notice, Welcome } from '@nodaic/chat';
import { Code, Link } from '@nodaic/ui';
import { MessageSquareText, ShieldX } from 'lucide-react';
import { useApi } from '../../ApiContext';
import { LIVE, newRequestId, readOnly, type Item, type Project, type SessionDetail, type Subagent } from '../../api';
import { UNKNOWN_FAILURE_SENTENCE } from '../../lib/failureWords';
import { WAITING, waitingWhy } from '../../lib/tasks';
import { rerunRequest } from '../../lib/transcript';
import { isRealUserTurn } from '../../lib/turnState';
import type { Fill } from '../Composer';
import { HandoffCard, InterruptedCard } from '../Handoff';
import { HistoryStatus } from '../HistoryStatus';
import { QuoteBar } from '../QuoteBar';
import { RewindHold } from '../Rewind';
import { Transcript } from '../Transcript';
import { PlainConversation, Told } from '../Undrawn';
import { Contained, VisualBoundary } from '../VisualBoundary';
import { interruptedText, Note, TranscriptSkeleton } from '../common';
import { LivePlace, SaysLive, liveNow, useLiveDock, type LiveDock } from '../transcript/liveLine';
import type { Fault } from '../../lib/undrawn';
import type { TurnEnding } from '../../lib/transcript/turns';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import type { ThreadPanelControl } from './useThreadPanel';
import { useOwnMessagesRail } from './OwnMessagesRail';
import type { useOwnQuestion } from './useOwnQuestion';
import type { useStopCause } from './useStopCause';
import type { TaskHistory } from './useTaskHistory';
import { lazyAgain } from '../../lib/lazyAgain';

const SubagentView = lazyAgain(() => import('../SubagentView').then((m) => ({ default: m.SubagentView })));

/**
 * Why the owner's messages cannot be edited now; '' when they can. Edit stays on every message of theirs and says
 * this instead of leaving. The service checks each of these again before it rewinds anything.
 */
function editBlocked(
  session: SessionDetail,
  { live, answering, connected }: { live: boolean; answering: boolean; connected: boolean },
): string {
  if (!session.capabilities.rewind) return 'This conversation cannot be rewound, so its messages cannot be edited.';
  if (readOnly(session)) return 'This thread is read-only. Reopen it to edit a message.';
  if (!connected) return 'Edit when UAM is connected again.';
  if (session.rewind) return 'Edit when the rewind is settled.';
  if (answering || session.pending) return 'Answer the waiting request first.';
  if (live) return 'Edit when this turn ends, or stop it.';
  if (session.subagents_running)
    return `Edit when ${session.subagents_running === 1 ? '1 subagent finishes' : `${session.subagents_running} subagents finish`}, or stop ${session.subagents_running === 1 ? 'it' : 'them'}.`;
  if (session.background_tasks_running) return 'Edit when the background work finishes, or stop it.';
  if (session.queued) return 'Edit when the waiting messages are sent, or clear them.';
  if (session.budget?.reached)
    return 'The budget is reached. Raise or remove it on the tab Usage of the thread details to edit.';
  if (!session.open) return 'The conversation is closed. Send a message to open it, then edit.';
  return '';
}

/** An empty Thread's next step: the bar above names the Thread and its Project already. */
function NewTaskIntro() {
  // In the upper part of the page, where the menus of the message field do not cover it.
  return <Welcome mark={false} title="What should the agent do?" className="mt-[14dvh] mb-auto" />;
}

interface TaskConversationProps {
  session: SessionDetail;
  /** The subagent shown in the Thread's place, over its conversation, which keeps its place beneath. */
  viewed: Subagent | undefined;
  scrollerRef: RefObject<HTMLElement | null>;
  history: TaskHistory;
  historyLoading: boolean;
  historyGeneration: number;
  snapshotSeq: number;
  liveItems: Item[];
  rerunOf?: string;
  forkSourceLive?: boolean;
  active: boolean;
  connected: boolean;
  live: boolean;
  working: boolean;
  turnOver: boolean;
  compacting: boolean;
  noGit: Project['no_git'];
  answering: boolean;
  control: ThreadPanelControl;
  /** What the owner started on one of their messages: Rewind, Branch or Edit. */
  question: ReturnType<typeof useOwnQuestion>;
  stopCause: ReturnType<typeof useStopCause>;
  /** Puts the start of a reply in the composer: why the owner denied the request that ended the turn, or a quote. */
  onExplain: (text: string, how?: Fill['how']) => void;
  /** The composer asks for a secret: no quote goes there. */
  secretAsked: boolean;
  /** The conversation cannot be drawn, and shows its plain text: TaskDock says so. */
  onFault: (fault: Fault | null) => void;
  /** What stands below the conversation (TaskDock). */
  dock: ReactNode;
  /** Where the dock shows the live line. */
  /** Where the live line goes: to the message field (LivePlace). */
  liveDock: LiveDock;
}

/** The conversation, and the bar at selected text. */
export function TaskConversation(props: Readonly<TaskConversationProps>) {
  const { session, viewed, scrollerRef, answering, question, secretAsked, onExplain } = props;
  // Where text selected in a reply can go (QuoteBar): the message box, and the open conversation as a side question.
  const canQuote =
    !viewed && session.stage !== 'archived' && !secretAsked && (!question.own || question.own.kind === 'edit');
  const canAskAside =
    canQuote && !readOnly(session) && !!session.capabilities.aside && session.open && !answering && !question.own;
  return (
    // 8px below the bar before the conversation clips, so scrolled content never runs into the header.
    <div className="relative mt-2 flex min-h-0 flex-1 flex-col [@container_(height<20rem)]:mt-0">
      <Messages {...props} />
      <QuoteBar
        view={scrollerRef}
        onQuote={canQuote ? (text) => onExplain(text, 'quote') : undefined}
        onAside={canAskAside ? (text) => onExplain(text, 'aside') : undefined}
      />
    </div>
  );
}

function Messages({
  session,
  viewed,
  scrollerRef,
  history,
  historyLoading,
  historyGeneration,
  snapshotSeq,
  liveItems,
  rerunOf,
  forkSourceLive,
  active,
  connected,
  live,
  working,
  turnOver,
  compacting,
  noGit,
  answering,
  control: { openTurnChanges, openChanges },
  question,
  stopCause: { cutCall, why, failureDetail, transcriptItems },
  onExplain,
  onFault,
  dock,
  liveDock,
}: Readonly<TaskConversationProps>) {
  const api = useApi();
  const rail = useOwnMessagesRail(session, history.jumpToMessage);
  const actions = useTaskActions();
  const loadCall = (itemId: string) => api.itemBody(session.id, itemId, '').then((body) => body.item);
  // A compaction between two turns is no turn's step: its own live line closes the conversation.
  const last = session.turn_timings?.at(-1);
  const compactingAlone =
    compacting &&
    !session.history_after &&
    (!working ||
      (!!last?.ended_at &&
        !liveItems.some((item) => isRealUserTurn(item) && !(Date.parse(item.time) < Date.parse(last.ended_at!)))));
  // A new worktree's setup runs before its first turn: its live line stands alone too, over the message that waits.
  const settingUp = !!session.setup_started_at && !session.history_after;
  const running = working && !turnOver && !settingUp && !session.history_after;
  // Subagents that outlive the turn run on without one: their live line closes the conversation until the last one ends.
  const agentsAlone =
    !LIVE.includes(session.state) && session.subagents.some((s) => s.status === 'running') && !session.history_after;
  // While the reader is in older pages, the running turn is not among them: its live line still says what it does.
  const olderShown = working && !turnOver && !!session.history_after;
  const alone = compactingAlone || settingUp || agentsAlone || olderShown;
  const step = running || alone ? liveNow(session, compacting) : null;
  // Under a subagent's view the live line of the message field is the subagent's.
  const covered = useLiveDock();
  const place = viewed ? covered : liveDock;
  // A failure or a restart is said once: on the last turn's end line, with its cause and what to do, the provider's
  // own words in that turn's details. A cut call keeps its card, which says it and offers to run it again.
  const failed = session.state === 'failed';
  const interrupted = session.state === 'interrupted' && !cutCall;
  const retry = failed ? session.retry : undefined;
  // A due retry that waits for a place says why, where it said when.
  const waits = !!retry && !!session.waiting?.retry;
  const sentence = failed
    ? retry
      ? `${why?.cause ?? 'Stopped with an error'}.${waits ? ` ${WAITING}: ${waitingWhy(session.waiting!)}.` : ''}`
      : (why?.sentence ?? UNKNOWN_FAILURE_SENTENCE)
    : interrupted
      ? interruptedText(session)
      : '';
  const ending = useMemo<TurnEnding | undefined>(
    () =>
      failed
        ? {
            word: retry ? 'Retrying' : 'Failed',
            sentence,
            retry: waits ? undefined : retry,
            detail: failureDetail || undefined,
          }
        : interrupted
          ? { word: 'Interrupted', sentence }
          : undefined,
    [failed, interrupted, sentence, failureDetail, retry, waits],
  );

  const canRewind =
    session.capabilities.rewind && session.open && !readOnly(session) && !session.rewind && active && connected;
  const isQuiet =
    !live && !session.pending && !session.queued && !session.subagents_running && !session.background_tasks_running;
  const isStart = !session.history_before;
  const start = parts(
    historyLoading && <TranscriptSkeleton label="Loading recorded history…" />,
    !historyLoading && (session.history === 'loading' || session.history === 'unavailable') && (
      <HistoryStatus key={`${session.history}:${session.history_reason}`} session={session} />
    ),
    // Only at the true start of what the service holds; above it, the conversation still loads more.
    isStart && session.routine_id && <Note>Started by a routine.</Note>,
    isStart && session.rerun_of && (
      <Note>
        Runs again the last message of{' '}
        {rerunOf ? (
          <Link tone="neutral" quiet className="font-medium" onClick={() => actions.select(session.rerun_of!)}>
            {rerunOf}
          </Link>
        ) : (
          'another thread'
        )}
        , to compare.
      </Note>
    ),
    isStart && session.fork_of && (
      <Note>
        Branched from{' '}
        {forkSourceLive ? (
          <Link tone="neutral" quiet className="font-medium" onClick={() => actions.select(session.fork_of!)}>
            the source thread
          </Link>
        ) : (
          'the source thread'
        )}
        . Both threads use the same project and current files.
      </Note>
    ),
    isStart && session.history_truncated && (
      <Note>Earlier history was truncated; only the most recent part is shown.</Note>
    ),
    session.items.length === 0 && session.state === 'idle' && !readOnly(session) && !historyLoading && <NewTaskIntro />,
  );
  const runAgain =
    !readOnly(session) && !viewed && cutCall
      ? async () => api.prompt(session.id, await rerunRequest(cutCall, loadCall), newRequestId(), 'send')
      : undefined;
  const end = parts(
    session.rewind && <RewindHold session={session} />,
    question.error && (
      <Note tone="error" role="alert">
        {question.error}
      </Note>
    ),
    session.denied && session.state === 'completed' && !session.history_after && !viewed && (
      <DeniedLine denied={session.denied} onExplain={onExplain} />
    ),
    cutCall && !session.history_after && (
      <InterruptedCard
        lead={interruptedText(session)}
        call={cutCall}
        onRunAgain={runAgain}
        onAskAgain={runAgain}
        blocked={
          session.budget?.reached
            ? 'The budget is reached; raise it on the tab Usage of the thread details to run it again.'
            : ''
        }
      />
    ),
    session.handoff && !live && !session.history_after && (
      <HandoffCard
        session={session}
        items={liveItems}
        onContinue={actions.continueFrom ? (text) => actions.continueFrom?.(session.project_id, text) : undefined}
      />
    ),
  );

  return (
    <LivePlace value={place}>
      <SaysLive now={step} />
      <VisualBoundary
        resetKey={session.id}
        fallback={(fault) => (
          <>
            <Told fault={fault} onFault={onFault} />
            <PlainConversation items={transcriptItems} />
            {dock}
          </>
        )}
      >
        <Transcript
          control={history.conversation}
          scroller={scrollerRef}
          label="Conversation"
          memory={session.id}
          sessionId={session.id}
          planVersion={session.plan_version}
          planPath={session.plan_path}
          planAvailable={session.open}
          items={transcriptItems}
          identityItems={session.history_index}
          liveItems={liveItems}
          turnTimings={session.turn_timings}
          steeredPeers={session.steered_peers}
          childThreads={session.child_threads}
          forkWakes={session.fork_wakes}
          interactions={history.visibleInteractions}
          subagents={session.subagents}
          liveCard={!session.history_after}
          live={live && !session.history_after}
          working={running}
          connected={connected}
          workdir={session.workdir}
          ending={ending}
          onOpenChanges={openTurnChanges}
          onOpenThreadChanges={noGit ? undefined : openChanges}
          readersActive={active && connected}
          readerGeneration={`${session.epoch}:${snapshotSeq}:${historyGeneration}`}
          changedLine={!noGit}
          onBranch={session.capabilities.fork && active && connected && isQuiet ? question.branch : undefined}
          onRewind={canRewind && isQuiet ? question.rewind : undefined}
          onEdit={question.edit}
          cut={question.cut}
          editBlocked={editBlocked(session, { live, answering, connected: active && connected })}
          older={history.older}
          newer={history.newer}
          start={start}
          end={end}
          dock={dock}
          over={
            // No boundary of its own: it would cover the thread with nothing until the code of the view is here.
            viewed && (
              <LivePlace value={liveDock}>
                <Contained what="This subagent" of={viewed.id}>
                  <SubagentView session={session} subagent={viewed} />
                </Contained>
              </LivePlace>
            )
          }
          onAtEndChange={history.onAtEndChange}
          onLatest={history.scrollToBottom}
          rail={historyLoading ? undefined : rail}
          seeking={history.seeking ? 'Loading earlier messages…' : undefined}
        />
      </VisualBoundary>
    </LivePlace>
  );
}

/** The parts before or after the messages, below one another; undefined when there is none. */
function parts(...all: ReactNode[]): ReactNode {
  const there = all.filter(Boolean);
  return there.length ? (
    <div className="flex flex-col gap-4">
      {all.map((part, i) => (part ? <Fragment key={i}>{part}</Fragment> : null))}
    </div>
  ) : undefined;
}

/**
 * The turn the owner's Deny ended, with no reply after it: what was denied, and a way to say why that puts the start
 * of the reply in the composer. The agent gets nothing until the owner sends it.
 */
function DeniedLine({ denied, onExplain }: Readonly<{ denied: string; onExplain?: (text: string) => void }>) {
  const fence = denied.includes('`') ? '``' : '`';
  return (
    <Notice
      icon={<ShieldX aria-hidden="true" />}
      actions={
        onExplain && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onExplain(`I denied ${fence}${denied}${fence} because `)}
          >
            <MessageSquareText aria-hidden="true" />
            Tell the agent why
          </Button>
        )
      }
    >
      Stopped: you denied <Code>{denied}</Code>
    </Notice>
  );
}
