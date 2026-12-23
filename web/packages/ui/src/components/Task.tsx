import { X } from 'lucide-react';
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useApi } from '../ApiContext';
import {
  LIVE,
  describeError,
  readOnly,
  offers,
  provider,
  type Badge,
  type Interaction,
  type Item,
  type Project,
  type PromptMode,
  type SessionDetail,
  type SessionSummary,
  type TaskDefaults,
  type ThreadPlace,
} from '../api';
import { autopilotAction } from '../lib/composer';
import { failureNoticeItem, failureWords } from '../lib/failure';
import {
  ArtifactsRevisionContext,
  ChartPinsContext,
  PreviewContext,
  ScrollerContext,
  TempRootContext,
} from '../lib/previewContext';
import { backgroundCommands, commandRunning } from '../lib/subagents';
import { changedTurns } from '../lib/todos';
import { defaultPlace, FOLDER } from '../lib/places';
import { outcomeFailures, showsFinish, shownState } from '../lib/tasks';
import { extensionStepsOn } from '../lib/spec';
import { awaitsUser, interruptedCall } from '../lib/transcript';
import { isRealUserTurn, turnBusy } from '../lib/turnState';
import { type AgentTranscript, type HistoryRequest } from '../state';
import { Composer, type Answering, type Fill, type FirstMessage, type NewTask } from './Composer';
import { CUT } from './Details';
import type { Editing } from './EditResend';
import { FileReferencesProvider } from './FileReferences';
import { FinishEvidence, SinceYouLeft, away, checksResult, evidenceResult, useTurnEvidence } from './Finish';
import { GitLabItemsContext, hasGitLab, useGitLabOrigin, type GitLabItems } from './GitLabStrip';
import { useLinks } from './Messages';
import { OpenIssuesList, OpenIssuesNotes, useOpenIssues, type StartIssue } from './OpenIssues';
import { DraftPlaceFoot, PlaceFoot } from './PlacePicker';
import { QuoteBar } from './QuoteBar';
import { StartPicker } from './StartPicker';
import { Schedules } from './Schedules';
import { CountLine, statusLine, type WorkCounts, type WorkSection } from './StatusLine';
import { SubagentScope } from './Subagents';
import { NextThread } from './NextThread';
import { WaitingLine } from './WaitingLine';
import { AgentsSection, hasAgents } from './workColumn/agents';
import { TodosSection } from './workColumn/todos';
import { WorkColumn, showSection, useWorkColumnOpen } from './WorkColumn';
import { useCurrentTodos, useSame } from './workColumn/useTodos';
import { ChangesSection, changeTotals } from './workColumn/changes';
import { LinksSection, hasLinks, type WorkActions, type WorkLinks } from './workColumn/links';
import { BAR_BOX, BAR_ROW, ProjectBadge, SessionContext, WorkdirContext, useApp } from './common';
import { NewTaskIntro, TaskConversation } from './task/TaskConversation';
import { RailSlot } from './task/railSlot';
import { TaskHeader } from './task/TaskHeader';
import { SpecContext, SpecProvider, useSpec } from './spec/useSpec';
import { TaskColumns } from './ui/side-panel';
import { TaskSidePanels, useTaskSidePanels } from './task/TaskSidePanels';
import { useTaskHistory } from './task/useTaskHistory';
import { TaskList, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { Sheet } from './ui/dialog';
import { cn } from '../lib/cn';
import { sameData, sameFacts } from '../lib/sameProps';

const SubagentBar = lazy(() => import('./SubagentView').then((m) => ({ default: m.SubagentBar })));
const SubagentView = lazy(() => import('./SubagentView').then((m) => ({ default: m.SubagentView })));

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
  historyItemSeq: Record<string, number>;
  /** The newest frame that changed the transcript's items (State.itemSeq): a page read ahead is used only if read after it. */
  itemSeq: number;
  onHistoryReset: (id: string) => void;
  sheetOpen: boolean;
  expanded: boolean;
  onExpand?: (expanded: boolean) => void;
  /** Side panels (Changes, Files) sit beside the column (wide) rather than over it. */
  sidePanelInline: boolean;
  onSheet: (open: boolean, restoreFocus?: boolean) => void;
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
    historyItemSeq,
    itemSeq,
    onHistoryReset,
    sheetOpen,
    expanded,
    onExpand,
    sidePanelInline,
    onSheet,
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
    const api = useApi();
    const { dispatch, meta, settings, narrow } = useApp();
    const tempRoot = meta?.temp_root;
    const tempAlias = meta?.temp_root_aliases?.[0];
    const tempRoots = useMemo(
      () => ({ temp_root: tempRoot, temp_root_aliases: tempAlias ? [tempAlias] : undefined }),
      [tempRoot, tempAlias],
    );
    const actions = useTaskActions();
    const [fork, setFork] = useState<{ userItemId: string; anchor: HTMLElement | null } | null>(null);
    const chooseFork = useCallback(
      (userItemId: string, anchor: HTMLElement | null) => setFork({ userItemId, anchor }),
      [],
    );
    const [rewindAt, setRewindAt] = useState<{ userItemId: string; anchor: HTMLElement | null } | null>(null);
    const chooseRewind = useCallback(
      (userItemId: string, anchor: HTMLElement | null) => setRewindAt({ userItemId, anchor }),
      [],
    );
    // Edit and resend: the whole original prompt is read on demand; entering or leaving edit mode changes only the composer.
    const [editing, setEditing] = useState<Editing | null>(null);
    const [editError, setEditError] = useState('');
    const editRead = useRef(0);
    const stopEditing = useCallback(() => setEditing(null), []);
    const chooseEdit = useCallback(
      (userItemId: string) => {
        const read = ++editRead.current;
        setEditError('');
        api
          .itemBody(session.id, userItemId, '')
          .then(({ item }) => {
            if (read !== editRead.current) return;
            const text = item.text ?? '';
            if (item.kind !== 'user' || text.endsWith(CUT)) throw new Error('The full prompt could not be read.');
            setEditing({
              sessionId: session.id,
              userItemId,
              text,
              attachments: item.attachments ?? [],
              time: item.time,
              onDone: stopEditing,
            });
          })
          .catch((e: unknown) => {
            if (read === editRead.current) setEditError(`Could not edit that prompt: ${describeError(e)}`);
          });
      },
      [api, session.id, stopEditing],
    );

    const live = LIVE.includes(session.state);
    const working = turnBusy(session.state);
    // The turn's timing ends a moment before the state flips: once the timing this page saw running ends, the transcript
    // folds the turn then, not twice. Keyed, since at a turn's start the last timing is the previous turn's, already ended.
    const lastTiming = session.turn_timings?.at(-1);
    const [runningTiming, setRunningTiming] = useState<string>();
    if (!working && runningTiming) setRunningTiming(undefined);
    else if (working && lastTiming && !lastTiming.ended_at && lastTiming.id !== runningTiming)
      setRunningTiming(lastTiming.id);
    const compactWindow = session.representation === 'compact-v1';
    const liveItems = session.recent_items ?? session.items;
    // A restart cut the turn while a tool call ran: its card offers Run again.
    const cutCall = session.state === 'interrupted' ? interruptedCall(liveItems, session.interrupted_at) : null;
    // A prompt begun since its end starts the next turn: the queue's next is sent with the state never seen turning.
    const turnOver =
      working &&
      !!lastTiming?.ended_at &&
      lastTiming.id === runningTiming &&
      !liveItems.some((item) => isRealUserTurn(item) && !(Date.parse(item.time) < Date.parse(lastTiming.ended_at!)));
    // "Since you left": from the owner's last look to this opening; what happens while they watch is seen. Dismissed for this visit.
    const [opened] = useState(() => new Date().toISOString());
    const [sinceMark, setSinceMark] = useState(since);
    // The service counts every item since the mark, not only the page on screen; read again once the record is.
    // The service words it from the turn state too ("still working"), so it is read again when that changes.
    const [sinceSummary, setSinceSummary] = useState<{ text: string; ids: string[] } | null>(null);
    useEffect(() => {
      if (!sinceMark || session.history === 'loading') return;
      const controller = new AbortController();
      api.evidence(session.id, { since: sinceMark, until: opened }, controller.signal).then(
        (ev) => setSinceSummary(ev.since ?? null),
        () => {},
      );
      return () => controller.abort();
    }, [session.id, sinceMark, opened, session.history, session.state, api]);

    const scroller = useRef<HTMLElement>(null);
    const dock = useRef<HTMLDivElement>(null);

    const panels = useTaskSidePanels({
      session,
      project,
      live,
      liveItems,
      historyGeneration,
      active,
      sheetOpen,
      sidePanelInline,
      onSheet,
      changesRequest,
      scrollerRef: scroller,
    });

    const history = useTaskHistory({
      session,
      compactWindow,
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
    // The step row's Go to question brings the latest reply, which asks it, into view.
    const spec = useMemo(
      () => ({ ...panels.spec, goToQuestion: history.jumpToBottom }),
      [panels.spec, history.jumpToBottom],
    );
    const onSent = useCallback(
      (mode: PromptMode) => {
        setSinceMark(undefined);
        if (mode !== 'steer') scrollToBottom();
      },
      [scrollToBottom, setSinceMark],
    );

    const [gitlabState, updateGitlab] = useGitLabOrigin(session.id, working, session.gitlab_version);
    const gitlabItems = useMemo<GitLabItems | null>(() => {
      const origin = gitlabState?.origin;
      if (!gitlabState || !origin) return null;
      const { commit, pipeline } = gitlabState;
      const own =
        commit && pipeline && pipeline.sha === commit.sha ? { sha: commit.sha, pipelineId: pipeline.id } : undefined;
      return { sessionId: session.id, origin, own, state: gitlabState, update: updateGitlab };
    }, [session.id, gitlabState, updateGitlab]);
    const { startRename } = actions;
    const renameInHeader = useCallback(() => startRename(session.id, 'header'), [startRename, session.id]);

    // "Tell the agent why" after a Deny puts the start of a reply in the composer; `n` tells one press from the next.
    const [fill, setFill] = useState<Fill | undefined>();
    const explain = useCallback(
      (text: string, how?: Fill['how']) => setFill((f) => ({ text, how, n: (f?.n ?? 0) + 1 })),
      [],
    );

    // A pending question is the composer's extension (DESIGN.md Composer, answer mode), never a card: the
    // composer shows it, one tab per question when it has several, holds the text and files, and answers or
    // declines it. A form with actions of its own is always its card.
    const question = session.capabilities.questions
      ? session.interactions.find(
          (i) => awaitsUser(i) && i.kind === 'question' && !!i.questions?.length && !i.options?.length,
        )
      : undefined;
    const plan = session.capabilities.plan
      ? session.interactions.find((i) => awaitsUser(i) && i.kind === 'plan_review' && i.plan)
      : undefined;
    // The owner's last reply from here, until they work on in this Thread: then the way to the next one that waits shows.
    const [replied, setReplied] = useState(false);
    const workOn = useCallback(() => setReplied(false), []);
    // Answering from the composer starts a new turn: "Since you left" is about the visit before it.
    const onAnswered = useCallback(
      (i: Interaction) => {
        setSinceMark(undefined);
        setReplied(true);
        onInteractionUpdate(session.id, i);
      },
      [onInteractionUpdate, session.id, setSinceMark],
    );
    // So does deciding a card in the conversation (a permission, a form).
    const onCardDecided = useCallback(
      (id: string, i: Interaction) => {
        setSinceMark(undefined);
        setReplied(true);
        onInteractionUpdate(id, i);
      },
      [onInteractionUpdate, setSinceMark],
    );
    // While the Autopilot setting is off a plan offers no autopilot action (the service refuses one); a recommended one then recommends nothing.
    const autopilotOffered = !!settings.autopilot;
    const answering = useMemo<Answering | null>(
      () =>
        plan
          ? {
              kind: 'plan',
              interaction: plan,
              plan: autopilotOffered
                ? plan.plan!
                : { ...plan.plan!, actions: plan.plan!.actions?.filter((a) => !autopilotAction(a)) },
              onAnswered,
            }
          : question
            ? { kind: 'question', interaction: question, questions: question.questions!, onAnswered }
            : null,
      [question, plan, onAnswered, autopilotOffered],
    );

    // A subagent in the Conversation pane (DESIGN.md subagent view): the Thread's conversation stays beneath, where it was.
    const viewed = subagent ? session.subagents.find((s) => s.id === subagent) : undefined;

    // Where text selected in a reply can go (QuoteBar): the message box, and the open conversation as a side question.
    const canQuote = !viewed && session.stage !== 'archived' && !question?.secret;
    const canAskAside =
      canQuote && !readOnly(session) && !!session.capabilities.aside && session.open && !answering && !editing;

    // A decided card collapses in place (its last pending look, inert) instead of vanishing; it leaves once the collapse has run.
    // A request yolo mode is answering is never a card, nor is the question the composer answers.
    // Only the request the composer shows is left out: while a plan review holds it, a question waiting too is a card.
    // A request for a secret is never a card: it waits until the composer is free to show it.
    const carded = (i: Interaction) =>
      awaitsUser(i) && i.kind !== 'plan_review' && !i.secret && i.id !== answering?.interaction.id;
    const pendingIds = session.interactions
      .filter(carded)
      .map((i) => i.id)
      .join(',');
    const [seenPending, setSeenPending] = useState(pendingIds);
    const [lingering, setLingering] = useState<Interaction[]>([]);
    if (pendingIds !== seenPending) {
      setSeenPending(pendingIds);
      const gone = seenPending.split(',').filter((id) => id && !pendingIds.split(',').includes(id));
      const decided = gone
        .flatMap((id) => session.interactions.filter((i) => i.id === id))
        .map((i) => ({ ...i, state: 'pending' as const }));
      if (decided.length) setLingering((l) => [...l, ...decided.filter((i) => !l.some((x) => x.id === i.id))]);
    }
    const cards = [
      ...session.interactions.filter(carded),
      ...lingering.filter((i) => !session.interactions.some((x) => x.id === i.id && carded(x))),
    ];

    // The cause in plain words (lib/failure), and any duplicate error notice from this turn folded into its disclosure.
    const why = failureWords(session, liveItems, settings.custom_models);
    const failureNotice = !session.history_after ? failureNoticeItem(session, history.visibleItems) : null;
    const transcriptItems = useMemo(
      () => (failureNotice ? history.visibleItems.filter((i) => i.id !== failureNotice.id) : history.visibleItems),
      [history.visibleItems, failureNotice],
    );
    const failureDetail = session.state === 'failed' ? (failureNotice?.text ?? session.state_detail?.trim() ?? '') : '';

    // Recorded history still on its way with nothing to show yet: a skeleton, not the "New task" intro.
    const historyLoading = session.history === 'loading' && session.items.length === 0;
    // Without git there is nothing for Changes or Files to show: a warning stands in their place (DESIGN.md D3).
    const noGit = project?.no_git;
    // A subagent still running after the turn, or compacting, keeps the Task Working (lib/tasks shownState).
    const state = shownState(session);
    const compacting = !!session.compacting && state === 'working';
    const finished = !historyLoading && showsFinish(session, liveItems, live);
    const turnEvidence = useTurnEvidence(session, panels.changes, finished);
    // The outcome line's failures, and a reply claim the turn's record contradicts (its receipts), for the header's state.
    const contradicted = state === 'completed' && turnEvidence.evidence?.contradicted;
    const failures = [outcomeFailures(session.outcome), contradicted ? 'a claim contradicted' : '']
      .filter(Boolean)
      .join(', ');
    // Then the count line keeps its exceptional states too, for a background command still running.
    const commandsLeft = live ? [] : backgroundCommands(session.background_tasks).filter(commandRunning);
    const labelled = working || state === 'working' || commandsLeft.length > 0;
    const line = statusLine(session, labelled, compacting, connected);
    const links = useLinks(session.id);

    // The work column (WorkColumn): its sections' data, each kept while what it shows is unchanged, so a change in
    // one renders neither the transcript nor the other sections.
    const [columnOpen, setColumnOpen] = useWorkColumnOpen();
    const todos = useCurrentTodos(session);
    const currentTodos = todos.view;
    const todoTurns = changedTurns(todos.timings);
    const todoCounts = currentTodos?.counts ?? todoTurns.at(-1)?.todo;
    const agentsShown = hasAgents(session);
    const fusion = !!session.turn_activity?.fusion || (session.model === 'auto' && !!session.turn_timings?.length);
    const commands = backgroundCommands(session.background_tasks);
    const running =
      session.subagents.filter((a) => a.status === 'running').length + commands.filter(commandRunning).length;
    const totals = noGit ? null : changeTotals(panels.changes);
    // Without git no Changes section leads to the evidence: its row stands for claims, files and a failed read too.
    const checks = checksResult(turnEvidence.evidence) ?? (noGit ? evidenceResult(turnEvidence) : null);
    // The issue the Thread started from: its spec step's, or the one ticked on the new thread page.
    const issue = panels.spec?.state?.thread?.issue ?? session.issue;
    const nextLinks: WorkLinks = {
      checks: checks ? { ...checks, at: session.turn_timings?.at(-1)?.ended_at } : undefined,
      pages: session.artifacts ?? 0,
      charts: project?.charts ?? 0,
      spec: panels.specHeader,
      issue,
      ship: session.ship,
    };
    const workLinks = useSame(nextLinks);
    const linkSession = useSame(session, sameQueue);
    const gitlabShown = hasGitLab(gitlabState);
    const linksShown = hasLinks(workLinks, gitlabShown, links.available);
    const workShown = !!currentTodos || todoTurns.length > 0 || agentsShown || !!totals || linksShown;
    // What opens a chart, a page and the spec besides the actions menu: the work column, also closed, or the count
    // line's Links, which is away while the composer edits or shows a plan.
    const countsHidden = !!editing || answering?.kind === 'plan';
    const linksReached = (sidePanelInline && workShown) || (linksShown && !countsHidden);
    // The column stays mounted under a panel, which holds its place while open; as the panel closes the column comes
    // back at once, the panel leaving without its slide, so the conversation takes one width step.
    const columnMounted = sidePanelInline && columnOpen && workShown;
    const columnShown = columnMounted && !panels.anyOpen;
    if (columnShown && panels.anyMounted) panels.dropClosed();
    const counts: WorkCounts = {
      todos: todoCounts?.total ? { done: todoCounts.done ?? 0, total: todoCounts.total } : undefined,
      agents: agentsShown ? { running, total: session.subagents.length + commands.length } : undefined,
      changes: totals ?? undefined,
      links: links.available
        ? { count: links.count, waiting: links.waiting }
        : linksShown
          ? { count: 0, waiting: 0 }
          : undefined,
    };
    const { closeSidePanels, openChangesAt, toggleArtifacts, toggleCharts, toggleSpec } = panels;
    // The Checks row opens Changes at the evidence; every other way opens it at the files, the evidence folded.
    const [evidenceAsked, setEvidenceAsked] = useState(false);
    if (evidenceAsked && !panels.anyMounted) setEvidenceAsked(false);
    const workActions = useMemo<WorkActions>(
      () => ({
        openChanges: openChangesAt,
        openEvidence: () => {
          openChangesAt();
          setEvidenceAsked(true);
        },
        toggleArtifacts,
        toggleCharts,
        toggleSpec,
      }),
      [openChangesAt, toggleArtifacts, toggleCharts, toggleSpec],
    );
    // The count line and the header open the column at a section: inline, in place of any panel; else as a sheet.
    const [workSheet, setWorkSheet] = useState<{ open: boolean } | null>(null);
    if (workSheet && (sidePanelInline || !workShown)) setWorkSheet(null);
    const leaveWorkSheet = useCallback(() => setWorkSheet((s) => s && { open: false }), []);
    const [seek, setSeek] = useState<{ section: WorkSection; n: number } | null>(null);
    const openColumn = useCallback(() => {
      if (sidePanelInline) {
        closeSidePanels();
        setColumnOpen(true);
      } else setWorkSheet({ open: true });
    }, [sidePanelInline, closeSidePanels, setColumnOpen]);
    const openSection = useCallback(
      (section: WorkSection) => {
        openColumn();
        setSeek((x) => ({ section, n: (x?.n ?? 0) + 1 }));
      },
      [openColumn],
    );
    useEffect(() => {
      if (!seek) return;
      const frame = requestAnimationFrame(() =>
        showSection(document.querySelector('[data-work-column]'), seek.section),
      );
      return () => cancelAnimationFrame(frame);
    }, [seek]);
    const anyOpen = panels.anyOpen;
    const toggleColumn = useCallback(() => {
      if (anyOpen) {
        closeSidePanels();
        setColumnOpen(true);
      } else setColumnOpen(!columnOpen);
    }, [anyOpen, closeSidePanels, setColumnOpen, columnOpen]);
    const columnButton = useMemo(
      () => (sidePanelInline && workShown ? { shown: columnShown, onToggle: toggleColumn } : null),
      [sidePanelInline, workShown, columnShown, toggleColumn],
    );
    useKeepPlace(scroller);
    const sections = workShown && (
      <>
        <TodosSection
          sessionId={session.id}
          plan={working && !!session.turn_activity?.plan}
          working={working}
          {...todos}
        />
        {agentsShown && <AgentsSection sessionId={session.id} fusion={fusion} locked={readOnly(session)} />}
        {!noGit && <ChangesSection changes={panels.changes} onOpen={openChangesAt} />}
        <LinksSection session={linkSession} links={workLinks} actions={workActions} />
      </>
    );
    const backToThread = useCallback(() => onSubagent(null), [onSubagent]);
    // Back from one, the conversation takes the focus the view had (the Thread crumb's locate then moves it to the row).
    const wasViewed = useRef(false);
    useLayoutEffect(() => {
      if (wasViewed.current && !viewed && (!document.activeElement || document.activeElement === document.body))
        scroller.current?.focus({ preventScroll: true });
      wasViewed.current = !!viewed;
    }, [viewed]);

    return (
      <FileReferencesProvider
        sessionId={session.id}
        workdir={session.workdir}
        generation={`${session.epoch}:${historyGeneration}`}
        active={active}
        items={session.items}
      >
        {/* The Thread's file context for every surface, not just the transcript: subagent results, the plan, questions, handoff facts and command output link files too. */}
        <SessionContext.Provider value={session.id}>
          <WorkdirContext.Provider value={session.workdir}>
            <PreviewContext.Provider value={panels.preview.open}>
              <ScrollerContext.Provider value={scroller}>
                <ArtifactsRevisionContext.Provider value={session.artifacts_revision ?? 0}>
                  <TempRootContext.Provider value={tempRoots}>
                    <SubagentScope
                      session={session}
                      agents={agents}
                      agentSteps={agentSteps}
                      snapshotSeq={Math.max(snapshotSeq, session.seq ?? -1)}
                      // Each leads out of the work column's sheet, also from a reader the sheet opened.
                      onLocate={(id) => {
                        leaveWorkSheet();
                        void history.locate(id);
                      }}
                      onJumpToReply={(key) => {
                        leaveWorkSheet();
                        void history.jumpToReply(key);
                      }}
                      onShow={(id) => {
                        leaveWorkSheet();
                        onSubagent(id);
                      }}
                      onOutput={(output) => {
                        leaveWorkSheet();
                        panels.showOutput(output);
                      }}
                      onTodos={(turn) => {
                        todos.onEarlierOpen({ ...todos.earlierOpen, asked: turn });
                        openColumn();
                      }}
                    >
                      <GitLabItemsContext.Provider value={gitlabItems}>
                        <SpecProvider value={spec} on={extensionStepsOn(settings)}>
                          <TaskColumns inline={sidePanelInline}>
                            <div className="task-chat flex min-w-0 flex-1 flex-col" inert={expanded && sidePanelInline}>
                              {viewed ? (
                                <Suspense fallback={null}>
                                  <SubagentBar
                                    session={session}
                                    subagent={viewed}
                                    badge={project?.badge}
                                    leading={leading}
                                    onBack={backToThread}
                                  />
                                </Suspense>
                              ) : (
                                <TaskHeader
                                  spawnerName={spawnerName}
                                  spawnerBadge={spawnerBadge}
                                  leading={leading}
                                  session={session}
                                  project={project}
                                  state={state}
                                  changes={panels.changes}
                                  failures={failures}
                                  failureCause={why?.cause}
                                  onOpenChanges={panels.openChanges}
                                  onRefreshChanges={panels.refreshChanges}
                                  chartsOpen={panels.chartsOpen}
                                  onToggleCharts={panels.toggleCharts}
                                  artifactsOpen={panels.artifactsOpen}
                                  onToggleArtifacts={panels.toggleArtifacts}
                                  spec={panels.specHeader}
                                  issue={issue}
                                  specOpen={panels.specOpen}
                                  onToggleSpec={panels.toggleSpec}
                                  terminal={settings.terminal}
                                  terminalOpen={terminalOpen}
                                  onTerminal={onTerminal}
                                  linksShown={linksReached}
                                  evidence={!!checks}
                                  column={columnButton}
                                />
                              )}
                              {sinceMark && sinceSummary && !historyLoading && !viewed && (
                                <div className="shrink-0 px-3 pt-2 sm:px-4 md:px-6">
                                  <SinceYouLeft
                                    away={away(sinceMark, Date.parse(opened))}
                                    text={sinceSummary.text}
                                    onJump={() => void history.jumpTo(sinceSummary.ids)}
                                    onDismiss={() => setSinceMark(undefined)}
                                  />
                                </div>
                              )}
                              {/* 8px below the bar before the conversation clips, so scrolled content never runs into the header. */}
                              <div className="relative mt-2 flex min-h-0 flex-1 flex-col">
                                <ChartPinsContext.Provider value={project?.charts ?? 0}>
                                  {/* The subagent shown in the Thread's place, over its conversation, which keeps its place beneath. */}
                                  {viewed && (
                                    <Suspense fallback={null}>
                                      <SubagentView session={session} subagent={viewed} />
                                    </Suspense>
                                  )}
                                  {!viewed && !historyLoading && (
                                    <RailSlot
                                      session={session}
                                      items={history.visibleItems}
                                      view={scroller}
                                      log={history.log}
                                      atEnd={!history.jump}
                                      onGo={history.jumpToMessage}
                                    />
                                  )}
                                  <TaskConversation
                                    session={session}
                                    viewed={!!viewed}
                                    scrollerRef={scroller}
                                    logRef={history.log}
                                    toward={history.toward}
                                    onConversationPointerDown={panels.onConversationPointerDown}
                                    onConversationClick={panels.onConversationClick}
                                    scrollHandlers={history.scrollHandlers}
                                    seeking={history.seeking}
                                    historyLoading={historyLoading}
                                    historyRequest={historyRequest}
                                    historyGeneration={historyGeneration}
                                    historyItemSeq={historyItemSeq}
                                    snapshotSeq={snapshotSeq}
                                    windowReset={history.windowReset}
                                    visibleStart={history.visibleStart}
                                    compactWindow={compactWindow}
                                    visibleItems={history.visibleItems}
                                    transcriptItems={transcriptItems}
                                    liveItems={liveItems}
                                    knownIds={history.knownIds}
                                    visibleInteractions={history.visibleInteractions}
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
                                    onOpenTurnChanges={panels.openTurnChanges}
                                    onOpenChanges={panels.openChanges}
                                    chooseFork={chooseFork}
                                    chooseRewind={chooseRewind}
                                    chooseEdit={chooseEdit}
                                    rewindAt={rewindAt}
                                    onCloseRewind={() => setRewindAt(null)}
                                    editError={editError}
                                    fork={fork}
                                    onCloseFork={() => setFork(null)}
                                    onSessionUpdate={onSessionUpdate}
                                    cards={cards}
                                    carded={carded}
                                    onRemoveLingering={(id) => setLingering((l) => l.filter((x) => x.id !== id))}
                                    onInteractionUpdate={onCardDecided}
                                    cutCall={cutCall}
                                    why={why}
                                    failureDetail={failureDetail}
                                    onExplain={explain}
                                  />
                                  <QuoteBar
                                    view={scroller}
                                    onQuote={canQuote ? (text) => explain(text, 'quote') : undefined}
                                    onAside={canAskAside ? (text) => explain(text, 'aside') : undefined}
                                  />
                                </ChartPinsContext.Provider>
                              </div>

                              {/* The floating control plane: the dock overlaps the transcript's foot by 40px and fades it out beneath the composer. */}
                              {/* A press here leaves the side panels open: the next message or command about them is typed here. */}
                              <div
                                ref={dock}
                                onInput={workOn}
                                className="transcript-dock -mt-10 w-full shrink-0 px-3 pt-10 pb-3 sm:px-4 md:px-6"
                              >
                                {/* The count line sits just above the composer, in the overlap, so it moves neither; "Jump to bottom" is an arrow at its end. */}
                                <div className="pointer-events-none absolute inset-x-0 top-0 flex h-8 items-center gap-2 px-3 sm:px-4 md:px-6 pointer-coarse:-top-1 pointer-coarse:h-11 *:pointer-events-auto max-sm:has-data-next-thread:[&_[data-counts]]:hidden max-sm:has-data-status:[&_[data-next-thread]]:max-w-1/2">
                                  <CountLine
                                    line={line}
                                    session={session}
                                    counts={counts}
                                    showCounts={!columnShown}
                                    hidden={countsHidden}
                                    error={history.locateError}
                                    jump={history.jump && !viewed}
                                    onJump={history.jumpToBottom}
                                    onOpen={openSection}
                                  />
                                  {replied && !viewed && !session.interactions.some(awaitsUser) && (
                                    <NextThread after={session.id} scroller={scroller} onWork={workOn} />
                                  )}
                                  <Schedules snapshot={session.schedules} open={session.open} />
                                </div>
                                {history.locateError && (
                                  <div
                                    ref={history.locateNote}
                                    tabIndex={-1}
                                    role="alert"
                                    className="mb-2 flex items-start gap-2 rounded-md bg-raised py-1.5 pr-1.5 pl-3 text-caption text-warning shadow-raised outline-hidden"
                                  >
                                    <span className="min-w-0 flex-1 py-0.5">{history.locateError}</span>
                                    <Button
                                      size="icon-sm"
                                      aria-label="Dismiss"
                                      className="text-muted"
                                      onClick={() => history.setLocateError('')}
                                    >
                                      <X />
                                    </Button>
                                  </div>
                                )}
                                {/* A request out of view (a subagent fills the pane, or the conversation is scrolled away) still shows here; Show brings it back. */}
                                <WaitingLine
                                  waiting={
                                    viewed
                                      ? session.interactions.filter(awaitsUser)
                                      : history.jump
                                        ? session.interactions.filter(carded)
                                        : NO_WAITING
                                  }
                                  subagents={session.subagents}
                                  onShow={() => {
                                    if (viewed) backToThread();
                                    history.scrollToBottom();
                                  }}
                                />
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
                                  waiting={!active}
                                />
                              </div>
                            </div>

                            {columnMounted && <WorkColumn hidden={!columnShown}>{sections}</WorkColumn>}
                            {workSheet && (
                              <Sheet
                                open={workSheet.open}
                                onOpenChange={(o) => !o && setWorkSheet({ open: false })}
                                onClosed={() => setWorkSheet(null)}
                                side="right"
                                label="Work"
                                className={cn(
                                  'w-full max-w-none bg-canvas',
                                  !narrow && 'w-[min(var(--spacing-panel),100vw)]',
                                )}
                              >
                                <WorkColumn sheet onClose={leaveWorkSheet}>
                                  {sections}
                                </WorkColumn>
                              </Sheet>
                            )}
                            <TaskSidePanels
                              session={session}
                              project={project}
                              active={active}
                              sheetOpen={sheetOpen}
                              expanded={expanded}
                              onExpand={onExpand}
                              sidePanelInline={sidePanelInline}
                              onSheet={onSheet}
                              evidence={
                                <FinishEvidence
                                  evidence={turnEvidence.evidence}
                                  error={turnEvidence.error}
                                  open={evidenceAsked || !totals}
                                  items={liveItems}
                                  onShowOutput={panels.showOutput}
                                />
                              }
                              panels={panels}
                            />
                          </TaskColumns>
                        </SpecProvider>
                      </GitLabItemsContext.Provider>
                    </SubagentScope>
                  </TempRootContext.Provider>
                </ArtifactsRevisionContext.Provider>
              </ScrollerContext.Provider>
            </PreviewContext.Provider>
          </WorkdirContext.Provider>
        </SessionContext.Provider>
      </FileReferencesProvider>
    );
  },
  (prev, next) => (!!next.leaving && prev.session === next.session) || sameFacts(prev, next),
);

/** What the links section reads of the Thread itself. */
const sameQueue = (a: SessionDetail, b: SessionDetail) =>
  a.id === b.id && a.state === b.state && sameData(a.queue ?? [], b.queue ?? []);

const NO_WAITING: Interaction[] = [];

/**
 * Keeps the reader's place in the conversation when its width changes (the work column or a panel opening or
 * closing): the first item in view stays where it was. A view pinned to the bottom stays there (useTaskHistory).
 */
function useKeepPlace(scrollerRef: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let anchor: { node: Element; offset: number } | null = null;
    let width = el.clientWidth;
    let frame = 0;
    const pinned = () => el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    const pick = () => {
      frame = 0;
      anchor = null;
      // At the bottom nothing is measured: the view stays there, and a streaming reply scrolls it on every line.
      if (pinned()) return;
      const view = el.getBoundingClientRect();
      for (const node of el.querySelectorAll('[data-history-anchor], [data-history-items], [id^="item-"]')) {
        const r = node.getBoundingClientRect();
        if (!r.height || r.bottom <= view.top) continue;
        if (r.top < view.bottom) anchor = { node, offset: r.top - view.top };
        break;
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(pick);
    };
    pick();
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (anchor?.node.isConnected)
        el.scrollTop += anchor.node.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
      pick();
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [scrollerRef]);
}

/** The row under a new Thread's composer: where the Thread will run (PlacePicker) and when it starts (StartPicker). A Thread's branch and time split are on the composer's control row. */
function ComposerFoot({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // A phone gives the start a line of its own when it does not fit beside the place.
    <div
      data-composer-foot=""
      className="flex h-8 min-w-0 items-center gap-1 pt-1.5 pointer-coarse:h-13 max-sm:h-auto max-sm:min-h-8 max-sm:flex-wrap max-sm:pointer-coarse:h-auto max-sm:pointer-coarse:min-h-13 max-sm:pointer-coarse:gap-y-2 empty:hidden"
    >
      {children}
    </div>
  );
}

const noRename = () => {};

/**
 * A new Task before its first message: nothing exists on the service yet, so there is no
 * state, Changes or menu, only the Project's badge and a composer on the Project's
 * defaults. `onSend` creates the Task and delivers the message (App `createTask`).
 */
export function NewTaskPane({
  project,
  defaults,
  onSend,
  onNotice,
  onLeave,
  leading,
}: Readonly<{
  project: Project;
  defaults: TaskDefaults;
  /** Creates the Thread and sends its first message, or starts it from an open issue (`StartIssue`). */
  onSend: (projectId: string, first: FirstMessage, issue?: Parameters<StartIssue>[1]) => Promise<string>;
  onNotice: (text: string) => void;
  /** Leaves the empty draft for Home (Esc in its composer). */
  onLeave?: () => void;
  leading?: ReactNode;
}>) {
  const { meta, settings } = useApp();
  const [session, setSession] = useState<SessionDetail>(() => ({
    id: '',
    project_id: project.id,
    provider: defaults.provider,
    name: '',
    title: '',
    workdir: project.dir,
    conversation_id: '',
    model: defaults.model,
    last_model: '',
    effort: defaults.effort,
    context_size: defaults.context_size,
    mode: defaults.mode,
    // The launch starts Interactive unless the draft's Execution mode chooses Autopilot.
    execution: { known: true, mode: 'interactive' },
    stage: 'active',
    state: 'idle',
    open: false,
    pending: 0,
    subagents_running: 0,
    background_tasks_running: 0,
    state_detail: '',
    queued: 0,
    queue_paused: false,
    queue: [],
    history: 'loaded',
    turn_timings: [],
    seq: -1,
    created_at: '',
    updated_at: '',
    capabilities: provider(meta, defaults.provider)?.capabilities ?? {
      cancel: false,
      permissions: false,
      questions: false,
      session_diff: false,
      history: false,
      context_size: false,
      import: false,
      usage: false,
      titles: false,
    },
    items: [],
    interactions: [],
    subagents: [],
    history_truncated: false,
    last_submission: null,
  }));
  // The defaults change once a provider that was slow to start has answered. What the owner chose meanwhile stays.
  const [from, setFrom] = useState(defaults);
  if (from !== defaults) {
    setFrom(defaults);
    setSession((d) => ({
      ...d,
      ...(d.model === from.model && {
        provider: defaults.provider,
        model: defaults.model,
        effort: defaults.effort,
        context_size: defaults.context_size,
      }),
      mode: d.mode === from.mode ? defaults.mode : d.mode,
      capabilities: provider(meta, defaults.provider)?.capabilities ?? d.capabilities,
    }));
  }
  const onSettings = useCallback((s: SessionSummary) => setSession((d) => ({ ...d, ...s })), []);
  // The Project's spec tool: offered (or offered to set up) before the first message.
  const spec = useSpec({ projectId: project.id, projectName: project.name });
  // Where the Thread runs: chosen at the composer's foot, applied by the first message.
  const placeable = !project.no_git && (['worktree', 'branch', 'switch'] as const).some((o) => offers(project, o));
  const [pickedPlace, setPlace] = useState<ThreadPlace | null>(null);
  // A spec step starts where its files are.
  const besideSpecs = spec.choice === 'accept' && !!spec.state?.local_only;
  const place = pickedPlace ?? (besideSpecs ? FOLDER : defaultPlace(project, settings));
  const placed = placeable && place.mode !== 'current';
  // The Thread it starts after; '' starts it at once.
  const [after, setAfter] = useState('');
  const { sessions } = useContext(TaskList);
  // The service refuses one that is gone, so the choice goes with it.
  if (after && !sessions.some((s) => s.id === after && s.stage !== 'archived')) setAfter('');
  // The @ picker lists the branch the Thread will run on.
  const filesBase = !placed
    ? undefined
    : place.mode === 'worktree'
      ? (place.branch ?? (place.remote && place.base ? `origin/${place.base}` : place.base))
      : place.mode === 'switch'
        ? place.branch
        : undefined;
  const placeIn = (first: FirstMessage) => ({
    ...first,
    ...(placed && { place }),
    ...(after && { startAfter: after }),
  });
  const issues = useOpenIssues({
    project,
    place,
    setPlace,
    after,
    onStart: (first, issue) => onSend(project.id, placeIn(first), issue),
    onNotice,
  });
  const ticked = issues.chosen.length;
  // Read at the send, so a render of the list leaves the composer's props as they are.
  const send = useRef<NewTask['send']>(async () => false);
  useLayoutEffect(() => {
    send.current = async (first) => {
      if (ticked) return issues.start(first);
      await onSend(project.id, placeIn(first));
      return true;
    };
  });
  const newTask = useMemo(
    () => ({
      projectId: project.id,
      ...(filesBase ? { filesBase } : {}),
      ...(project.scratch ? { noFiles: true } : {}),
      send: (first: FirstMessage) => send.current(first),
      issues: ticked,
      onLeave,
    }),
    [project.id, project.scratch, onLeave, filesBase, ticked],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col animate-rise">
      <header className={BAR_ROW}>
        <div className={BAR_BOX}>
          {leading}
          <ProjectBadge badge={project.badge} />
          <h1 className="min-w-0 truncate text-title text-ink">{`New thread in ${project.name}`}</h1>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="flex w-full flex-col gap-6 px-3 pt-6 pb-16 sm:px-4 md:px-6">
          {issues.shown ? <OpenIssuesList control={issues} /> : <NewTaskIntro />}
        </div>
      </div>
      <div className="transcript-dock -mt-10 w-full shrink-0 px-3 pt-10 pb-4 sm:px-4 md:px-6">
        <OpenIssuesNotes control={issues} />
        <SpecContext.Provider value={spec}>
          <Composer session={session} onRename={noRename} onSessionUpdate={onSettings} newTask={newTask} />
        </SpecContext.Provider>
        <ComposerFoot>
          {placeable ? (
            <DraftPlaceFoot
              project={project}
              place={place}
              onPlace={(next) => {
                issues.keepPlace();
                setPlace(next);
              }}
            />
          ) : (
            <PlaceFoot session={session} project={project} />
          )}
          <StartPicker projectId={project.id} after={after} onAfter={setAfter} />
        </ComposerFoot>
      </div>
    </div>
  );
}
