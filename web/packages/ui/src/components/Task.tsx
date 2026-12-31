// A thread on screen. Each subject of it has its own file in task/ and workColumn/; here they are put together, in the
// order in which their effects must run.

import { memo, useCallback, useRef, useState, type ReactNode } from 'react';
import {
  LIVE,
  type Badge,
  type Interaction,
  type Item,
  type Project,
  type PromptMode,
  type SessionDetail,
  type SessionSummary,
} from '../api';
import { sameFacts } from '../lib/sameProps';
import { turnBusy } from '../lib/turnState';
import type { AgentTranscript, HistoryRequest } from '../state';
import { Composer, type Fill } from './Composer';
import { useWorkColumnOpen } from './WorkColumn';
import { useApp } from './common';
import { SinceLine, useSinceYouLeft } from './task/SinceLine';
import { TaskConversation } from './task/TaskConversation';
import { TaskDock } from './task/TaskDock';
import { TaskHeader } from './task/TaskHeader';
import { TaskLinks } from './task/TaskLinks';
import { OpenImage, TaskSidePanels, useTaskSidePanels } from './task/TaskSidePanels';
import { ThreadFrame } from './task/ThreadFrame';
import { useAnswering } from './task/useAnswering';
import { useBranchAndRewind } from './task/useBranchAndRewind';
import { useEditResend } from './task/useEditResend';
import { useGitLabItems } from './task/useGitLabItems';
import { useKeepPlace } from './task/useKeepPlace';
import { useRequestCards } from './task/useRequestCards';
import { useStopCause } from './task/useStopCause';
import { useTaskHistory } from './task/useTaskHistory';
import { useTaskStatus } from './task/useTaskStatus';
import { useTurnOver } from './task/useTurnOver';
import { useTaskActions } from './taskActions';
import { useLivePlace } from './transcript/liveLine';
import { TaskWork } from './workColumn/TaskWork';
import { useEvidence } from './workColumn/useEvidence';
import { useWorkColumn } from './workColumn/useWorkColumn';
import { useWorkContent } from './workColumn/useWorkContent';
import { lazyAgain } from '../lib/lazyAgain';

const SubagentBar = lazyAgain(() => import('./SubagentView').then((m) => ({ default: m.SubagentBar })));

interface Props {
  session: SessionDetail;
  project: Project | undefined;
  agents: Record<string, AgentTranscript>;
  /** Each subagent's latest step from live frames, for its row's summary before its transcript is open. */
  agentSteps: Record<string, Item>;
  snapshotSeq: number;
  historyGeneration: number;
  active: boolean;
  /** The event stream is up (the status line and transcript tell a turn the service cut off from one they lost track of). */
  connected: boolean;
  historyRequest: HistoryRequest | null;
  /** The newest frame that changed the transcript's items (State.itemSeq): a page read ahead is used only if read after it. */
  itemSeq: number;
  onHistoryReset: (id: string) => void;
  expanded: boolean;
  onExpand?: (expanded: boolean) => void;
  /** Changes covers the page, or not; as it opens (no value) the window decides. */
  onCover: (cover?: boolean) => void;
  /** Side panels (Changes, Files) sit beside the column (wide) rather than over it. */
  sidePanelInline: boolean;
  /** A request from outside (the unsaved-work confirmation) to open this Thread's Changes, with when it was made. */
  changesRequest?: { id: string; at: number } | null;
  /** The terminal docked under the app (App.tsx): whether it is open, and the toggle that opens it in a Project's folder or closes it. */
  terminalOpen: boolean;
  onTerminal: (projectId: string) => void;
  onSessionUpdate: (s: SessionSummary) => void;
  onInteractionUpdate: (sessionId: string, i: Interaction) => void;
  /** Leading header control (the drawer button on narrow screens). */
  leading?: ReactNode;
  /** The Thread that started this one (`spawned_by`), with its Project's badge; undefined when that Thread is gone. */
  spawnerName?: string;
  spawnerBadge?: Badge;
  /** When the owner last had the Task on screen, before this visit; "Since you left" counts from it. */
  since?: string;
  /** The name of the Task whose last message this one runs again (`rerun_of`); empty when that Task is gone or unnamed. */
  rerunOf?: string;
  /** Whether the Thread this one branched from (`fork_of`) still exists. */
  forkSourceLive?: boolean;
  /** The subagent shown in the Conversation pane in the Thread's place (`#task=…&agent=…`), and the way to show one or (null) go back. */
  subagent?: string | null;
  onSubagent: (agentId: string | null) => void;
  /** Outgoing frozen snapshot being held inert while another Thread loads: skip re-rendering it before unmount. */
  leaving?: boolean;
}

/** The conversation pane: a 44px header, the transcript scrolling across the pane, the composer pinned below. */
export const Task = memo(
  function Task({
    session,
    project,
    agents,
    agentSteps,
    snapshotSeq,
    historyGeneration,
    active,
    connected,
    historyRequest,
    itemSeq,
    onHistoryReset,
    expanded,
    onExpand,
    onCover,
    sidePanelInline,
    changesRequest,
    terminalOpen,
    onTerminal,
    onSessionUpdate,
    onInteractionUpdate,
    leading,
    spawnerName,
    spawnerBadge,
    since,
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
    const sinceLeft = useSinceYouLeft(session, since);
    const { setSinceMark } = sinceLeft;

    const scroller = useRef<HTMLElement>(null);
    const panels = useTaskSidePanels({
      session,
      live,
      liveItems,
      active,
      expanded,
      onCover,
      sidePanelInline,
      changesRequest,
      scrollerRef: scroller,
    });
    const history = useTaskHistory({
      session,
      compactWindow: session.representation === 'compact-v1',
      working,
      active,
      snapshotSeq,
      historyGeneration,
      historyRequest,
      itemSeq,
      dispatch,
      onHistoryReset,
      scrollerRef: scroller,
      onClearSince: () => setSinceMark(undefined),
    });
    // A prompt sent or queued from the composer brings the latest into view; a steer leaves the reader where they are.
    const { scrollToBottom } = history;
    const onSent = useCallback(
      (mode: PromptMode) => {
        setSinceMark(undefined);
        if (mode !== 'steer') scrollToBottom();
      },
      [scrollToBottom, setSinceMark],
    );
    const { gitlabState, gitlabItems } = useGitLabItems(session, working);
    const renameInHeader = useCallback(() => startRename(session.id, 'header'), [startRename, session.id]);
    // "Tell the agent why" after a Deny puts the start of a reply in the composer; `n` tells one press from the next.
    const [fill, setFill] = useState<Fill | undefined>();
    const livePlace = useLivePlace();
    const explain = useCallback(
      (text: string, how?: Fill['how']) => setFill((f) => ({ text, how, n: (f?.n ?? 0) + 1 })),
      [],
    );
    const { question, answering, replied, workOn, onCardDecided } = useAnswering({
      session,
      autopilotOffered: !!settings.autopilot,
      setSinceMark,
      onInteractionUpdate,
    });
    // A subagent in the Conversation pane (DESIGN.md subagent view): the Thread's conversation stays beneath, where it was.
    const viewed = subagent ? session.subagents.find((s) => s.id === subagent) : undefined;
    const requests = useRequestCards(session, answering?.interaction.id);
    const stopCause = useStopCause(session, liveItems, history.visibleItems, settings.custom_models);
    const { changes } = panels;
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
    const { evidence, workActions } = useEvidence(turnEvidence, liveItems, panels, !!work.counts.changes);
    const column = useWorkColumn(columnOpen, work.any, sidePanelInline, panels);
    // What opens a published page besides the actions menu: the work column, also closed, or the count
    // line's Links, which is away while the composer edits or shows a plan.
    const countsHidden = !!editing || answering?.kind === 'plan';
    const linksReached = (sidePanelInline && work.any) || (!!work.counts.links && !countsHidden);
    useKeepPlace(scroller);
    const backToThread = useCallback(() => onSubagent(null), [onSubagent]);

    return (
      <TaskLinks
        session={session}
        agents={agents}
        agentSteps={agentSteps}
        snapshotSeq={snapshotSeq}
        historyGeneration={historyGeneration}
        active={active}
        scroller={scroller}
        gitlabItems={gitlabItems}
        history={history}
        panels={panels}
        column={column}
        todos={work.todos}
        onSubagent={onSubagent}
      >
        <ThreadFrame
          inline={sidePanelInline}
          expanded={expanded}
          onExpand={onExpand}
          panels={panels}
          column={column}
          work={work.tab}
          sections={<TaskWork session={session} noGit={noGit} content={work} actions={workActions} panels={panels} />}
          documents={
            <TaskSidePanels
              session={session}
              active={active}
              expanded={expanded}
              sidePanelInline={sidePanelInline}
              evidence={evidence}
              panels={panels}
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
                onOpenChanges={panels.openChanges}
                onRefreshChanges={panels.refreshChanges}
                artifactsOpen={panels.artifactsOpen}
                onToggleArtifacts={panels.toggleArtifacts}
                terminal={settings.terminal}
                terminalOpen={terminalOpen}
                onTerminal={onTerminal}
                linksShown={linksReached}
                evidence={!!work.links.checks}
                column={column.columnButton}
              />
            )}
            {!historyLoading && !viewed && <SinceLine left={sinceLeft} onJump={(ids) => void history.jumpTo(ids)} />}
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
              answering={!!answering}
              panels={panels}
              branching={branching}
              editResend={editResend}
              requests={requests}
              stopCause={stopCause}
              onSessionUpdate={onSessionUpdate}
              onInteractionUpdate={onCardDecided}
              onExplain={explain}
              secretAsked={!!question?.secret}
              livePlace={livePlace}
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
                  carded={requests.carded}
                  replied={replied}
                  onWork={workOn}
                  onThread={backToThread}
                  livePlace={livePlace}
                >
                  <Composer
                    key={session.id}
                    session={session}
                    onRename={renameInHeader}
                    onSessionUpdate={onSessionUpdate}
                    answering={viewed ? null : answering}
                    onCommandOutput={panels.showOutput}
                    editing={editing?.sessionId === session.id && !viewed ? editing : null}
                    subagent={viewed}
                    onThread={backToThread}
                    project={project}
                    onSent={onSent}
                    fill={fill}
                    spec={work.spec}
                    waiting={!active}
                  />
                </TaskDock>
              }
            />
          </div>
          <OpenImage session={session} panels={panels} />
        </ThreadFrame>
      </TaskLinks>
    );
  },
  (prev, next) => (!!next.leaving && prev.session === next.session) || sameFacts(prev, next),
);
