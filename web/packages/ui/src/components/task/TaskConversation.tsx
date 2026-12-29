import { Suspense, useMemo, useState, type RefObject } from 'react';
import { MessageSquareText, ShieldX } from 'lucide-react';
import { useApi } from '../../ApiContext';
import {
  LIVE,
  newRequestId,
  readOnly,
  type Interaction,
  type Item,
  type Project,
  type SessionDetail,
  type SessionSummary,
  type Subagent,
} from '../../api';
import { cn } from '../../lib/cn';
import { UNKNOWN_FAILURE_SENTENCE } from '../../lib/failure';
import { WAITING, waitingWhy } from '../../lib/tasks';
import { rerunRequest } from '../../lib/transcript';
import { isRealUserTurn } from '../../lib/turnState';
import { type HistoryRequest } from '../../state';
import type { Fill } from '../Composer';
import { HandoffCard, InterruptedCard } from '../Handoff';
import { HistoryAnchor } from '../HistoryAnchor';
import { InteractionCard } from '../Interactions';
import { HistoryStatus } from '../PreviousSessions';
import { QuoteBar } from '../QuoteBar';
import { RewindHold, RewindPanel } from '../Rewind';
import { Transcript } from '../Transcript';
import { Contained } from '../VisualBoundary';
import { interruptedText, Loading, Note, Spinner, TranscriptSkeleton } from '../common';
import { LiveLine, LiveNowContext, liveNow, sameLiveNow, type LiveNow } from '../transcript/liveLine';
import type { TurnEnding } from '../transcript/shared';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import type { TaskPanels } from './TaskSidePanels';
import { RailSlot } from './railSlot';
import type { useBranchAndRewind } from './useBranchAndRewind';
import type { useEditResend } from './useEditResend';
import type { useRequestCards } from './useRequestCards';
import type { useStopCause } from './useStopCause';
import type { TaskHistory } from './useTaskHistory';
import { lazyAgain } from '../../lib/lazyAgain';

const ForkPicker = lazyAgain(() => import('../Fork').then((m) => ({ default: m.ForkPicker })));
const SubagentView = lazyAgain(() => import('../SubagentView').then((m) => ({ default: m.SubagentView })));
/** Whether the last input was a key press, not a pointer: the conversation marks focus only when the keyboard brought it there. */
let keyed = false;
/** Whether that key press was Tab: only Tab's focus is revealed, as other keys' focus lands where its code chose. */
let tabbed = false;
if (typeof document !== 'undefined') {
  const options = { capture: true, passive: true };
  document.addEventListener(
    'keydown',
    (e) => {
      keyed = true;
      tabbed = e.key === 'Tab';
    },
    options,
  );
  document.addEventListener('pointerdown', () => (keyed = tabbed = false), options);
}

/**
 * Tab moves focus in DOM order, so the next control can sit in a row far outside the view: scroll the conversation the
 * least that shows it, clear of the foot's scroll padding. Only the conversation scrolls, as scrollIntoView would also
 * slide the app's clipped ancestors.
 */
function reveal(view: HTMLElement, el: Element) {
  const box = view.getBoundingClientRect();
  const { top, bottom } = el.getBoundingClientRect();
  const foot = Number.parseFloat(getComputedStyle(view).scrollPaddingBottom) || 0;
  if (top < box.top) view.scrollTop += top - box.top;
  else if (bottom > box.bottom - foot) view.scrollTop += Math.min(bottom - box.bottom + foot, top - box.top);
}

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
  if (session.budget?.reached) return 'The budget is reached. Raise or remove it in Tools → Usage to edit.';
  if (!session.open) return 'The conversation is closed. Send a message to open it, then edit.';
  return '';
}

/** An empty Thread's next step: the bar above names the Thread and its Project already. */
export function NewTaskIntro() {
  return (
    <div className="flex flex-col items-center gap-1 py-10 text-center animate-rise">
      <p className="text-title text-ink">What should the agent do?</p>
    </div>
  );
}

interface TaskConversationProps {
  session: SessionDetail;
  /** The subagent shown in the Thread's place, over its conversation, which keeps its place beneath. */
  viewed: Subagent | undefined;
  scrollerRef: RefObject<HTMLElement | null>;
  history: TaskHistory;
  historyLoading: boolean;
  historyRequest: HistoryRequest | null;
  historyGeneration: number;
  historyItemSeq: Record<string, number>;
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
  panels: TaskPanels;
  branching: ReturnType<typeof useBranchAndRewind>;
  editResend: ReturnType<typeof useEditResend>;
  requests: ReturnType<typeof useRequestCards>;
  stopCause: ReturnType<typeof useStopCause>;
  onSessionUpdate: (s: SessionSummary) => void;
  onInteractionUpdate: (sessionId: string, i: Interaction) => void;
  /** Puts the start of a reply in the composer: why the owner denied the request that ended the turn, or a quote. */
  onExplain: (text: string, how?: Fill['how']) => void;
  /** The composer asks for a secret: no quote goes there. */
  secretAsked: boolean;
}

/** The conversation with what lies over it: the rail of the owner's messages, a subagent's view, the bar at selected text. */
export function TaskConversation(props: Readonly<TaskConversationProps>) {
  const { session, viewed, scrollerRef, history, historyLoading, answering, editResend, secretAsked, onExplain } =
    props;
  // Where text selected in a reply can go (QuoteBar): the message box, and the open conversation as a side question.
  const canQuote = !viewed && session.stage !== 'archived' && !secretAsked;
  const canAskAside =
    canQuote && !readOnly(session) && !!session.capabilities.aside && session.open && !answering && !editResend.editing;
  return (
    // 8px below the bar before the conversation clips, so scrolled content never runs into the header.
    <div className="relative mt-2 flex min-h-0 flex-1 flex-col">
      {viewed && (
        <Suspense fallback={null}>
          <SubagentView session={session} subagent={viewed} />
        </Suspense>
      )}
      {!viewed && !historyLoading && (
        <RailSlot
          session={session}
          items={history.visibleItems}
          view={scrollerRef}
          log={history.log}
          atEnd={!history.jump}
          onGo={history.jumpToMessage}
        />
      )}
      <Conversation {...props} />
      <QuoteBar
        view={scrollerRef}
        onQuote={canQuote ? (text) => onExplain(text, 'quote') : undefined}
        onAside={canAskAside ? (text) => onExplain(text, 'aside') : undefined}
      />
    </div>
  );
}

function Conversation({
  session,
  viewed,
  scrollerRef,
  history: {
    log: logRef,
    jump,
    toward,
    scrollHandlers,
    seeking,
    windowReset,
    visibleStart,
    visibleItems,
    knownIds,
    visibleInteractions,
  },
  historyLoading,
  historyRequest,
  historyGeneration,
  historyItemSeq,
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
  panels: { onConversationPointerDown, onConversationClick, openTurnChanges, openChanges },
  branching: { fork, chooseFork, closeFork, rewindAt, chooseRewind, closeRewind },
  editResend: { chooseEdit, editError },
  requests: { cards, carded, removeCard },
  stopCause: { cutCall, why, failureDetail, transcriptItems },
  onSessionUpdate,
  onInteractionUpdate,
  onExplain,
}: Readonly<TaskConversationProps>) {
  const api = useApi();
  const actions = useTaskActions();
  const newer = historyRequest?.direction === 'newer' ? historyRequest : null;
  const older = newer ? null : historyRequest;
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
  const alone = compactingAlone || settingUp || agentsAlone;
  const step = useLiveStep(running || alone ? liveNow(session, compacting) : null);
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
            alert: !retry,
          }
        : interrupted
          ? { word: 'Interrupted', sentence }
          : undefined,
    [failed, interrupted, sentence, failureDetail, retry, waits],
  );

  return (
    /* Its scroll padding clears the dock's 40px overlap, so a row focused near the foot scrolls out from under the composer's fade. Its opaque canvas lets Chrome composite the scroll at 1x (LCD text) instead of repainting every frame. */
    /* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- A labelled scroll region must accept keyboard scrolling, including paging at its upper edge. */
    <section
      aria-label="Conversation"
      inert={!!viewed}
      /* A click then PageUp or Home makes Chrome match :focus-visible, so the mark follows how focus arrived: a 1px inset line, only from the keyboard. */
      className="min-h-0 flex-1 scroll-pb-12 bg-canvas overflow-x-hidden overflow-y-auto overscroll-contain will-change-scroll [contain:size_layout_style] focus-visible:not-data-keyed:outline-none data-keyed:outline-1 data-keyed:-outline-offset-1 data-keyed:outline-faint dark:data-keyed:outline-hairline-strong"
      ref={scrollerRef}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
      tabIndex={0}
      onPointerDownCapture={(e) => {
        toward(null);
        onConversationPointerDown(e);
      }}
      onClickCapture={onConversationClick}
      onFocus={(e) => {
        e.currentTarget.toggleAttribute('data-keyed', keyed && e.target === e.currentTarget);
        // Tab only: a click focuses what is already in view.
        if (tabbed && e.target !== e.currentTarget) reveal(e.currentTarget, e.target);
      }}
      onBlur={(e) => e.target === e.currentTarget && e.currentTarget.removeAttribute('data-keyed')}
      {...scrollHandlers}
    >
      {/* The foot's extra padding is the dock's overlap plus a gap, so the last row can still scroll clear of the composer. */}
      {seeking && (
        <div className="sticky top-0 h-0 px-3 sm:px-4 md:px-6">
          <Loading label="Loading earlier messages…" className="pt-4" />
        </div>
      )}
      {historyLoading && <TranscriptSkeleton label="Loading recorded history…" />}
      <div
        ref={logRef}
        className={cn(
          'transcript @container flex w-full flex-col gap-4 px-3 pt-4 pb-16 sm:px-4 md:px-6',
          seeking && 'invisible',
        )}
        role="log"
        aria-live="off"
        aria-busy={historyLoading || undefined}
      >
        {!historyLoading && <HistoryStatus key={`${session.history}:${session.history_reason}`} session={session} />}
        {/* Only at the true start of what the service holds; above it, scrolling still loads more. */}
        {session.routine_id && visibleStart === 0 && !session.history_before && <Note>Started by a routine.</Note>}
        {session.rerun_of && visibleStart === 0 && !session.history_before && (
          <Note>
            Runs again the last message of{' '}
            {rerunOf ? (
              <button
                type="button"
                className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
                onClick={() => actions.select(session.rerun_of!)}
              >
                {rerunOf}
              </button>
            ) : (
              'another thread'
            )}
            , to compare.
          </Note>
        )}
        {session.fork_of && visibleStart === 0 && !session.history_before && (
          <Note>
            Branched from{' '}
            {forkSourceLive ? (
              <button
                type="button"
                className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
                onClick={() => actions.select(session.fork_of!)}
              >
                the source thread
              </button>
            ) : (
              'the source thread'
            )}
            . Both threads use the same project and current files.
          </Note>
        )}
        {session.history_truncated && visibleStart === 0 && !session.history_before && (
          <Note>Earlier history was truncated; only the most recent part is shown.</Note>
        )}
        {(visibleStart > 0 || session.history_before) && (
          <output className="flex items-center gap-2 text-caption text-muted">
            {older?.error ??
              (older?.loading ? (
                <>
                  <Spinner />
                  Loading earlier messages…
                </>
              ) : (
                'Scroll up for earlier messages'
              ))}
          </output>
        )}
        {session.items.length === 0 && session.state === 'idle' && !readOnly(session) && !historyLoading && (
          <NewTaskIntro />
        )}
        <HistoryAnchor
          scroller={scrollerRef}
          firstItem={visibleItems[0]?.id ?? ''}
          lastItem={visibleItems.at(-1)?.id}
          itemIds={session.representation === 'compact-v1' ? visibleItems.map((item) => item.id) : undefined}
          knownIds={knownIds}
          resetKey={`${session.epoch}:${historyGeneration}:${windowReset}`}
          className="flex flex-col gap-3.5"
        >
          <Contained what="This conversation" of={session.id}>
            <LiveNowContext value={step}>
              <Transcript
                sessionId={session.id}
                planVersion={session.plan_version}
                planPath={session.plan_path}
                planAvailable={session.open}
                items={transcriptItems}
                identityItems={session.history_index}
                liveItems={liveItems}
                historyItemSeq={historyItemSeq}
                turnTimings={session.turn_timings}
                steeredPeers={session.steered_peers}
                childThreads={session.child_threads}
                forkWakes={session.fork_wakes}
                interactions={visibleInteractions}
                subagents={session.subagents}
                liveCard={!session.history_after}
                atEnd={!jump}
                live={live && !session.history_after}
                working={running}
                connected={connected}
                provider={session.provider}
                workdir={session.workdir}
                ending={ending}
                onOpenChanges={openTurnChanges}
                onOpenThreadChanges={noGit ? undefined : openChanges}
                readersActive={active && connected}
                readerGeneration={`${session.epoch}:${snapshotSeq}:${historyGeneration}`}
                changedLine={!noGit}
                onBranch={
                  session.capabilities.fork &&
                  active &&
                  connected &&
                  !live &&
                  !session.pending &&
                  !session.queued &&
                  !session.subagents_running &&
                  !session.background_tasks_running
                    ? chooseFork
                    : undefined
                }
                onRewind={
                  session.capabilities.rewind &&
                  session.open &&
                  !readOnly(session) &&
                  !session.rewind &&
                  active &&
                  connected &&
                  !live &&
                  !session.pending &&
                  !session.queued &&
                  !session.subagents_running &&
                  !session.background_tasks_running
                    ? chooseRewind
                    : undefined
                }
                onEdit={chooseEdit}
                editBlocked={editBlocked(session, {
                  live,
                  answering,
                  connected: active && connected,
                })}
              />
            </LiveNowContext>
          </Contained>
        </HistoryAnchor>
        {alone && (
          <LiveNowContext value={step}>
            <LiveLine open={false} />
          </LiveNowContext>
        )}
        {rewindAt && active && connected && (
          <RewindPanel
            session={session}
            userItemId={rewindAt.userItemId}
            anchor={rewindAt.anchor}
            onClose={closeRewind}
          />
        )}
        {session.rewind && <RewindHold session={session} />}
        {editError && (
          <Note tone="error" role="alert">
            {editError}
          </Note>
        )}
        {fork && active && connected && (
          <Suspense fallback={null}>
            <ForkPicker
              session={session}
              userItemId={fork.userItemId}
              anchor={fork.anchor}
              onClose={closeFork}
              onForked={(result) => {
                closeFork();
                onSessionUpdate(result);
                actions.select(result.id);
              }}
            />
          </Suspense>
        )}
        {session.history_after && (
          <output className="flex items-center gap-2 text-caption text-muted">
            {newer?.error ??
              (newer?.loading ? (
                <>
                  <Spinner />
                  Loading newer messages…
                </>
              ) : (
                'Scroll down for newer messages'
              ))}
          </output>
        )}
        {cards.map((i) => {
          const active = session.interactions.some((x) => x.id === i.id && carded(x));
          return (
            <Collapse key={i.id} open={active} className="-mt-4" inner="pt-4" onClosed={() => removeCard(i.id)}>
              <InteractionCard
                active={active}
                session={session}
                interaction={i}
                onUpdate={(next) => onInteractionUpdate(session.id, next)}
              />
            </Collapse>
          );
        })}
        {session.denied && session.state === 'completed' && !session.history_after && !viewed && (
          <DeniedLine denied={session.denied} onExplain={onExplain} />
        )}
        {cutCall && !session.history_after && (
          <InterruptedCard
            lead={interruptedText(session)}
            call={cutCall}
            onRunAgain={
              !readOnly(session) && !viewed
                ? async () => api.prompt(session.id, await rerunRequest(cutCall, loadCall), newRequestId(), 'send')
                : undefined
            }
            onAskAgain={
              !readOnly(session) && !viewed
                ? async () => api.prompt(session.id, await rerunRequest(cutCall, loadCall), newRequestId(), 'send')
                : undefined
            }
            blocked={session.budget?.reached ? 'The budget is reached; raise it in Tools → Usage to run it again.' : ''}
          />
        )}
        {session.handoff && !live && !session.history_after && (
          <HandoffCard
            session={session}
            items={liveItems}
            onContinue={actions.continueFrom ? (text) => actions.continueFrom?.(session.project_id, text) : undefined}
          />
        )}
      </div>
    </section>
  );
}

/** The live step, the same object while a frame changes nothing it shows, so the line alone draws again. */
function useLiveStep(next: LiveNow | null): LiveNow | null {
  const [held, setHeld] = useState(next);
  if (sameLiveNow(held, next)) return held;
  setHeld(next);
  return next;
}

/**
 * The turn the owner's Deny ended, with no reply after it: what was denied, and a way to say why that puts the start
 * of the reply in the composer. The agent gets nothing until the owner sends it.
 */
function DeniedLine({ denied, onExplain }: Readonly<{ denied: string; onExplain?: (text: string) => void }>) {
  const fence = denied.includes('`') ? '``' : '`';
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-body">
      <ShieldX aria-hidden="true" className="size-4 shrink-0 text-faint" />
      <span className="shrink-0">Stopped: you denied</span>
      <code
        title={denied}
        className="min-w-0 max-w-full truncate rounded-sm bg-tint-well px-1.5 font-mono text-code-sm"
      >
        {denied}
      </code>
      {onExplain && (
        <Button size="sm" variant="secondary" onClick={() => onExplain(`I denied ${fence}${denied}${fence} because `)}>
          <MessageSquareText aria-hidden="true" />
          Tell the agent why
        </Button>
      )}
    </div>
  );
}
