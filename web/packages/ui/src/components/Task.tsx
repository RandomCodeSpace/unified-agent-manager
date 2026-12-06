import { useApi } from '../ApiContext';
import { planKey } from '../lib/richMarkdown';
import {
  AppWindow,
  ArrowDown,
  ChartLine,
  ChevronRight,
  CircleStop,
  Ellipsis,
  ExternalLink,
  Pencil,
  Plug,
  SquareTerminal,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  Suspense,
  lazy,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Contained } from './VisualBoundary';
import { flushSync } from 'react-dom';
import {
  LIVE,
  describeError,
  type Badge,
  isStatus,
  newRequestId,
  provider,
  readOnly,
  stageLabel,
  taskName,
  type Changes as ChangesData,
  type HistoryPage,
  type Interaction,
  type Item,
  type Project,
  type SessionDetail,
  type SessionState,
  type SessionSummary,
  type TaskDefaults,
  type ThreadPlace,
  type TodoView,
} from '../api';
import { sameOutsideTranscript, type AgentTranscript, type HistoryRequest } from '../state';
import { historyPage } from '../lib/historyArchive';
import { ArtifactsContext, ArtifactsRevisionContext, PreviewContext, TempRootContext } from '../lib/previewContext';
import {
  askShown,
  awaitsUser,
  completedChanges,
  interruptedCall,
  rerunRequest,
  transcriptWindowStart,
  windowInteractions,
} from '../lib/transcript';
import { outcomeFailures, showsFinish, shownState } from '../lib/tasks';
import { lastTurnContradicted } from '../lib/receipts';
import { isRealUserTurn, turnBusy } from '../lib/turnState';
import { stopWords } from '../lib/stop';
import { UNKNOWN_FAILURE_SENTENCE, failureNoticeItem, failureWords } from '../lib/failure';
import type { ChangesPlace, ChangesTurn } from './Changes';
import { SetUpGitButton } from './SetUpGitButton';
import {
  BAR_ROW,
  BAR_BOX,
  Dot,
  DOT_TONE,
  GitHubMark,
  GitLabMark,
  INTERRUPTED_TEXT,
  InlineName,
  Note,
  ProjectBadge,
  ReplyContext,
  SessionContext,
  Spinner,
  STATE_LABELS,
  StateLabel,
  Summary,
  type StatusWord,
  TaskTitle,
  TranscriptSkeleton,
  useApp,
  useMedia,
  WorkdirContext,
} from './common';
import { byCodeUnit } from '../lib/order';
import { autopilotAction } from '../lib/composer';
import { mainCall, parentMap } from '../lib/subagents';
import { PHONE } from './ui/dialog';
import { Popover } from './ui/popover';
import { Appear } from './ui/appear';
import { Collapse, EXIT_MS, usePresence } from './ui/collapse';
import { Composer, type Answering, type FirstMessage } from './Composer';
import { HistoryStatus } from './PreviousSessions';
import { InteractionCard } from './Interactions';
import { useLinks } from './Messages';
import { SubagentScope } from './Subagents';
import { CommandOutputPanel, type CommandOutput } from './CommandOutput';
const SubagentBar = lazy(() => import('./SubagentView').then((m) => ({ default: m.SubagentBar })));
const SubagentView = lazy(() => import('./SubagentView').then((m) => ({ default: m.SubagentView })));
import { DraftPlaceFoot, PlaceFoot } from './PlacePicker';
import { away, ChangesButton, FinishEvidence, SinceYouLeft, useTurnEvidence } from './Finish';
import { HandoffCard, InterruptedCard } from './Handoff';
import { canRename, taskMenuItems, useTaskActions } from './taskActions';
import { Transcript } from './Transcript';
const McpTaskDialog = lazy(() => import('./McpTask').then((m) => ({ default: m.McpTaskDialog })));
const ForkPicker = lazy(() => import('./Fork').then((m) => ({ default: m.ForkPicker })));
import { RewindHold, RewindPanel } from './Rewind';
import type { Editing } from './EditResend';
import { CUT } from './Details';
import { Schedules } from './Schedules';
import { StatusLine, statusLine, stripHasAgents, stripHasTodos } from './StatusLine';
import { WaitingLine } from './WaitingLine';
import { FileReferencesProvider } from './FileReferences';
import { registerRealWorkdir } from '../lib/markdown';
import { useFilePreview } from '../lib/useFilePreview';
const FilePreview = lazy(() => import('./FilePreview').then((m) => ({ default: m.FilePreview })));
import { HistoryAnchor } from './HistoryAnchor';
import { Button, buttonVariants } from './ui/button';
import { Menu, type ActionItem } from './ui/menu';
import { Tip } from './ui/tooltip';

// Go to file and the file panel load apart from the Thread: with their first opening, or once an open
// Thread is idle. The module, once here, is rendered directly: it never suspends, so an open never
// waits for React's fallback throttle (about 300 ms) the lazy wrappers incur on their first render.
/** The lazy side panels that have rendered once: a lazy wrapper's first render suspends, to an empty fallback. */
const lazyShown = new Set<'changes' | 'charts' | 'artifacts'>();
import {
  blockTone,
  CHIP_CLASS,
  GitLabItemsContext,
  itemLabel,
  KindGlyph,
  PipelineChip,
  stateBlocks,
  useGitLabOrigin,
  type GitLabItems,
} from './GitLabStrip';
import type { GitLabRef } from '../lib/gitlabRefs';
import { Blocks } from './ui/blocks';
import { cn } from '../lib/cn';
// Open surface cards refetch on the `surface` event's version.
import { SurfaceVersions } from '../lib/surface';
import { uamText } from './ui/uam';
const NO_SURFACES: Readonly<Record<string, number>> = {};
/** The Changes sheet brings the diff library: it loads with the first sheet opened, or in the idle time after a Task renders. */
const ChangesSheet = lazy(() =>
  import('./Changes').then((m) => {
    lazyShown.add('changes');
    return { default: m.ChangesSheet };
  }),
);
/** The pinned charts load with their first opening, never with the Task. */
const PinnedChartsPanel = lazy(() =>
  import('./Chart').then((m) => {
    lazyShown.add('charts');
    return { default: m.PinnedChartsPanel };
  }),
);
const ArtifactsPanel = lazy(() =>
  import('./Artifacts').then((m) => {
    lazyShown.add('artifacts');
    return { default: m.ArtifactsPanel };
  }),
);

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
  onHistoryReset: () => void;
  sheetOpen: boolean;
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
  spawnedBy?: { id: string; name: string; badge?: Badge };
  /** When the owner last had the Task on screen, before this visit; "Since you left" counts from it. */
  since?: string;
  /** The name of the Task whose last message this one runs again (`rerun_of`); empty when that Task is gone or unnamed. */
  rerunOf?: string;
  /** The subagent shown in the Conversation pane in the Thread's place (`#task=…&agent=…`), and the way to show one or (null) go back. */
  subagent?: string | null;
  onSubagent: (agentId: string | null) => void;
  /** Outgoing frozen snapshot being held inert while another Thread loads: skip re-rendering it before unmount. */
  leaving?: boolean;
}

/** Distance from the bottom, in px, under which the view counts as "at the bottom". */
const BOTTOM_SLACK = 32;
/** 2-phase mount: short/legacy threads render in one pass; compact-v1 and long threads paint the bottom viewport first, then fill the rest. */
const INITIAL_MOUNT_ITEMS = 40;
const INITIAL_MOUNT_LEGACY_ITEMS = 60;
const INITIAL_MOUNT_TURNS = 1;
const INITIAL_MOUNT_CHARS = 1200;

function initialTailStart(items: Item[], floor: number, compactWindow: boolean): number {
  const minItems = compactWindow ? INITIAL_MOUNT_ITEMS : INITIAL_MOUNT_LEGACY_ITEMS;
  if (items.length - floor <= minItems) return floor;
  let turns = 0;
  let chars = 0;
  for (let i = items.length - 1; i > floor; i--) {
    chars += items[i].text?.length ?? 0;
    if (isRealUserTurn(items[i])) {
      turns++;
      if (turns >= INITIAL_MOUNT_TURNS && (chars >= INITIAL_MOUNT_CHARS || items.length - i >= 16)) return i;
    }
  }
  return floor;
}
/** iOS WebKit: a scroll-position write under a finger or during momentum fights the scroller and jumps. */
const TOUCH_WEBKIT = typeof CSS !== 'undefined' && CSS.supports('-webkit-touch-callout', 'none');
/** The gap left above a row the view lands on. */
const LAND_MARGIN = 16;

/** The title's width the header keeps before its buttons get their labels: a longer title truncates. */
const TITLE_ROOM = { min: 112, max: 400 };

/**
 * How much the header has room for, by its width and the title's own width: everything (`wide`);
 * the header buttons as icons (`snug`); and, `tight`, Charts and
 * Terminal folded into the actions menu as on a phone. The title comes first: its width (up to
 * 400px) is kept before any button label, so a side panel drops the labels instead of cutting the
 * title to "Fix …". 0 is unmeasured: everything.
 */
export function headerRoom(width: number, title = 0): 'wide' | 'snug' | 'tight' {
  if (!width) return 'wide';
  const rest = width - Math.min(Math.max(title, TITLE_ROOM.min), TITLE_ROOM.max);
  if (rest >= 720) return 'wide';
  return rest >= 460 ? 'snug' : 'tight';
}

interface HeaderProps {
  leading?: ReactNode;
  /** The Task, read for its summary alone: the comparator below holds the header through frames that change nothing else. */
  session: SessionDetail;
  project: Project | undefined;
  state: SessionState;
  changes: ChangesData | null;
  evidenceAvailable: boolean;
  evidenceError: string;
  /** What the finished turn's own record shows failed ("tests fail, a claim contradicted"), for the chip's hover only; '' when nothing did. */
  failures: string;
  /** Why a failed Thread failed (lib/failure), for the chip's hover. */
  failureCause?: string;
  sheetOpen: boolean;
  onOpenChanges: () => void;
  chartsOpen: boolean;
  onToggleCharts: () => void;
  artifactsOpen: boolean;
  onToggleArtifacts: () => void;
  terminal: boolean;
  terminalOpen: boolean;
  onTerminal: (projectId: string) => void;
  onMcp: (open: boolean) => void;
  /** The Thread that started this one, as the trail's first crumb (`session.spawned_by`): its name, undefined once it is gone, and its Project's badge. */
  spawnerName?: string;
  spawnerBadge?: Badge;
}

/**
 * The header's state in words, the same few as the Thread list's (lib/tasks taskStatus); who stopped it, a phase or the
 * finished turn's failures are its detail, never another state. The bar says it by its fill and its name; a phone, which
 * has no sidebar beside it, also shows the glyph after the title.
 */
function headerState(
  session: SessionSummary,
  state: SessionState,
  failures: string,
  failureCause?: string,
): { word: string; detail?: string; icon?: ReactNode } {
  let detail = session.state_detail && session.state !== 'failed' ? session.state_detail : undefined;
  let word = STATE_LABELS[state];
  let icon: ReactNode;
  // "Stopped", with what stopped it when it was not you (lib/stop).
  const stop = state === 'cancelled' ? stopWords(session) : null;
  // Working is a still dot in its tone: the one moving mark in the pane is the strip's live line.
  if (turnBusy(state)) icon = <span aria-hidden="true" className="mx-1 size-1.5 rounded-full bg-accent" />;
  if (state === 'working' && session.budget?.wrapping_up) {
    detail = 'Wrapping up: budget reached, tools are denied and the agent is writing a handoff';
  } else if (stop) {
    word = stop.short;
    detail = stop.title;
    if (stop.notYours) icon = <CircleStop aria-hidden="true" className="size-3.5 text-warning" />;
  } else if (state === 'closed' && session.not_started) {
    // A new branch is closed only until its first message.
    detail = 'Branched; starts with your first message';
  } else if (state !== session.state) {
    detail = `${session.subagents_running} ${session.subagents_running === 1 ? 'subagent' : 'subagents'} running`;
  } else if (state === 'completed' && failures) {
    detail = failures;
  } else if (state === 'failed') {
    // Why it failed, when known (lib/failure); its own text stays in the conversation.
    detail = failureCause ?? failureWords(session)?.cause;
  }
  return { word, detail, icon };
}

/** The Thread that started this one (`spawned_by`), as the trail's first crumb, then "›"; on a phone a "…" menu holds it. */
function ParentCrumb({
  id,
  name,
  badge,
  phone,
}: Readonly<{ id: string; name?: string; badge?: Badge; phone: boolean }>) {
  const actions = useTaskActions();
  const open = () => actions.select(id);
  let crumb: ReactNode;
  // A Thread that is gone is only said to have been.
  if (name === undefined) crumb = <span className="shrink-0 px-1.5 text-ui text-muted">Another thread</span>;
  else if (phone) {
    crumb = (
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <Button size="icon" aria-label="Show the thread that started this one" className="shrink-0 text-muted" />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Content align="start" className="max-w-72">
          <Menu.Item onClick={open}>
            <span className="truncate">{name || 'Untitled thread'}</span>
          </Menu.Item>
        </Menu.Content>
      </Menu.Root>
    );
  } else {
    crumb = (
      <Tip label={`Started by ${name || 'an untitled thread'}. Open it`}>
        <Button
          variant="ghost"
          size="sm"
          className="flex min-w-0 max-w-60 shrink justify-start px-1.5 font-normal pointer-coarse:min-h-11"
          onClick={open}
        >
          {badge && <ProjectBadge badge={badge} />}
          <span className="truncate">{name || 'Untitled thread'}</span>
        </Button>
      </Tip>
    );
  }
  return (
    <span className="-ml-1.5 flex min-w-0 shrink items-center gap-0.5">
      {crumb}
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
    </span>
  );
}

/** The branch link's mark: GitHub's or GitLab's by its address (GitLab's tree paths have `/-/`), a plain external link otherwise. */
function BranchLinkIcon({ href }: Readonly<{ href: string }>) {
  if (href.startsWith('https://github.com/')) return <GitHubMark />;
  if (/^https:\/\/[^/]*gitlab/i.test(href) || href.includes('/-/')) return <GitLabMark />;
  return <ExternalLink />;
}

/**
 * The branch link's place once GitLab knows the branch's work: its merge request (the newest open one, with "+N" for the
 * others; all merged or closed: the newest) as a link to it in GitLab, and the branch's pipeline chip, which opens its jobs;
 * nothing for neither. `compact` (a folded header) keeps the glyph, the number and one dot in the state's tone.
 */
export function BranchGitLab({ compact }: Readonly<{ compact: boolean }>) {
  const state = useContext(GitLabItemsContext)?.state;
  if (!state) return null;
  const order = [...(state.merge_requests ?? [])].sort(
    (a, b) => Number(b.state === 'opened') - Number(a.state === 'opened') || b.iid - a.iid,
  );
  const top = order[0];
  const more = order.length - 1;
  const ref = (iid: number): GitLabRef => ({ kind: 'mr', id: iid });
  const words = (mr: typeof top) =>
    stateBlocks(mr)
      .map((b) => b.title)
      .join(', ');
  const label =
    top &&
    `${itemLabel(ref(top.iid), true)}: ${words(top)}${more ? `. ${more} more merge request${more > 1 ? 's' : ''}` : ''}`;
  return (
    <>
      {top && (
        <Tip
          label={
            <>
              {order.map((mr) => (
                <div key={mr.iid}>{`!${mr.iid} · ${mr.title} · ${words(mr)}`}</div>
              ))}
            </>
          }
        >
          <a
            id="branch-gitlab"
            href={top.web_url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            className={cn(buttonVariants({ size: 'xs' }), CHIP_CLASS, 'shrink-0', compact && 'pr-0')}
          >
            <KindGlyph r={ref(top.iid)} draft={top.draft} className="size-3" />
            <span className="font-semibold">!{top.iid}</span>
            {more > 0 && <span className="tabular-nums text-muted">+{more}</span>}
            {compact ? (
              <Dot tone={DOT_TONE[blockTone(top.state)]} className="mr-1.5 size-1.5" />
            ) : (
              <Blocks items={stateBlocks(top)} />
            )}
          </a>
        </Tip>
      )}
      <PipelineChip compact={compact} />
    </>
  );
}

/** The Thread's 44px header: its name and state, the Changes, Branch link, Charts and Terminal controls, and its actions menu. The branch is on the composer's control row (PlaceFoot). */
/** The header's state chip: a read-only Thread's stage, else the state unless a request's card or the composer's question already says it (`askShown`). */
function HeaderState({
  session,
  state,
  shown,
  phone,
}: Readonly<{
  session: SessionDetail;
  state: HeaderProps['state'];
  shown: ReturnType<typeof headerState>;
  phone: boolean;
}>) {
  if (readOnly(session)) {
    const settled = session.stage === 'settled';
    return <StateLabel status={settled ? 'Settled' : 'Archived'} className={settled ? 'ml-1 max-sm:hidden' : 'ml-1'} />;
  }
  if (askShown(session.interactions)) return null;
  return (
    <StateLabel
      status={STATE_LABELS[state] as StatusWord}
      bare={phone}
      text={shown.word}
      icon={shown.icon}
      title={shown.detail}
      className={phone ? undefined : 'ml-1'}
    />
  );
}

const TaskHeader = memo(
  function TaskHeader({
    leading,
    session,
    project,
    state,
    changes,
    evidenceAvailable,
    evidenceError,
    failures,
    failureCause,
    sheetOpen,
    onOpenChanges,
    chartsOpen,
    onToggleCharts,
    artifactsOpen,
    onToggleArtifacts,
    terminal,
    terminalOpen,
    onTerminal,
    onMcp,
    spawnerName,
    spawnerBadge,
  }: Readonly<HeaderProps>) {
    const actions = useTaskActions();
    const renaming = actions.renaming?.id === session.id && actions.renaming.place === 'header';
    const busy = !!actions.busy[session.id];
    const name = taskName(session);
    const noGit = project?.no_git;
    // Below `sm` the title keeps the row: the state shows its glyph alone, and Charts and Terminal move into the actions menu.
    // A narrow header (side panels open beside the sidebar) drops the button labels first, then folds them too.
    const phone = useMedia(PHONE);
    const header = useRef<HTMLElement>(null);
    const titleText = useRef<HTMLHeadingElement>(null);
    const [room, setRoom] = useState<'wide' | 'snug' | 'tight'>('wide');
    useLayoutEffect(() => {
      const el = header.current;
      if (!el || typeof ResizeObserver === 'undefined') return;
      // The title's full width, also while it is truncated: a new name measures again.
      const measure = () => setRoom(headerRoom(el.clientWidth, titleText.current?.scrollWidth ?? 0));
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }, [name, renaming]);
    const labels = !phone && room === 'wide';
    const fold = phone || room === 'tight';
    const folded: ActionItem[] = [];
    const pinned = project?.charts ?? 0;
    // The server fills the Project's branch link with the Thread's branch, or origin's default one while it is not pushed.
    const branchHref = session.branch_link_url;
    const branch = session.branch ?? project?.branch;
    const branchLabel =
      session.branch_link_branch === branch
        ? `Open ${branch} on the web`
        : `${branch} is not pushed: open ${session.branch_link_branch}`;
    // The branch's merge request or pipeline takes the branch link's place (BranchGitLab); the link then moves to the menu.
    const gitlabState = useContext(GitLabItemsContext)?.state;
    const gitlabChip = !!(gitlabState?.merge_requests?.length || gitlabState?.pipeline);
    if ((fold || gitlabChip) && branchHref)
      folded.push({
        key: 'branch-link',
        label: branchLabel,
        icon: <BranchLinkIcon href={branchHref} />,
        onSelect: () => window.open(branchHref, '_blank', 'noopener,noreferrer'),
      });
    if (fold && pinned > 0)
      folded.push({
        key: 'charts',
        label: chartsOpen ? 'Close pinned charts' : `Pinned charts, ${pinned}`,
        icon: <ChartLine />,
        onSelect: onToggleCharts,
      });
    const published = session.artifacts ?? 0;
    if (fold && published > 0)
      folded.push({
        key: 'artifacts',
        label: artifactsOpen ? 'Close published pages' : `Published pages, ${published}`,
        icon: <AppWindow />,
        onSelect: onToggleArtifacts,
      });
    if (fold && terminal && project)
      folded.push({
        key: 'terminal',
        label: terminalOpen ? 'Close terminal' : 'Open terminal',
        icon: <SquareTerminal />,
        takesFocus: !terminalOpen,
        onSelect: () => onTerminal(project.id),
      });
    const items = [
      ...taskMenuItems(session, actions, 'header'),
      ...folded.map((item, i) => ({ ...item, separator: i === 0 })),
    ];
    if (session.capabilities.mcp && (session.stage ?? 'active') === 'active')
      items.push({
        key: 'mcp',
        label: 'MCP servers…',
        icon: <Plug />,
        takesFocus: true,
        separator: !folded.length,
        onSelect: () => onMcp(true),
      });
    const renamable = canRename(session, actions);
    const vcs = (!noGit || evidenceAvailable || evidenceError) && (
      <ChangesButton
        changes={changes}
        label={!phone}
        compact={!labels}
        sheetOpen={sheetOpen}
        evidenceAvailable={evidenceAvailable}
        onOpen={onOpenChanges}
      />
    );
    // The state is the card's still fill and its name (DESIGN.md Thread header); a read-only Thread's stage chip stands for it.
    const shown = headerState(session, state, failures, failureCause);
    const word = readOnly(session) ? stageLabel(session) : shown.word;

    return (
      <header ref={header} className={BAR_ROW}>
        <div role="group" aria-label={`State: ${word}`} className={BAR_BOX}>
          {leading}
          <div className="group/title flex min-w-28 flex-1 items-center gap-1.5">
            {session.spawned_by && (
              <ParentCrumb id={session.spawned_by} name={spawnerName} badge={spawnerBadge} phone={phone} />
            )}
            {project && <ProjectBadge badge={project.badge} />}
            {renaming ? (
              <InlineName
                initial={session.name}
                label="Thread name"
                className="h-8 max-w-md text-title"
                onSave={(v) => void actions.rename(session.id, v)}
                onCancel={actions.cancelRename}
              />
            ) : (
              <h1
                ref={titleText}
                className="min-w-0 truncate text-title text-ink"
                title={name || undefined}
                onDoubleClick={() => renamable && actions.startRename(session.id, 'header')}
              >
                <TaskTitle session={session} />
              </h1>
            )}
            {/* The state, in the Thread list's label (StateLabel). A phone keeps the glyph alone, and a Settled Thread says so in its composer row, so the squeezed title keeps the room. */}
            <HeaderState session={session} state={state} shown={shown} phone={phone} />
            {/* A Task action in flight is words: nothing in the header turns. */}
            {busy && <output className="shrink-0 text-caption text-muted">Updating…</output>}
            {/* The pencil keeps its slot after the state chip and only fades in when the title is hovered or it is focused: nothing beside it moves. */}
            {renamable && !renaming && (
              <Tip label="Rename">
                <Button
                  size="icon"
                  aria-label="Rename thread"
                  className="shrink-0 text-muted opacity-0 transition-opacity duration-100 group-hover/title:opacity-100 focus-visible:opacity-100 max-sm:hidden"
                  onClick={() => actions.startRename(session.id, 'header')}
                >
                  <Pencil />
                </Button>
              </Tip>
            )}
          </div>
          {/* The Changes control and its evidence cue, beside the title. */}
          {noGit ? (
            <>
              <Popover.Root>
                <Popover.Trigger render={<Button id="no-git" size="md" className="px-2 text-warning" />}>
                  <TriangleAlert />
                  <span className="max-sm:sr-only">
                    {noGit === 'not_installed' ? 'Git not installed' : 'Not a Git repository'}
                  </span>
                </Popover.Trigger>
                <Popover.Content className="w-80 gap-2">
                  <Popover.Title>
                    {noGit === 'not_installed' ? 'Git is not installed' : 'Not a Git repository'}
                  </Popover.Title>
                  <Popover.Description>
                    {noGit === 'not_installed' ? (
                      'The server has no git in a standard location'
                    ) : (
                      <>
                        <code className="font-mono text-code-sm break-all">{session.workdir}</code> is not in a Git
                        repository
                      </>
                    )}
                    , so this Thread has no Changes view.
                  </Popover.Description>
                  {noGit === 'not_repository' && <SetUpGitButton session={session} />}
                </Popover.Content>
              </Popover.Root>
              {vcs}
            </>
          ) : (
            <div role="group" aria-label="Version control" className="flex shrink-0 items-center">
              {vcs}
            </div>
          )}
          {gitlabChip ? (
            <BranchGitLab compact={fold} />
          ) : (
            branchHref &&
            !fold && (
              <Tip label={branchLabel}>
                <a
                  id="branch-link"
                  href={branchHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={branchLabel}
                  className={buttonVariants({ size: 'icon-md', className: 'text-muted' })}
                >
                  <BranchLinkIcon href={branchHref} />
                </a>
              </Tip>
            )
          )}
          {pinned > 0 && !fold && (
            <Tip label={`Charts pinned to ${project?.name ?? 'the project'}`}>
              <Button
                id="charts-link"
                size="md"
                aria-pressed={chartsOpen}
                aria-label={`Pinned charts, ${pinned}`}
                className="px-2 text-muted"
                onClick={onToggleCharts}
              >
                <ChartLine />
                {labels && <span>Charts</span>}
                <span className="tabular-nums text-ink">{pinned}</span>
              </Button>
            </Tip>
          )}
          {published > 0 && !fold && (
            <Tip label="Pages this thread published">
              <Button
                id="artifacts-link"
                size="md"
                aria-pressed={artifactsOpen}
                aria-label={`Published pages, ${published}`}
                className="px-2 text-muted"
                onClick={onToggleArtifacts}
              >
                <AppWindow />
                {labels && <span>Pages</span>}
                <span className="tabular-nums text-ink">{published}</span>
              </Button>
            </Tip>
          )}
          {terminal && project && !fold && (
            <Tip label={`Terminal in ${project.name}`}>
              <Button
                id="terminal-link"
                size="md"
                aria-pressed={terminalOpen}
                aria-label="Terminal"
                className="px-2 text-muted"
                onClick={() => onTerminal(project.id)}
              >
                <SquareTerminal />
                {labels && <span>Terminal</span>}
              </Button>
            </Tip>
          )}
          <Menu.Root modal={false}>
            <Menu.Trigger render={<Button size="icon-md" aria-label="Thread actions" className="text-muted" />}>
              <Ellipsis />
            </Menu.Trigger>
            <Menu.Content align="end">
              <Menu.Actions items={items} />
            </Menu.Content>
          </Menu.Root>
        </div>
      </header>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof HeaderProps)[]).every(
      (key) => a[key] === b[key] || (key === 'session' && sameOutsideTranscript(a.session, b.session)),
    ),
);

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
    sidePanelInline,
    onSheet,
    changesRequest,
    terminalOpen,
    onTerminal,
    onSessionUpdate,
    onInteractionUpdate,
    leading,
    spawnedBy,
    since,
    rerunOf,
    subagent,
    onSubagent,
  }: Readonly<Props>) {
    const api = useApi();
    const { dispatch, meta, settings } = useApp();
    const tempRoot = meta?.temp_root;
    const tempAlias = meta?.temp_root_aliases?.[0];
    const tempRoots = useMemo(
      () => ({ temp_root: tempRoot, temp_root_aliases: tempAlias ? [tempAlias] : undefined }),
      [tempRoot, tempAlias],
    );
    const actions = useTaskActions();
    const [changes, setChanges] = useState<ChangesData | null>(null);
    const [changesError, setChangesError] = useState<string | null>(null);
    const [changesTick, setChangesTick] = useState(0);
    /** The jump-to-bottom control shows while the reader is away from the bottom. */
    const [jump, setJump] = useState(false);
    /** `jump` as last set: a scroll that does not change it must not schedule a render, which would restart a history page's render under way. */
    const jumpShown = useRef(false);
    /** The Project's pinned charts beside the conversation, a right panel like Files. */
    const [chartsOpen, setChartsOpen] = useState(false);
    /** The Thread's published pages beside the conversation, a right panel like the pinned charts. */
    const [artifactsOpen, setArtifactsOpen] = useState(false);
    const [mcpOpen, setMcpOpen] = useState(false);
    /** A command's output in its side panel; like the other right panels, it replaces them. */
    const [output, setOutput] = useState<CommandOutput | null>(null);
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
    const alive = useRef(false);
    useEffect(() => {
      alive.current = true;
      return () => {
        alive.current = false;
      };
    }, []);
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
    // A restart cut the turn while a tool call ran: its card offers Run again, which only drafts a prompt.
    const cutCall = session.state === 'interrupted' ? interruptedCall(liveItems, session.interrupted_at) : null;
    const [seed, setSeed] = useState<{ text: string } | null>(null);
    const loadCall = (itemId: string) => api.itemBody(session.id, itemId, '').then((body) => body.item);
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
    const [sinceSummary, setSinceSummary] = useState<{ text: string; ids: string[] } | null>(null);
    useEffect(() => {
      if (!sinceMark || session.history === 'loading') return;
      const controller = new AbortController();
      api.evidence(session.id, { since: sinceMark, until: opened }, controller.signal).then(
        (ev) => setSinceSummary(ev.since ?? null),
        () => {},
      );
      return () => controller.abort();
    }, [session.id, sinceMark, opened, session.history, api]);
    const latestSession = useRef(session);
    useLayoutEffect(() => {
      latestSession.current = session;
    }, [session]);
    const [windowReset, setWindowReset] = useState(0);
    const [locateError, setLocateError] = useState('');
    // Said where the reader is (above the composer) and focused, so it is heard too.
    const locateNote = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (locateError) locateNote.current?.focus({ preventScroll: true });
    }, [locateError]);
    const scroller = useRef<HTMLElement>(null);
    const previewOpened = useCallback(() => {
      setChartsOpen(false);
      setArtifactsOpen(false);
      setOutput(null);
      onSheet(false);
    }, [onSheet]);
    // Paths written through the folder's real path (symbolic links resolved) name the same files.
    registerRealWorkdir(session.workdir, session.real_workdir);
    const preview = useFilePreview(
      session.id,
      `${session.workdir}:${session.epoch}:${historyGeneration}`,
      active,
      previewOpened,
      scroller,
    );
    const closePreview = preview.close;
    useLayoutEffect(() => {
      if (sheetOpen || chartsOpen || artifactsOpen || output) closePreview(false);
    }, [sheetOpen, chartsOpen, artifactsOpen, output, closePreview]);
    // The Changes sheet can open from outside the header (a settle guard); it replaces the other panels.
    if (sheetOpen && chartsOpen) setChartsOpen(false);
    if (sheetOpen && artifactsOpen) setArtifactsOpen(false);
    if (sheetOpen && output) setOutput(null);
    const atBottom = useRef(true);
    const log = useRef<HTMLDivElement>(null);
    const lastScrollTop = useRef(0);
    const lastScrollHeight = useRef(0);
    const touching = useRef(false);
    const lastScrollAt = useRef(0);
    // A landed page moves the view the other way (its rows are anchored), which is not the reader
    // turning back: scrolling loads nothing in the opposite direction until the reader moves that way.
    const landed = useRef<'older' | 'newer' | null>(null);
    const toward = (direction: 'older' | 'newer' | null) => {
      if (landed.current !== direction) landed.current = null;
    };
    // Anchor by ID so incoming output cannot move the beginning while someone reads.
    const [firstVisible, setFirstVisible] = useState<string | undefined>(
      () => session.items[transcriptWindowStart(session.items)]?.id,
    );
    let visibleStart = firstVisible === undefined ? -1 : session.items.findIndex((it) => it.id === firstVisible);
    if (visibleStart < 0) {
      visibleStart = transcriptWindowStart(session.items);
      const next = session.items[visibleStart]?.id;
      if (next !== firstVisible) setFirstVisible(next);
    }
    if (compactWindow) visibleStart = 0;
    const [hydrated, setHydrated] = useState(
      () =>
        initialTailStart(session.items, compactWindow ? 0 : visibleStart, compactWindow) <=
        (compactWindow ? 0 : visibleStart),
    );
    useEffect(() => {
      if (hydrated) return;
      const frame = requestAnimationFrame(() => startTransition(() => setHydrated(true)));
      return () => cancelAnimationFrame(frame);
    }, [hydrated]);
    const renderStart =
      hydrated || session.history_after ? visibleStart : initialTailStart(session.items, visibleStart, compactWindow);
    const visibleItems = useMemo(() => session.items.slice(renderStart), [session.items, renderStart]);
    // The index changes with items, not with the text streamed into them.
    const knownIds = useMemo(() => session.history_index?.map((item) => item.id), [session.history_index]);
    const visibleInteractions = useMemo(
      () =>
        windowInteractions(
          session.items,
          session.interactions,
          renderStart,
          !!session.history_before,
          !!session.history_after,
        ),
      [session.items, session.interactions, session.history_before, session.history_after, renderStart],
    );

    const historyAbort = useRef<AbortController | null>(null);
    const historyLive = useRef(active);
    const historyRetryAt = useRef(0);
    /** The page before the last one that landed, read as it landed: scrolling on finds it here instead of waiting for the network. */
    const readAhead = useRef<{ before: string; page: Promise<HistoryPage | null>; controller: AbortController } | null>(
      null,
    );
    const latestItemSeq = useRef(itemSeq);
    useLayoutEffect(() => {
      latestItemSeq.current = itemSeq;
    }, [itemSeq]);
    /** The cursor whose page went to the reducer: until that renders, a handler from an earlier render still offers it. */
    const handed = useRef<string | null>(null);
    useLayoutEffect(() => {
      handed.current = null;
    }, [session.history_before, session.history_after, historyRequest]);
    useLayoutEffect(() => {
      historyLive.current = active;
      return () => {
        historyLive.current = false;
        historyAbort.current?.abort();
        historyAbort.current = null;
        readAhead.current?.controller.abort();
        readAhead.current = null;
      };
    }, [active, session.id, snapshotSeq, historyGeneration]);

    /** Starts reading the older page at `before` (a running turn's frames would leave it stale before it is needed). */
    function readOlder(before: string) {
      if (working || readAhead.current?.before === before) return;
      readAhead.current?.controller.abort();
      const controller = new AbortController();
      const page = historyPage(session.id, '', before, 'older', session.epoch, () =>
        api.history(session.id, before, controller.signal, 'older'),
      ).catch(() => null);
      readAhead.current = { before, page, controller };
    }

    /** The page read ahead for `before`, unless a frame changed the transcript's items after it was read (the reducer drops frames for items it does not hold); archive items never change. */
    async function takeReadAhead(before: string, direction: 'older' | 'newer'): Promise<HistoryPage | null> {
      const ahead = readAhead.current;
      readAhead.current = null;
      if (!ahead || direction !== 'older' || ahead.before !== before) {
        ahead?.controller.abort();
        return null;
      }
      const page = await ahead.page;
      return page && (page.archive || page.seq >= latestItemSeq.current) ? page : null;
    }
    useEffect(() => {
      if (!historyRequest?.loading) return;
      // A page commit may start the next read before passive cleanup runs.
      // Cancel only the controller owned by this request, never that next read.
      const controller = historyAbort.current;
      return () => {
        controller?.abort();
        if (historyAbort.current === controller) historyAbort.current = null;
      };
    }, [historyRequest?.loading, historyRequest?.before, historyRequest?.direction]);

    /** Resolves once no finger is down and the view has stopped moving, so a page can land without a write mid-scroll. */
    const scrollSettled = (signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (signal.aborted || (!touching.current && performance.now() - lastScrollAt.current > 150)) resolve();
          else window.setTimeout(check, 50);
        };
        check();
      });

    async function loadEarlier(
      before = session.history_before,
      synchronous = false,
      direction: 'older' | 'newer' = 'older',
    ) {
      if (
        !historyLive.current ||
        historyAbort.current ||
        before === handed.current ||
        historyRequest?.loading ||
        Date.now() < historyRetryAt.current
      )
        return null;
      const widen = direction === 'older' && visibleStart > 0 && before === session.history_before;
      // With nothing earlier, the view stays pinned: a conversation emptied for a moment (a rewind's reread) puts it
      // at its top, with nothing to read there, and it must still follow what comes next.
      if (widen || before) atBottom.current = false;
      // Rendering older history may yield between rows (a transition). HistoryAnchor reads the
      // actual visible position immediately before commit and restores it afterward. A parent
      // locate needs its target in the DOM at once, so it commits synchronously.
      const commit: (update: () => void) => void = synchronous ? flushSync : startTransition;
      if (!hydrated && direction === 'older') commit(() => setHydrated(true));
      if (widen) {
        const start = transcriptWindowStart(session.items, visibleStart);
        commit(() => setFirstVisible(session.items[start]?.id));
        return null;
      }
      if (!before) return null;
      const controller = new AbortController();
      historyAbort.current = controller;
      // A page read ahead lands in the same transition, so neither interrupts a render under way.
      const loading = () => dispatch({ type: 'history_loading', sessionId: session.id, before, direction });
      if (synchronous) loading();
      else startTransition(loading);
      const timeout = window.setTimeout(() => {
        controller.abort();
        dispatch({
          type: 'history_failed',
          sessionId: session.id,
          before,
          error: 'History took too long to load. Scroll up to retry.',
        });
      }, 10000);
      try {
        const page =
          (await takeReadAhead(before, direction)) ??
          (await historyPage(session.id, '', before, direction, session.epoch, () =>
            api.history(session.id, before, controller.signal, direction),
          ));
        if (controller.signal.aborted) return null;
        if (session.epoch && page.epoch && session.epoch !== page.epoch) {
          onHistoryReset();
          return null;
        }
        if (TOUCH_WEBKIT && !synchronous) {
          window.clearTimeout(timeout);
          await scrollSettled(controller.signal);
          if (controller.signal.aborted) return null;
        }
        handed.current = before;
        commit(() => {
          dispatch({ type: 'history_loaded', sessionId: session.id, before, page });
          if (!compactWindow && page.items.length) setFirstVisible(page.items[0].id);
        });
        landed.current = direction;
        if (direction === 'older' && page.before) readOlder(page.before);
        return page;
      } catch (error) {
        if (controller.signal.aborted) return null;
        historyRetryAt.current = Date.now() + 1000;
        dispatch({
          type: 'history_failed',
          sessionId: session.id,
          before,
          error: `${describeError(error)}. Scroll up to retry.`,
        });
        if (isStatus(error, 409)) onHistoryReset();
        return null;
      } finally {
        window.clearTimeout(timeout);
        if (historyAbort.current === controller) historyAbort.current = null;
      }
    }

    // The badge count follows turn boundaries, completed file-changing tools and captured turn changes. The open sheet
    // also reports its refreshed default list; a tool completion during a badge read queues another.
    const fetching = useRef(false);
    const again = useRef(false);
    useEffect(() => {
      let alive = true;
      fetching.current = true;
      api
        .changes(session.id, 'task')
        .then((c) => {
          if (!alive) return;
          setChanges(c);
          setChangesError(null);
        })
        .catch((e: unknown) => {
          if (!alive) return;
          setChanges(null);
          setChangesError(describeError(e));
        })
        .finally(() => {
          if (!alive) return;
          fetching.current = false;
          if (again.current) {
            again.current = false;
            setChangesTick((t) => t + 1);
          }
        });
      return () => {
        alive = false;
      };
    }, [session.id, live, changesTick, api]);
    // A turn's captured changes can land after the read at its boundary, and a shell command changes files with no file tool.
    const captured = (session.turn_timings ?? []).flatMap((timing) => timing.changes?.event_id ?? []);
    const edits = [
      ...liveItems.filter((item) => completedChanges([item]) > 0).map((item) => item.id),
      ...captured,
    ].join('\n');
    const seenEdits = useRef(new Set(edits.split('\n')));
    useEffect(() => {
      const current = new Set(edits.split('\n'));
      const changed = [...current].some((id) => id && !seenEdits.current.has(id));
      seenEdits.current = current;
      if (!changed) return;
      const timer = window.setTimeout(() => {
        if (fetching.current) again.current = true;
        else setChangesTick((t) => t + 1);
      }, 1000);
      return () => window.clearTimeout(timer);
    }, [edits]);

    const scrollToBottom = useCallback(() => {
      const el = scroller.current;
      if (!el) return;
      historyAbort.current?.abort();
      historyAbort.current = null;
      if (session.history_after)
        flushSync(() => {
          dispatch({ type: 'history_latest', sessionId: session.id });
          setWindowReset((value) => value + 1);
        });
      el.scrollTop = el.scrollHeight;
      lastScrollTop.current = el.scrollTop;
      atBottom.current = true;
      jumpShown.current = false;
      setJump(false);
    }, [dispatch, session.id, session.history_after]);
    // The button leaves once pressed: focus moves to the conversation it scrolled, not to the page.
    const jumpToBottom = useCallback(
      (e: MouseEvent<HTMLButtonElement>) => {
        const focused = e.currentTarget === e.currentTarget.ownerDocument.activeElement;
        scrollToBottom();
        if (focused) scroller.current?.focus({ preventScroll: true });
      },
      [scrollToBottom],
    );

    // Follow new content only while the reader is at the bottom; otherwise offer a way back.
    useLayoutEffect(() => {
      const el = scroller.current;
      if (!el) return;
      if (atBottom.current && !session.history_after) el.scrollTop = el.scrollHeight;
      else if (session.history_after || el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK) {
        jumpShown.current = true;
        setJump(true);
      }
    }, [session.id, session.items, session.recent_items, session.history_after, session.interactions, renderStart]);
    // Rows also grow after their own commits (a body arriving, a row expanding); a pinned view follows them.
    useEffect(() => {
      const el = scroller.current,
        content = log.current;
      if (!el || !content) return;
      const observer = new ResizeObserver(() => {
        if (atBottom.current) el.scrollTop = el.scrollHeight;
      });
      observer.observe(content);
      observer.observe(el);
      return () => observer.disconnect();
    }, []);

    // A closing panel stays mounted until its exit has run.
    const sheetPresence = usePresence(sheetOpen);
    const chartsPresence = usePresence(chartsOpen);
    const artifactsPresence = usePresence(artifactsOpen);
    const outputPresence = usePresence(!!output);
    const [lastOutput, setLastOutput] = useState<CommandOutput | null>(null);
    if (output && output !== lastOutput) setLastOutput(output);
    const outputView = output ?? lastOutput;
    // The preview holds its last file through its exit and lets go of it after; the Changes sheet or leaving the Thread ends it at once.
    const previewPresence = usePresence(!!preview.selection);
    const [lastPreview, setLastPreview] = useState(preview.selection);
    if (preview.selection && preview.selection !== lastPreview) setLastPreview(preview.selection);
    const previewView = preview.selection ?? lastPreview;
    const previewClosed = () => {
      previewPresence.onClosed();
      setLastPreview(null);
    };
    if (!preview.selection && lastPreview && (!active || sheetOpen)) previewClosed();
    // Inline, a panel replaced by another leaves at once (no slide-out), so the column takes one width step; not while the incoming one's first render suspends, which would widen the column to full.
    if (
      sidePanelInline &&
      ((sheetOpen && lazyShown.has('changes')) ||
        (chartsOpen && lazyShown.has('charts')) ||
        (artifactsOpen && lazyShown.has('artifacts')) ||
        output ||
        preview.selection)
    )
      for (const [presence, open] of [
        [sheetPresence, sheetOpen],
        [chartsPresence, chartsOpen],
        [artifactsPresence, artifactsOpen],
        [outputPresence, !!output],
        [{ mounted: previewPresence.mounted, onClosed: previewClosed }, !!preview.selection],
      ] as const)
        if (presence.mounted && !open) presence.onClosed();
    // A turn's "View changes" opens Changes on that turn's edits; the header's button opens it where this Thread left it.
    const [changesTurn, setChangesTurn] = useState<ChangesTurn | null>(null);
    const changesPlace = useRef<ChangesPlace | null>(null);
    const openChanges = useCallback(() => {
      setChangesTurn(null);
      closePreview(false);
      setChartsOpen(false);
      setArtifactsOpen(false);
      setOutput(null);
      onSheet(true);
    }, [onSheet, closePreview]);
    // A fresh request for this Thread (a settle guard's) opens Changes once, also when it arrives as the Thread opens.
    const handledChanges = useRef(0);
    useEffect(() => {
      if (
        !changesRequest ||
        changesRequest.id !== session.id ||
        changesRequest.at === handledChanges.current ||
        Date.now() - changesRequest.at > 5000
      )
        return;
      handledChanges.current = changesRequest.at;
      openChanges();
    }, [changesRequest, session.id, openChanges]);
    const openTurnChanges = useCallback(
      (turn: { files: string[]; latest: boolean; line?: number }) => {
        openChanges();
        setChangesTurn({ ...turn, at: Date.now() });
      },
      [openChanges],
    );
    // A changed file opens whole in the file viewer, its changes marked (Lens); it replaces Changes.
    const openChangedFile = useCallback(
      (path: string, opener: HTMLElement) => {
        preview.open(
          {
            url: api.viewFileUrl(session.id, path),
            name: path.slice(path.lastIndexOf('/') + 1),
            description: path,
            path,
            frameable: true,
          },
          opener,
        );
      },
      [preview, api, session.id],
    );
    const dock = useRef<HTMLDivElement>(null);
    const [gitlabState, updateGitlab] = useGitLabOrigin(session.id, working);
    const gitlabItems = useMemo<GitLabItems | null>(() => {
      const origin = gitlabState?.origin;
      if (!gitlabState || !origin) return null;
      const { commit, pipeline } = gitlabState;
      const own =
        commit && pipeline && pipeline.sha === commit.sha ? { sha: commit.sha, pipelineId: pipeline.id } : undefined;
      return { sessionId: session.id, origin, own, state: gitlabState, update: updateGitlab };
    }, [session.id, gitlabState, updateGitlab]);
    const toggleCharts = useCallback(() => {
      closePreview(false);
      setOutput(null);
      onSheet(false);
      setArtifactsOpen(false);
      setChartsOpen((open) => !open);
    }, [onSheet, closePreview]);
    const closeCharts = useCallback(() => setChartsOpen(false), []);
    const toggleArtifacts = useCallback(() => {
      closePreview(false);
      setOutput(null);
      onSheet(false);
      setChartsOpen(false);
      setArtifactsOpen((open) => !open);
    }, [onSheet, closePreview]);
    const closeArtifacts = useCallback(() => setArtifactsOpen(false), []);
    const openArtifacts = useCallback(() => {
      if (!artifactsOpen) toggleArtifacts();
    }, [artifactsOpen, toggleArtifacts]);
    const showOutput = useCallback(
      (next: CommandOutput) => {
        // A reply that lands after this Task was left must not close the next Task's Changes (App state).
        if (!alive.current) return;
        closePreview(false);
        setChartsOpen(false);
        setArtifactsOpen(false);
        onSheet(false, false);
        setOutput(next);
      },
      [closePreview, onSheet],
    );
    const closeOutput = useCallback(() => {
      // Esc from the composer leaves focus there; a close from inside the panel lands on the conversation.
      const inside = !!document.activeElement?.closest('[data-command-output]');
      setOutput(null);
      if (inside) scroller.current?.focus({ preventScroll: true });
    }, []);
    const { startRename } = actions;
    const renameInHeader = useCallback(() => startRename(session.id, 'header'), [startRename, session.id]);

    // Closes every right side panel without returning focus to its opener.
    const closeSidePanels = useCallback(() => {
      closePreview(false);
      setChartsOpen(false);
      setArtifactsOpen(false);
      setOutput(null);
      onSheet(false, false);
    }, [closePreview, onSheet]);
    // A primary press on the conversation's empty canvas, outside any popup (a hover tooltip does not count),
    // closes the inline side panels; a control in it, the dock and a press that selects text leave them open.
    // It is judged on pointerdown, before the press can open a popup, and applied on
    // click (capture): closing mid-press would widen the column under the pointer and lose the click, and
    // a click that opens a panel batches after it.
    const conversationPress = useRef(false);
    const onConversationPointerDown = (e: PointerEvent) => {
      conversationPress.current =
        sidePanelInline &&
        e.button === 0 &&
        e.currentTarget.contains(e.target as Node) &&
        !(e.target as Element).closest('button, a, input, textarea, select, label, [role=button], [aria-expanded]') &&
        !document.querySelector('[data-popup]:not([data-popup="tooltip"])');
    };
    const onConversationClick = (e: MouseEvent) => {
      if (!conversationPress.current || e.detail === 0) return;
      conversationPress.current = false;
      if (!getSelection()?.toString()) closeSidePanels();
    };

    /** Page the transcript until item `id` is in the window, synchronously so it is in the DOM at once; false when the history held does not reach it. */
    async function bring(id: string): Promise<boolean> {
      let current = latestSession.current;
      let index = current.items.findIndex((item) => item.id === id);
      const known = current.history_index ?? current.items;
      const target = known.findIndex((item) => item.id === id);
      const end = known.findIndex((item) => item.id === current.items.at(-1)?.id);
      const direction = target > end && end >= 0 ? 'newer' : 'older';
      const visited = new Set<string>();
      while (index < 0 && visited.size < 200) {
        const cursor = direction === 'older' ? current.history_before : current.history_after;
        if (!cursor || visited.has(cursor)) break;
        visited.add(cursor);
        const page = await loadEarlier(cursor, true, direction);
        if (!page) break;
        current = latestSession.current;
        index = current.items.findIndex((item) => item.id === id);
      }
      if (index < 0) return false;
      if (!hydrated) flushSync(() => setHydrated(true));
      if (!compactWindow && index < visibleStart) {
        atBottom.current = false;
        flushSync(() => setFirstVisible(current.items[transcriptWindowStart(current.items, index + 1)]?.id));
      }
      return true;
    }

    /** Resolves after `wait` ms (a fold opening) and, on iOS WebKit, once no finger is down and the view has stopped moving: a scroll write then cannot make it jump. */
    async function settle(wait: number) {
      if (wait) await new Promise((resolve) => window.setTimeout(resolve, wait));
      if (TOUCH_WEBKIT)
        await new Promise<void>((resolve) => {
          const check = () =>
            !touching.current && performance.now() - lastScrollAt.current > 150
              ? resolve()
              : window.setTimeout(check, 50);
          check();
        });
    }

    /** Scroll the conversation only (scrollIntoView also scrolls clipped ancestors, sliding the app) so `el` starts just under its top, and flash it. */
    function land(el: HTMLElement, margin = LAND_MARGIN) {
      atBottom.current = false;
      const view = scroller.current;
      if (view)
        view.scrollTo({
          top: view.scrollTop + el.getBoundingClientRect().top - view.getBoundingClientRect().top - margin,
        });
      el.classList.add('animate-flash');
      window.setTimeout(() => el.classList.remove('animate-flash'), 1400);
    }

    /**
     * Scroll the transcript to the row of the subagent a `task` call spawned (else the chip or turn line holding it), flash it and focus it.
     * Any other item lands the same way: its own row or message (a reply the references ledger names), else the turn's activity holding it, opened.
     */
    async function locate(toolCallId: string) {
      setLocateError('');
      // One another subagent spawned is listed in its top-level ancestor's reply: bring that call in.
      const subagents = latestSession.current.subagents;
      const spawned = parentMap(subagents).get(toolCallId);
      const call = (spawned && mainCall(spawned, subagents)) ?? toolCallId;
      if (!(await bring(call))) {
        setLocateError(
          spawned
            ? 'Where this subagent was spawned is not in the retained history. Open it from the Subagents list on the status strip.'
            : 'That item is not in the retained history.',
        );
        return;
      }
      atBottom.current = false;
      const own = () =>
        document.getElementById(`item-${toolCallId}`) ??
        log.current?.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(toolCallId)}"]`) ??
        null;
      // Its row (the live rows at the foot), else what folds the call: the reply's subagent chip, else the turn's activity, opened.
      let fold: HTMLElement | undefined;
      if (!own()) {
        const root = log.current;
        const folds = root
          ? [
              ...root.querySelectorAll<HTMLElement>('[data-subagent-items]'),
              ...root.querySelectorAll<HTMLElement>('[data-history-items]'),
            ]
          : [];
        fold = folds.find((node) =>
          (JSON.parse(node.dataset.subagentItems ?? node.dataset.historyItems ?? '[]') as string[]).includes(
            toolCallId,
          ),
        );
        const toggle = fold?.matches('button')
          ? fold
          : (fold?.querySelector<HTMLElement>('[data-turn-steps]') ?? fold?.querySelector('button'));
        if (toggle?.getAttribute('aria-expanded') === 'false') flushSync(() => toggle.click());
      }
      if (!own() && !fold) return;
      // The folds open over EXIT_MS; the row lands where it ends up.
      await settle(EXIT_MS);
      const el = own() ?? (fold?.isConnected ? fold : null);
      if (!el) return;
      // A quarter of the view down, so the rows above it (the one that spawned it) stay in sight.
      land(el, Math.max(LAND_MARGIN, Math.round((scroller.current?.clientHeight ?? 0) / 4)));
      // A message takes focus itself, out of the tab order, so a keyboard reads on from where it landed.
      const message = el.dataset.historyAnchor === toolCallId && !el.matches('button') ? el : null;
      if (message) message.tabIndex = -1;
      (el.querySelector<HTMLElement>('[data-subagent-toggle]') ?? (el.matches('button') ? el : message))?.focus({
        preventScroll: true,
      });
    }

    /** Scroll to the reply a user message started ("start": the one before any) and flash its first entry. */
    async function jumpToReply(key: string) {
      setLocateError('');
      const first = (latestSession.current.history_index ?? latestSession.current.items)[0]?.id;
      const id = key === 'start' ? first : key;
      if (!id || !(await bring(id))) {
        setLocateError('That reply is not in the retained history.');
        return;
      }
      const root = log.current;
      const turn =
        root?.querySelector<HTMLElement>(`[data-reply="${CSS.escape(key)}"]`) ??
        root?.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(id)}"]`);
      if (!turn) return;
      atBottom.current = false;
      await settle(0);
      land(turn.firstElementChild instanceof HTMLElement ? turn.firstElementChild : turn);
    }

    /**
     * "Jump to where you stopped": scroll to the first of `ids` on screen, its own row or the folded
     * run that holds it, once no finger is down and the view has stopped moving (iOS WebKit jumps
     * on a scroll write mid-scroll). The strip has done its job then.
     */
    async function jumpTo(ids: readonly string[]) {
      setSinceMark(undefined);
      if (!hydrated) flushSync(() => setHydrated(true));
      const root = log.current;
      if (!root) return;
      const folds = [...root.querySelectorAll<HTMLElement>('[data-history-items]')];
      const find = (id: string) =>
        root.querySelector<HTMLElement>(
          `[id="${CSS.escape(`item-${id}`)}"], [data-history-anchor="${CSS.escape(id)}"]`,
        ) ?? folds.find((node) => (JSON.parse(node.dataset.historyItems ?? '[]') as string[]).includes(id));
      const target = ids.map(find).find(Boolean);
      if (!target) return;
      if (TOUCH_WEBKIT)
        await new Promise<void>((resolve) => {
          const check = () =>
            !touching.current && performance.now() - lastScrollAt.current > 150
              ? resolve()
              : window.setTimeout(check, 50);
          check();
        });
      atBottom.current = false;
      // Scroll the conversation only: scrollIntoView also scrolls clipped ancestors, sliding the app.
      const view = scroller.current;
      if (view)
        view.scrollTo({ top: view.scrollTop + target.getBoundingClientRect().top - view.getBoundingClientRect().top });
      target.classList.add('animate-flash');
      window.setTimeout(() => target.classList.remove('animate-flash'), 1400);
    }

    const touchY = useRef(0);
    // A single upward-demand read can start three viewports ahead. This gives
    // slow responses time to arrive without fetching anything on initial open.
    const nearEdge = (el: HTMLElement, direction: 'older' | 'newer') => {
      const content = el.querySelector('[data-history-window]');
      const edge = el.getBoundingClientRect();
      const rect = content?.getBoundingClientRect();
      const above = rect ? edge.top - rect.top : el.scrollTop;
      const below = rect ? rect.bottom - edge.bottom : el.scrollHeight - el.scrollTop - el.clientHeight;
      const [distance, other] = direction === 'older' ? [above, below] : [below, above];
      // A page read at one end drops rows at the other. In a window shorter than both reaches (folded
      // Compact turns), that is the end in view: read only at the end the reader is closer to. Both
      // ends in view (nothing to scroll yet) count as equally near, so the wheel still reads earlier.
      return (
        distance < Math.min(1600, Math.max(200, el.clientHeight * 3)) && Math.max(0, distance) <= Math.max(0, other)
      );
    };
    const nearEarlier = (el: HTMLElement) => nearEdge(el, 'older');
    const loadNewer = () =>
      session.history_after ? loadEarlier(session.history_after, false, 'newer') : Promise.resolve(null);
    function onScroll() {
      const el = scroller.current;
      if (!el) return;
      // Content that got shorter lowers the bottom and the position with it (an ended turn's outcome joining its head, its
      // earlier replies becoming notes, the working foot folding away): that is not the reader scrolling up.
      const shorter = el.scrollHeight < lastScrollHeight.current;
      lastScrollHeight.current = el.scrollHeight;
      const upwards = el.scrollTop < lastScrollTop.current && !shorter;
      lastScrollTop.current = el.scrollTop;
      lastScrollAt.current = performance.now();
      // Only the reader scrolling up unpins the view; content growing under a pinned view does not.
      atBottom.current =
        !session.history_after &&
        (el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK || (atBottom.current && !upwards));
      if (jumpShown.current === atBottom.current) {
        jumpShown.current = !atBottom.current;
        setJump(!atBottom.current);
      }
      if (upwards && landed.current !== 'newer' && nearEarlier(el)) void loadEarlier();
      else if (!upwards && landed.current !== 'older' && nearEdge(el, 'newer')) void loadNewer();
    }

    // A pending question with one question is the composer's extension (DESIGN.md Composer, answer mode),
    // never a card: the composer shows it, holds the text and files, and answers or declines it. A form
    // with actions (`uam_form`) is always its card.
    const question = session.capabilities.questions
      ? session.interactions.find(
          (i) => awaitsUser(i) && i.kind === 'question' && i.questions?.length === 1 && !i.options?.length,
        )
      : undefined;
    const plan = session.capabilities.plan
      ? session.interactions.find((i) => awaitsUser(i) && i.kind === 'plan_review' && i.plan)
      : undefined;
    const onAnswered = useCallback(
      (i: Interaction) => onInteractionUpdate(session.id, i),
      [onInteractionUpdate, session.id],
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
            ? { kind: 'question', interaction: question, question: question.questions![0], onAnswered }
            : null,
      [question, plan, onAnswered, autopilotOffered],
    );

    // A decided card collapses in place (its last pending look, inert) instead of vanishing; it leaves once the collapse has run.
    // A request yolo mode is answering is never a card, nor is the question the composer answers.
    // Only the request the composer shows is left out: while a plan review holds it, a question waiting too is a card.
    const carded = (i: Interaction) => awaitsUser(i) && i.kind !== 'plan_review' && i.id !== answering?.interaction.id;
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
    const why = failureWords(session, liveItems);
    const failureNotice = !session.history_after ? failureNoticeItem(session, visibleItems) : null;
    const transcriptItems = useMemo(
      () => (failureNotice ? visibleItems.filter((i) => i.id !== failureNotice.id) : visibleItems),
      [visibleItems, failureNotice],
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
    const turnEvidence = useTurnEvidence(session, changes, finished);
    // The outcome line's failures, and a reply claim the turn's record contradicts (its receipts), for the header's state.
    const contradicted = useMemo(() => state === 'completed' && lastTurnContradicted(liveItems), [state, liveItems]);
    const failures = [outcomeFailures(session.outcome), contradicted ? 'a claim contradicted' : '']
      .filter(Boolean)
      .join(', ');
    // Then the status line stays up too, timed from the first of them to start.
    const labelled = working || state === 'working';
    const agentsSince = working
      ? undefined
      : session.subagents
          .filter((s) => s.status === 'running')
          .map((s) => s.started_at ?? '')
          .filter(Boolean)
          .sort(byCodeUnit)[0];
    const line = statusLine(session, labelled, compacting, connected);
    // The strip stays while the Thread has agents or commands, or linked threads, which it counts at its right end, or a todo list (live or kept) at its left.
    const links = useLinks(session.id);
    const strip = !!line || stripHasAgents(session) || stripHasTodos(session) || links.available;
    // A reply's plan ticks off from the live todo list, else (a closed Thread) from the kept list the strip shows.
    const [keptTodos, setKeptTodos] = useState<TodoView>();
    const todoView = session.turn_activity?.todos?.known ? session.turn_activity.todos : keptTodos;
    const replyTools = useMemo(
      () => ({ plan: todoView ? new Map(todoView.todos.map((t) => [planKey(t.title), t.status])) : undefined }),
      [todoView],
    );
    // A subagent in the Conversation pane (DESIGN.md subagent view): the Thread's conversation stays beneath, where it was.
    const viewed = subagent ? session.subagents.find((s) => s.id === subagent) : undefined;
    const backToThread = useCallback(() => onSubagent(null), [onSubagent]);
    // Back from one, the conversation takes the focus the view had (the Thread crumb's locate then moves it to the row).
    const wasViewed = useRef(false);
    useLayoutEffect(() => {
      if (wasViewed.current && !viewed && (!document.activeElement || document.activeElement === document.body))
        scroller.current?.focus({ preventScroll: true });
      wasViewed.current = !!viewed;
    }, [viewed]);
    // Warm the Changes sheet's code once the Task is on screen, so the first View changes opens at once.
    useEffect(() => {
      const timer = window.setTimeout(() => void import('./Changes'), 2000);
      return () => window.clearTimeout(timer);
    }, []);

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
            <PreviewContext.Provider value={preview.open}>
              <ArtifactsContext.Provider value={openArtifacts}>
                <ArtifactsRevisionContext.Provider value={session.artifacts_revision ?? 0}>
                  <TempRootContext.Provider value={tempRoots}>
                    <SubagentScope
                      session={session}
                      agents={agents}
                      agentSteps={agentSteps}
                      snapshotSeq={Math.max(snapshotSeq, session.seq ?? -1)}
                      onLocate={(id) => void locate(id)}
                      onJumpToReply={(key) => void jumpToReply(key)}
                      onShow={onSubagent}
                      onOutput={showOutput}
                    >
                      <GitLabItemsContext.Provider value={gitlabItems}>
                        <ReplyContext.Provider value={replyTools}>
                          <div className="flex min-h-0 flex-1">
                            <div className="flex min-w-0 flex-1 flex-col">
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
                                  spawnerName={spawnedBy?.name}
                                  spawnerBadge={spawnedBy?.badge}
                                  leading={leading}
                                  session={session}
                                  project={project}
                                  state={state}
                                  changes={changes}
                                  evidenceAvailable={turnEvidence.available}
                                  evidenceError={turnEvidence.error}
                                  failures={failures}
                                  failureCause={why?.cause}
                                  sheetOpen={sheetOpen}
                                  onOpenChanges={openChanges}
                                  chartsOpen={chartsOpen}
                                  onToggleCharts={toggleCharts}
                                  artifactsOpen={artifactsOpen}
                                  onToggleArtifacts={toggleArtifacts}
                                  terminal={settings.terminal}
                                  terminalOpen={terminalOpen}
                                  onTerminal={onTerminal}
                                  onMcp={setMcpOpen}
                                />
                              )}
                              {mcpOpen && (
                                <Suspense fallback={null}>
                                  <McpTaskDialog
                                    sessionId={session.id}
                                    snapshot={session.mcp_status}
                                    onClose={() => setMcpOpen(false)}
                                  />
                                </Suspense>
                              )}

                              {sinceMark && sinceSummary && !historyLoading && !viewed && (
                                <div className="shrink-0 px-3 pt-2 sm:px-4 md:px-6">
                                  <SinceYouLeft
                                    away={away(sinceMark, Date.parse(opened))}
                                    text={sinceSummary.text}
                                    onJump={() => void jumpTo(sinceSummary.ids)}
                                    onDismiss={() => setSinceMark(undefined)}
                                  />
                                </div>
                              )}
                              {/* 8px below the bar before the conversation clips, so scrolled content never runs into the header. */}
                              <div className="relative mt-2 flex min-h-0 flex-1 flex-col">
                                {/* The subagent shown in the Thread's place, over its conversation, which keeps its place beneath. */}
                                {viewed && (
                                  <Suspense fallback={null}>
                                    <SubagentView session={session} subagent={viewed} />
                                  </Suspense>
                                )}
                                {/* Its scroll padding clears the dock's 40px overlap, so a row focused near the foot scrolls out from under the composer's fade. Its opaque canvas lets Chrome composite the scroll at 1x (LCD text) instead of repainting every frame. */}
                                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- A labelled scroll region must accept keyboard scrolling, including paging at its upper edge. */}
                                <section
                                  aria-label="Conversation"
                                  inert={!!viewed}
                                  className="min-h-0 flex-1 scroll-pb-12 bg-canvas overflow-x-hidden overflow-y-auto overscroll-contain will-change-scroll [contain:size_layout_style]"
                                  ref={scroller}
                                  onScroll={onScroll}
                                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
                                  tabIndex={0}
                                  onPointerDownCapture={(e) => {
                                    toward(null);
                                    onConversationPointerDown(e);
                                  }}
                                  onClickCapture={onConversationClick}
                                  onKeyDown={(e) => {
                                    if (e.defaultPrevented) return;
                                    if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) {
                                      toward('older');
                                      if (nearEarlier(e.currentTarget)) void loadEarlier();
                                    }
                                    if (['ArrowDown', 'PageDown', 'End'].includes(e.key)) {
                                      toward('newer');
                                      if (nearEdge(e.currentTarget, 'newer')) void loadNewer();
                                    }
                                  }}
                                  onWheelCapture={(e) => {
                                    if (e.ctrlKey) return;
                                    if (e.deltaY < 0) {
                                      toward('older');
                                      if (nearEarlier(e.currentTarget)) void loadEarlier();
                                    }
                                    if (e.deltaY > 0) {
                                      toward('newer');
                                      if (nearEdge(e.currentTarget, 'newer')) void loadNewer();
                                    }
                                  }}
                                  onTouchStart={(e) => {
                                    touching.current = true;
                                    touchY.current = e.touches[0]?.clientY ?? 0;
                                  }}
                                  onTouchEnd={(e) => {
                                    touching.current = e.touches.length > 0;
                                  }}
                                  onTouchCancel={(e) => {
                                    touching.current = e.touches.length > 0;
                                  }}
                                  onTouchMove={(e) => {
                                    const y = e.touches[0]?.clientY ?? 0;
                                    if (y > touchY.current) {
                                      toward('older');
                                      if (nearEarlier(e.currentTarget)) void loadEarlier();
                                    }
                                    if (y < touchY.current) {
                                      toward('newer');
                                      if (nearEdge(e.currentTarget, 'newer')) void loadNewer();
                                    }
                                    touchY.current = y;
                                  }}
                                >
                                  {/* The foot's extra padding is the dock's overlap plus a gap, so the last row can still scroll clear of the composer. */}
                                  {historyLoading && <TranscriptSkeleton label="Loading recorded history…" />}
                                  <div
                                    ref={log}
                                    className="flex w-full flex-col gap-4 px-3 pt-4 pb-16 sm:px-4 md:px-6"
                                    role="log"
                                    aria-live="off"
                                    aria-busy={historyLoading || undefined}
                                  >
                                    {!historyLoading && (
                                      <HistoryStatus
                                        key={`${session.history}:${session.history_reason}`}
                                        session={session}
                                      />
                                    )}
                                    {/* Only at the true start of what the service holds; above it, scrolling still loads more. */}
                                    {session.routine_id && visibleStart === 0 && !session.history_before && (
                                      <Note>Started by a routine.</Note>
                                    )}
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
                                        <button
                                          type="button"
                                          className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
                                          onClick={() => actions.select(session.fork_of!)}
                                        >
                                          the source thread
                                        </button>
                                        . Both threads use the same project and current files.
                                      </Note>
                                    )}
                                    {session.history_truncated && visibleStart === 0 && !session.history_before && (
                                      <Note>Earlier history was truncated; only the most recent part is shown.</Note>
                                    )}
                                    {(visibleStart > 0 || session.history_before) && (
                                      <output className="flex items-center gap-2 text-caption text-muted">
                                        {historyRequest?.error ??
                                          (historyRequest?.loading && historyRequest.direction !== 'newer' ? (
                                            <>
                                              <Spinner />
                                              Loading earlier messages…
                                            </>
                                          ) : (
                                            'Scroll up for earlier messages'
                                          ))}
                                      </output>
                                    )}
                                    {session.items.length === 0 &&
                                      session.state === 'idle' &&
                                      !readOnly(session) &&
                                      !historyLoading && <NewTaskIntro project={project} />}
                                    <HistoryAnchor
                                      scroller={scroller}
                                      firstItem={visibleItems[0]?.id ?? ''}
                                      lastItem={visibleItems.at(-1)?.id}
                                      itemIds={compactWindow ? visibleItems.map((item) => item.id) : undefined}
                                      knownIds={knownIds}
                                      resetKey={`${session.epoch}:${historyGeneration}:${windowReset}`}
                                      className="flex flex-col gap-4"
                                    >
                                      <Contained what="This conversation" of={session.id}>
                                        <SurfaceVersions value={session.surface_versions ?? NO_SURFACES}>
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
                                            live={live && !session.history_after}
                                            working={working && !turnOver && !session.history_after}
                                            connected={connected}
                                            provider={session.provider}
                                            workdir={session.workdir}
                                            compacting={compacting}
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
                                              answering: !!answering,
                                              connected: active && connected,
                                            })}
                                          />
                                        </SurfaceVersions>
                                      </Contained>
                                    </HistoryAnchor>
                                    {rewindAt && active && connected && (
                                      <RewindPanel
                                        session={session}
                                        userItemId={rewindAt.userItemId}
                                        anchor={rewindAt.anchor}
                                        onClose={() => setRewindAt(null)}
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
                                          onClose={() => setFork(null)}
                                          onForked={(result) => {
                                            setFork(null);
                                            onSessionUpdate(result);
                                            actions.select(result.id);
                                          }}
                                        />
                                      </Suspense>
                                    )}
                                    {session.history_after && (
                                      <output className="flex items-center gap-2 text-caption text-muted">
                                        {historyRequest?.direction === 'newer' && historyRequest.loading ? (
                                          <>
                                            <Spinner />
                                            Loading newer messages…
                                          </>
                                        ) : (
                                          'Scroll down for newer messages'
                                        )}
                                      </output>
                                    )}
                                    {cards.map((i) => (
                                      <Collapse
                                        key={i.id}
                                        open={session.interactions.some((x) => x.id === i.id && carded(x))}
                                        className="-mt-4"
                                        inner="pt-4"
                                        onClosed={() => setLingering((l) => l.filter((x) => x.id !== i.id))}
                                      >
                                        <InteractionCard
                                          session={session}
                                          interaction={i}
                                          onUpdate={(next) => onInteractionUpdate(session.id, next)}
                                        />
                                      </Collapse>
                                    ))}
                                    {cutCall && !session.history_after ? (
                                      <InterruptedCard
                                        lead={INTERRUPTED_TEXT}
                                        call={cutCall}
                                        onRunAgain={
                                          !readOnly(session) && !viewed
                                            ? async () => setSeed({ text: await rerunRequest(cutCall, loadCall) })
                                            : undefined
                                        }
                                        onAskAgain={
                                          !readOnly(session) && !viewed
                                            ? async () =>
                                                api.prompt(
                                                  session.id,
                                                  await rerunRequest(cutCall, loadCall),
                                                  newRequestId(),
                                                  'send',
                                                )
                                            : undefined
                                        }
                                        blocked={
                                          session.budget?.reached
                                            ? 'The budget is reached; raise it in Tools → Usage to ask again.'
                                            : ''
                                        }
                                      />
                                    ) : (
                                      session.state === 'interrupted' && (
                                        <Note tone="warn">{uamText(INTERRUPTED_TEXT)}</Note>
                                      )
                                    )}
                                    {session.handoff && !live && !session.history_after && (
                                      <HandoffCard
                                        session={session}
                                        items={liveItems}
                                        onContinue={
                                          actions.continueFrom
                                            ? (text) => actions.continueFrom?.(session.project_id, text)
                                            : undefined
                                        }
                                      />
                                    )}
                                    {session.state === 'failed' && (
                                      <div className="flex flex-col gap-1">
                                        <Note tone="error" role="alert">
                                          {why?.sentence ?? UNKNOWN_FAILURE_SENTENCE}
                                        </Note>
                                        {failureDetail && (
                                          <details className="text-caption text-muted">
                                            <Summary>Details</Summary>
                                            <p className="m-0 mt-1 break-words whitespace-pre-wrap">{failureDetail}</p>
                                          </details>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </section>
                              </div>

                              {/* The floating control plane: the dock overlaps the transcript's foot by 40px and fades it out beneath the composer. */}
                              {/* A press here leaves the side panels open: the next message or command about them is typed here. */}
                              <div
                                ref={dock}
                                className="transcript-dock -mt-10 w-full shrink-0 px-3 pt-10 pb-3 sm:px-4 md:px-6"
                              >
                                {/* The status line sits just above the composer, in the overlap, so it moves neither; while it shows, "Jump to bottom" is an arrow on it. */}
                                <div className="pointer-events-none absolute inset-x-0 top-0 flex h-8 items-center gap-2 px-3 sm:px-4 md:px-6 pointer-coarse:-top-1 pointer-coarse:h-11 *:pointer-events-auto">
                                  <StatusLine
                                    line={line}
                                    session={session}
                                    since={agentsSince}
                                    hidden={!!editing || answering?.kind === 'plan'}
                                    hideTodos={!!viewed}
                                    error={locateError}
                                    jump={jump && strip && !viewed}
                                    onJump={jumpToBottom}
                                    onKept={setKeptTodos}
                                  />
                                  <Schedules snapshot={session.schedules} open={session.open} />
                                </div>
                                <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center px-3 *:pointer-events-auto">
                                  <Appear show={jump && !strip && !viewed} className="shrink-0">
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      className="shadow-float"
                                      onClick={jumpToBottom}
                                    >
                                      <ArrowDown />
                                      Jump to bottom
                                    </Button>
                                  </Appear>
                                </div>
                                {locateError && (
                                  <div
                                    ref={locateNote}
                                    tabIndex={-1}
                                    role="alert"
                                    className="mb-2 flex items-start gap-2 rounded-md bg-raised py-1.5 pr-1.5 pl-3 text-caption text-warning shadow-raised outline-hidden"
                                  >
                                    <span className="min-w-0 flex-1 py-0.5">{locateError}</span>
                                    <Button
                                      size="icon-sm"
                                      aria-label="Dismiss"
                                      className="text-muted"
                                      onClick={() => setLocateError('')}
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
                                      : jump
                                        ? session.interactions.filter(carded)
                                        : NO_WAITING
                                  }
                                  subagents={session.subagents}
                                  onShow={() => {
                                    if (viewed) backToThread();
                                    scrollToBottom();
                                  }}
                                />
                                <Composer
                                  key={session.id}
                                  session={session}
                                  onRename={renameInHeader}
                                  onSessionUpdate={onSessionUpdate}
                                  answering={viewed ? null : answering}
                                  onCommandOutput={showOutput}
                                  editing={editing?.sessionId === session.id && !viewed ? editing : null}
                                  subagent={viewed}
                                  onThread={backToThread}
                                  seed={seed}
                                  project={project}
                                />
                              </div>
                            </div>

                            <Contained what="This panel" of={sheetOpen}>
                              {sheetPresence.mounted && (
                                <Suspense fallback={null}>
                                  <ChangesSheet
                                    turn={changesTurn}
                                    evidence={
                                      <FinishEvidence
                                        evidence={turnEvidence.evidence}
                                        error={turnEvidence.error}
                                        items={liveItems}
                                        onShowOutput={showOutput}
                                      />
                                    }
                                    session={session}
                                    changes={changes}
                                    changesError={changesError}
                                    isDefaultPending={() => fetching.current}
                                    inline={sidePanelInline}
                                    open={sheetOpen}
                                    active={active}
                                    onChanges={(next) => {
                                      setChanges(next);
                                      setChangesError(null);
                                    }}
                                    onClose={() => onSheet(false)}
                                    onClosed={sheetPresence.onClosed}
                                    onOpenFile={openChangedFile}
                                    memory={changesPlace}
                                  />
                                </Suspense>
                              )}
                            </Contained>
                            <Contained what="This panel" of={chartsOpen}>
                              {chartsPresence.mounted && project && (
                                <Suspense fallback={null}>
                                  <PinnedChartsPanel
                                    project={project}
                                    inline={sidePanelInline}
                                    open={chartsOpen}
                                    onClose={closeCharts}
                                    onClosed={chartsPresence.onClosed}
                                  />
                                </Suspense>
                              )}
                            </Contained>
                            <Contained what="This panel" of={artifactsOpen}>
                              {artifactsPresence.mounted && (
                                <Suspense fallback={null}>
                                  <ArtifactsPanel
                                    sessionId={session.id}
                                    revision={session.artifacts_revision ?? 0}
                                    inline={sidePanelInline}
                                    open={artifactsOpen}
                                    onClose={closeArtifacts}
                                    onClosed={artifactsPresence.onClosed}
                                    onOpen={preview.open}
                                  />
                                </Suspense>
                              )}
                            </Contained>
                            <Contained what="This panel" of={!!output}>
                              {outputPresence.mounted && outputView && (
                                <CommandOutputPanel
                                  output={outputView}
                                  inline={sidePanelInline}
                                  open={!!output}
                                  onClose={closeOutput}
                                  onClosed={outputPresence.onClosed}
                                />
                              )}
                            </Contained>
                            <Contained what="This panel" of={!!preview.selection}>
                              {previewPresence.mounted && previewView && !sheetOpen && (
                                <Suspense fallback={null}>
                                  <FilePreview
                                    selection={previewView}
                                    open={!!preview.selection}
                                    sessionId={session.id}
                                    workdir={session.workdir}
                                    inline={sidePanelInline}
                                    onClose={() => closePreview()}
                                    onClosed={previewClosed}
                                    onReload={preview.reload}
                                    changes={changes}
                                    readOnly={readOnly(session)}
                                    onChanges={openChanges}
                                    onComment={(path, line) => openTurnChanges({ files: [path], latest: false, line })}
                                    onReverted={() => setChangesTick((t) => t + 1)}
                                  />
                                </Suspense>
                              )}
                            </Contained>
                          </div>
                        </ReplyContext.Provider>
                      </GitLabItemsContext.Provider>
                    </SubagentScope>
                  </TempRootContext.Provider>
                </ArtifactsRevisionContext.Provider>
              </ArtifactsContext.Provider>
            </PreviewContext.Provider>
          </WorkdirContext.Provider>
        </SessionContext.Provider>
      </FileReferencesProvider>
    );
  },
  (prev, next) => !!next.leaving && prev.session === next.session,
);

const NO_WAITING: Interaction[] = [];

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
  if (!connected) return 'Edit when uam is connected again.';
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

/** The row under a new Thread's composer: where the Thread will run (PlacePicker). A Thread's branch and time split are on the composer's control row. */
function ComposerFoot({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div data-composer-foot="" className="flex h-8 min-w-0 items-center gap-1 pt-1.5 empty:hidden">
      {children}
    </div>
  );
}

function NewTaskIntro({ project }: Readonly<{ project: Project | undefined }>) {
  return (
    <div className="flex flex-col items-center gap-1 py-10 text-center animate-rise">
      <p className="text-title text-ink">New thread in {project?.name ?? 'this project'}</p>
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
  leading,
}: Readonly<{
  project: Project;
  defaults: TaskDefaults;
  onSend: (projectId: string, first: FirstMessage) => Promise<void>;
  leading?: ReactNode;
}>) {
  const { meta } = useApp();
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
    stage: 'active',
    state: 'idle',
    open: false,
    pending: 0,
    subagents_running: 0,
    created_at: '',
    updated_at: '',
    capabilities: provider(meta, defaults.provider)?.capabilities ?? {
      cancel: false,
      permissions: false,
      questions: false,
      session_diff: false,
      history: false,
    },
    items: [],
    interactions: [],
    subagents: [],
    history_truncated: false,
    last_submission: null,
  }));
  const onSettings = useCallback((s: SessionSummary) => setSession((d) => ({ ...d, ...s })), []);
  // Where the Thread runs: chosen at the composer's foot, applied by the first message.
  const placeable = !project.no_git;
  const [place, setPlace] = useState<ThreadPlace>({ mode: 'current' });
  const placed = placeable && place.mode !== 'current';
  // The @ picker lists the branch the Thread will run on.
  const filesBase = !placed
    ? undefined
    : place.mode === 'worktree'
      ? (place.branch ?? place.base)
      : place.mode === 'switch'
        ? place.branch
        : undefined;
  const newTask = useMemo(
    () => ({
      projectId: project.id,
      ...(filesBase ? { filesBase } : {}),
      send: (first: FirstMessage) => onSend(project.id, placed ? { ...first, place } : first),
    }),
    [project.id, onSend, placed, place, filesBase],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col animate-rise">
      <header className={BAR_ROW}>
        <div className={BAR_BOX}>
          {leading}
          <ProjectBadge badge={project.badge} />
          <h1 className="min-w-0 truncate text-title text-ink">New thread</h1>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="flex w-full flex-col gap-6 px-3 pt-6 pb-16 sm:px-4 md:px-6">
          <NewTaskIntro project={project} />
        </div>
      </div>
      <div className="transcript-dock -mt-10 w-full shrink-0 px-3 pt-10 pb-4 sm:px-4 md:px-6">
        <Composer session={session} onRename={noRename} onSessionUpdate={onSettings} newTask={newTask} />
        <ComposerFoot>
          {placeable ? (
            <DraftPlaceFoot project={project} place={place} onPlace={setPlace} />
          ) : (
            <PlaceFoot session={session} project={project} />
          )}
        </ComposerFoot>
      </div>
    </div>
  );
}
