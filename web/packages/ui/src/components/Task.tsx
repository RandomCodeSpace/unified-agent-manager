// A thread on screen. Each subject of it has its own file in task/ and workColumn/; here they are put together, in the
// order in which their effects must run.

import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  LIVE,
  type Badge,
  type Interaction,
  type Project,
  type PromptMode,
  type SessionDetail,
  type SessionSummary,
} from '../api';
import { movable } from '../lib/movable';
import { sameFacts } from '../lib/sameProps';
import { turnBusy } from '../lib/turnState';
import { useLeave } from '../lib/visit';
import type { HistoryRequest } from '../state';
import { Composer, type Fill } from './Composer';
import { useWorkColumnOpen } from './WorkColumn';
import { useApp } from './common';
import { SinceLine } from './task/SinceLine';
import { TaskConversation } from './task/TaskConversation';
import { TaskDock } from './task/TaskDock';
import { TaskHeader } from './task/TaskHeader';
import { TaskLinks } from './task/TaskLinks';
import { OpenImage, ThreadPanel } from './task/ThreadPanel';
import { ThreadFrame } from './task/ThreadFrame';
import { useAnswering } from './task/useAnswering';
import { useBranchAndRewind } from './task/useBranchAndRewind';
import { useEditResend } from './task/useEditResend';
import { useGitLabItems } from './task/useGitLabItems';
import { useKeepPlace } from './task/useKeepPlace';
import { useStopCause } from './task/useStopCause';
import { useTaskHistory } from './task/useTaskHistory';
import { useTaskStatus } from './task/useTaskStatus';
import { useThreadPanel } from './task/useThreadPanel';
import { useTurnOver } from './task/useTurnOver';
import { useTaskActions } from './taskActions';
import { useLiveDock } from './transcript/liveLine';
import { TaskWork } from './workColumn/TaskWork';
import { useEvidence } from './workColumn/useEvidence';
import { useWorkColumn } from './workColumn/useWorkColumn';
import { useWorkContent } from './workColumn/useWorkContent';
import { lazyAgain } from '../lib/lazyAgain';

const SubagentBar = lazyAgain(() => import('./SubagentView').then((m) => ({ default: m.SubagentBar })));

interface Props {
  session: SessionDetail;
  project: Project | undefined;
  snapshotSeq: number;
  historyGeneration: number;
  active: boolean;
  /** The event stream is up (the status line and transcript tell a turn the service cut off from one they lost track of). */
  connected: boolean;
  historyRequest: HistoryRequest | null;
  onHistoryReset: (id: string) => void;
  /** The panel sits beside the conversation (wide) rather than over it. */
  sidePanelInline: boolean;
  /** A request from outside (the unsaved-work confirmation) to open this Thread's Changes, with when it was made. */
  changesRequest?: { id: string; at: number } | null;
  onSessionUpdate: (s: SessionSummary) => void;
  onInteractionUpdate: (sessionId: string, i: Interaction) => void;
  /** Leading header control (the drawer button on narrow screens). */
  leading?: ReactNode;
  /** The Thread that started this one (`spawned_by`), with its Project's badge; undefined when that Thread is gone. */
  spawnerName?: string;
  spawnerBadge?: Badge;
  /** The name of the Task whose last message this one runs again (`rerun_of`); empty when that Task is gone or unnamed. */
  rerunOf?: string;
  /** Whether the Thread this one branched from (`fork_of`) still exists. */
  forkSourceLive?: boolean;
  /** The subagent shown in the Conversation pane in the Thread's place (`#task=…&agent=…`), and the way to show one or (null) go back. */
  subagent?: string | null;
  onSubagent: (agentId: string | null) => void;
}

/** The conversation pane: a 44px header, the transcript scrolling across the pane, the composer pinned below. */
export const Task = memo(function Task({
  session,
  project,
  snapshotSeq,
  historyGeneration,
  active,
  connected,
  historyRequest,
  onHistoryReset,
  sidePanelInline,
  changesRequest,
  onSessionUpdate,
  onInteractionUpdate,
  leading,
  spawnerName,
  spawnerBadge,
  rerunOf,
  forkSourceLive,
  subagent,
  onSubagent,
}: Readonly<Props>) {
  const { dispatch, settings } = useApp();
  const { startRename } = useTaskActions();
  const branching = useBranchAndRewind();
  const editResend = useEditResend(session);
  const { editing } = editResend;

  const live = LIVE.includes(session.state);
  const working = turnBusy(session.state);
  const liveItems = session.recent_items ?? session.items;
  // Without git there is nothing for Changes or Files to show: a warning stands in their place (DESIGN.md D3).
  const noGit = project?.no_git;
  const turnOver = useTurnOver(session, working, liveItems);
  // "Since you left" is about the visit before what the owner does now.
  const clearSince = useCallback(() => dispatch({ type: 'since_read' }), [dispatch]);

  const scroller = useRef<HTMLElement>(null);
  const control = useThreadPanel({
    session,
    project,
    live,
    active,
    inline: sidePanelInline,
    changesRequest,
    scrollerRef: scroller,
  });
  const liveDock = useLiveDock();
  const history = useTaskHistory({
    session,
    compactWindow: session.representation === 'compact-v1',
    working,
    active,
    snapshotSeq,
    historyGeneration,
    historyRequest,
    dispatch,
    onHistoryReset,
    scrollerRef: scroller,
    liveDock,
    onClearSince: clearSince,
  });
  // A prompt sent or queued from the composer brings the latest into view; a steer leaves the reader where they are.
  const { scrollToBottom } = history;
  const onSent = useCallback(
    (mode: PromptMode) => {
      clearSince();
      if (mode !== 'steer') scrollToBottom();
    },
    [scrollToBottom, clearSince],
  );
  const { gitlabState, gitlabItems } = useGitLabItems(session, working);
  const renameInHeader = useCallback(() => startRename(session.id, 'header'), [startRename, session.id]);
  // "Tell the agent why" after a Deny puts the start of a reply in the composer; `n` tells one press from the next.
  const [fill, setFill] = useState<Fill | undefined>();
  const explain = useCallback(
    (text: string, how?: Fill['how']) => setFill((f) => ({ text, how, n: (f?.n ?? 0) + 1 })),
    [],
  );
  useLeave(() => fill && setFill(undefined));
  const { leave, expanded } = control;
  const addToMessage = useCallback(
    (text: string) => {
      explain(text, 'text');
      // Over the page, the message is under the panel.
      if (!sidePanelInline) leave();
    },
    [explain, sidePanelInline, leave],
  );
  const { requests, replied, workOn } = useAnswering({
    session,
    autopilotOffered: !!settings.autopilot,
    clearSince,
    onInteractionUpdate,
  });
  // A subagent in the Conversation pane (DESIGN.md subagent view): the Thread's conversation stays beneath, where it was.
  const viewed = subagent ? session.subagents.find((s) => s.id === subagent) : undefined;
  // Its composer is locked meanwhile: what is picked and typed for a request waits there.
  const shownRequests = useMemo(() => (viewed ? { ...requests, open: null } : requests), [viewed, requests]);
  const stopCause = useStopCause(session, liveItems, history.visibleItems, settings.custom_models);
  const { changes } = control;
  const { historyLoading, state, compacting, turnEvidence, failures, line } = useTaskStatus({
    session,
    live,
    working,
    liveItems,
    connected,
    changes,
  });

  const columnOpen = useWorkColumnOpen();
  const work = useWorkContent({ session, live, changes, noGit, turnEvidence, gitlabState });
  const { evidence, workActions } = useEvidence(turnEvidence, liveItems, control, !!work.counts.changes);
  const column = useWorkColumn(columnOpen, work.any, sidePanelInline, control);
  // The count line is away while the composer edits or shows a plan.
  const countsHidden = !!editing || requests.open?.kind === 'plan';
  // While the panel covers the conversation, the message field is at its foot, in one line. It is the same field.
  const [{ host, place }] = useState(() => movable({ focus: true }));
  const field = useMemo(() => <div ref={place} className="min-w-0 flex-1" />, [place]);
  const oneLine = expanded && sidePanelInline && !viewed;
  useKeepPlace(scroller);
  const backToThread = useCallback(() => onSubagent(null), [onSubagent]);

  return (
    <TaskLinks
      session={session}
      snapshotSeq={snapshotSeq}
      historyGeneration={historyGeneration}
      active={active}
      scroller={scroller}
      gitlabItems={gitlabItems}
      history={history}
      control={control}
      column={column}
      todos={work.todos}
      onSubagent={onSubagent}
    >
      <ThreadFrame
        inline={sidePanelInline}
        control={control}
        column={column}
        field={oneLine ? field : undefined}
        work={work.tab}
        sections={<TaskWork session={session} noGit={noGit} content={work} actions={workActions} control={control} />}
        tabs={
          <ThreadPanel
            session={session}
            project={project}
            active={active}
            inline={sidePanelInline}
            evidence={evidence}
            control={control}
            onAdd={addToMessage}
          />
        }
      >
        <div className="task-chat flex min-w-0 flex-1 flex-col">
          {viewed ? (
            <SubagentBar
              session={session}
              subagent={viewed}
              badge={project?.badge}
              leading={leading}
              onBack={backToThread}
            />
          ) : (
            <TaskHeader
              spawnerName={spawnerName}
              spawnerBadge={spawnerBadge}
              leading={leading}
              session={session}
              project={project}
              state={state}
              changes={changes}
              failures={failures}
              failureCause={stopCause.why?.cause}
              onOpenChanges={control.openChanges}
              onRefreshChanges={control.refreshChanges}
              onOpenFiles={control.openFiles}
              terminalOpen={control.panel.front === 'terminal'}
              terminalRuns={control.commandRuns}
              onTerminal={control.toggleTerminal}
              evidence={!!work.links.checks}
              column={column.columnButton}
            />
          )}
          {!historyLoading && !viewed && <SinceLine session={session} onJump={(ids) => void history.jumpTo(ids)} />}
          <TaskConversation
            session={session}
            viewed={viewed}
            scrollerRef={scroller}
            history={history}
            historyLoading={historyLoading}
            historyRequest={historyRequest}
            historyGeneration={historyGeneration}
            snapshotSeq={snapshotSeq}
            liveItems={liveItems}
            rerunOf={rerunOf}
            forkSourceLive={forkSourceLive}
            active={active}
            connected={connected}
            live={live}
            working={working}
            turnOver={turnOver}
            compacting={compacting}
            noGit={noGit}
            answering={!!requests.open}
            control={control}
            branching={branching}
            editResend={editResend}
            stopCause={stopCause}
            onSessionUpdate={onSessionUpdate}
            onExplain={explain}
            secretAsked={!!requests.open?.interaction.secret}
            liveDock={liveDock}
            dock={
              <TaskDock
                session={session}
                viewed={viewed}
                line={line}
                counts={work.counts}
                showCounts={!column.columnShown}
                countsHidden={countsHidden}
                onOpenSection={column.openSection}
                history={history}
                scroller={scroller}
                replied={replied}
                onWork={workOn}
                onThread={backToThread}
                liveDock={liveDock}
              >
                {!oneLine && field}
                {createPortal(
                  <Composer
                    key={session.id}
                    session={session}
                    onRename={renameInHeader}
                    onSessionUpdate={onSessionUpdate}
                    requests={shownRequests}
                    onCommandOutput={control.showPrinted}
                    editing={editing?.sessionId === session.id && !viewed ? editing : null}
                    subagent={viewed}
                    onThread={backToThread}
                    project={project}
                    onSent={onSent}
                    fill={fill}
                    spec={work.spec}
                    waiting={!active}
                    liveDock={liveDock}
                    // In one line the tabs above it have them.
                    counts={!column.columnShown && !countsHidden && !oneLine ? work.counts : undefined}
                    onOpenSection={column.openSection}
                    oneLine={oneLine}
                  />,
                  host,
                )}
              </TaskDock>
            }
          />
        </div>
        <OpenImage session={session} control={control} />
      </ThreadFrame>
    </TaskLinks>
  );
}, sameFacts);
