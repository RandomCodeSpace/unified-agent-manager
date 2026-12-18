import {
  AppWindow,
  ChartLine,
  ChevronRight,
  CheckCheck,
  CircleStop,
  Ellipsis,
  FileText,
  Pencil,
  Plug,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react';
import { memo, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  readOnly,
  stageLabel,
  taskName,
  type Badge,
  type Changes as ChangesData,
  type GitLabPipelineState,
  type Project,
  type SessionDetail,
  type SessionState,
  type SessionSummary,
  type SpecFeature,
  type SpecIssueRef,
  type SpecTool,
} from '../../api';
import { cn } from '../../lib/cn';
import { failureWords } from '../../lib/failure';
import { SPEC_TOOL_LABEL, headerWords } from '../../lib/spec';
import { BUDGET_REACHED, STOPPED_BY_YOU, commandsLeft } from '../../lib/tasks';
import type { GitLabRef } from '../../lib/gitlabRefs';
import { IssueLink } from '../spec/FromIssue';
import { stopWords } from '../../lib/stop';
import { awaitsUser } from '../../lib/transcript';
import { turnBusy } from '../../lib/turnState';
import { sameOutsideTranscript } from '../../state';
import { ChangesButton } from '../Finish';
import {
  CHIP_CLASS,
  GitLabItemsContext,
  KindGlyph,
  PipelineChip,
  PipelineNote,
  blockTone,
  itemLabel,
  stateBlocks,
} from '../GitLabStrip';
import { SetUpGitButton } from '../SetUpGitButton';
import {
  BAR_BOX,
  BAR_ROW,
  DOT_TONE,
  Dot,
  HostMark,
  InlineName,
  ProjectBadge,
  STATE_LABELS,
  StateLabel,
  TaskTitle,
  useMedia,
  type StatusWord,
} from '../common';
import { canRename, taskMenuItems, useTaskActions } from '../taskActions';
import { Blocks } from '../ui/blocks';
import { Button, buttonVariants } from '../ui/button';
import { PHONE } from '../ui/dialog';
import { Menu, type ActionItem } from '../ui/menu';
import { Popover } from '../ui/popover';
import { Tip } from '../ui/tooltip';

/** The title's width the header keeps before its buttons get their labels: a longer title truncates. */
const TITLE_ROOM = { min: 112, max: 400 };

/**
 * How much the header has room for, by its width and the title's own width: everything (`wide`);
 * the header buttons as icons (`snug`); and, `tight`, Charts and
 * Terminal folded into the actions menu as on a phone. The title comes first: its width (up to
 * 400px) is kept before any button label, so a side panel drops the labels instead of cutting the
 * title to "Fix …". The branch's GitLab chips (`chips`, `gitLabChipsRoom`) take their room before the buttons do.
 * 0 is unmeasured: everything.
 */
export function headerRoom(width: number, title = 0, chips = 0): 'wide' | 'snug' | 'tight' {
  if (!width) return 'wide';
  const rest = width - Math.min(Math.max(title, TITLE_ROOM.min), TITLE_ROOM.max) - chips;
  if (rest >= 720) return 'wide';
  return rest >= 460 ? 'snug' : 'tight';
}

/**
 * The room the branch's GitLab chips take unfolded, from their text (40px of glyph and padding, 7px a character):
 * measuring the chips themselves would change with the fold this decides.
 */
export function gitLabChipsRoom(state?: Pick<GitLabPipelineState, 'merge_requests' | 'pipeline'>): number {
  const chip = (text: string) => 40 + 7 * text.length;
  const mrs = state?.merge_requests ?? [];
  return (
    (mrs.length ? chip(`!${mrs[0].iid} opened${mrs.length > 1 ? ' +1' : ''}`) : 0) +
    (state?.pipeline ? chip(`#${state.pipeline.id}`) : 0)
  );
}

export interface HeaderProps {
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
  /** Reads Changes again: after Set up git here, so the panel does not wait for its next poll. Stable across renders. */
  onRefreshChanges: () => void;
  chartsOpen: boolean;
  onToggleCharts: () => void;
  artifactsOpen: boolean;
  onToggleArtifacts: () => void;
  /** The Thread's Spec Kit feature or OpenSpec change, while it follows one: its button opens the Feature panel. */
  spec: { tool: SpecTool; feature: SpecFeature } | null;
  /** The GitLab issue the Thread's first spec step started from: "From issue #N" beside the title opens it. */
  specIssue?: SpecIssueRef;
  specOpen: boolean;
  onToggleSpec: () => void;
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
  if (turnBusy(state)) icon = <span aria-hidden="true" className="mx-1 size-1.5 rounded-full bg-activity" />;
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
  } else if (state === 'completed' && session.denied && !session.budget?.reached) {
    // The turn ended on the owner's Deny with no reply: stopped by them, not finished (lib/tasks taskStatus).
    word = STOPPED_BY_YOU;
    detail = `You denied ${session.denied}`;
  } else if (state === 'completed' && session.budget?.reached) {
    // Held at its budget: no reply runs until the budget changes (lib/tasks taskStatus).
    word = BUDGET_REACHED;
    detail = [failures, commandsLeft(session)].filter(Boolean).join(' · ') || undefined;
  } else if (state === 'completed' && (failures || commandsLeft(session))) {
    detail = [failures, commandsLeft(session)].filter(Boolean).join(' · ');
  } else if (state === 'completed' && session.settle_suggestion) {
    // The Thread list's settle suggestion, in the same word.
    word = 'Can settle';
    detail = session.settle_suggestion;
    icon = <CheckCheck aria-hidden="true" className="size-3.5 shrink-0 text-muted" />;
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
    // Only the named crumb's button can give room: the "…" menu and "Another thread" keep theirs, or the chevron lands on the title.
    <span
      className={cn('-ml-1.5 flex items-center gap-0.5', phone || name === undefined ? 'shrink-0' : 'min-w-0 shrink')}
    >
      {crumb}
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
    </span>
  );
}

/**
 * The branch link's place once GitLab knows the branch's work: its merge request (the newest open one, with "+N" for the
 * others; all merged or closed: the newest) as a link to it in GitLab, and the branch's pipeline chip, which opens its jobs;
 * nothing for neither. `compact` (a folded header) keeps the glyph, the number and one dot in the state's tone; a phone drops the number.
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
            <div className="flex max-w-72 flex-col gap-1.5 text-left">
              {order.map((mr) => (
                <div key={mr.iid}>
                  <div className="font-medium">{`!${mr.iid} · ${words(mr)}`}</div>
                  <div className="line-clamp-2 text-on-primary/70 [overflow-wrap:anywhere]">{mr.title}</div>
                </div>
              ))}
            </div>
          }
        >
          <a
            id="branch-gitlab"
            href={top.web_url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            className={cn(buttonVariants({ size: 'xs' }), CHIP_CLASS, 'shrink-0 text-file-link', compact && 'px-1.5')}
          >
            <KindGlyph r={ref(top.iid)} draft={top.draft} className="size-3" />
            {/* A phone's folded header has no room for the number: the glyph, "+N" and the dot stay, the name keeps it. */}
            <span className={cn(compact && 'max-sm:sr-only')}>!{top.iid}</span>
            {more > 0 && <span className="text-muted">+{more}</span>}
            {compact ? (
              <Dot tone={DOT_TONE[blockTone(top.state)]} className="size-1.5" />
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
  // A request waiting on you keeps its pill: a permission card can scroll out of view, and a subagent's question does not change the state.
  const waiting = session.interactions.filter((ix) => awaitsUser(ix) && ix.kind !== 'plan_review');
  if (waiting.length)
    return (
      <StateLabel
        status={waiting.some((ix) => ix.kind === 'permission') ? 'Needs permission' : 'Needs answer'}
        bare={phone}
        className={cn(!phone && 'ml-1')}
      />
    );
  const finished = shown.word === STATE_LABELS.completed;
  const stopped = shown.word === STOPPED_BY_YOU;
  return (
    <StateLabel
      status={stopped ? 'Stopped' : (STATE_LABELS[state] as StatusWord)}
      bare={phone}
      text={shown.word}
      icon={shown.icon}
      title={shown.detail ?? (finished ? 'Turn finished' : undefined)}
      className={cn(!phone && 'ml-1', (finished || stopped || shown.word === BUDGET_REACHED) && 'text-muted')}
    />
  );
}

/** The Thread's 44px header: its name and state, the Changes, Branch link, Charts and Terminal controls, and its actions menu. The branch is on the composer's control row (PlaceFoot). */
export const TaskHeader = memo(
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
    onRefreshChanges,
    chartsOpen,
    onToggleCharts,
    artifactsOpen,
    onToggleArtifacts,
    spec,
    specIssue,
    specOpen,
    onToggleSpec,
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
    // The branch's merge request or pipeline takes the branch link's place (BranchGitLab); the link then moves to the menu.
    const gitlabState = useContext(GitLabItemsContext)?.state;
    const gitlabChip = !!(gitlabState?.merge_requests?.length || gitlabState?.pipeline);
    const chipsRoom = gitLabChipsRoom(gitlabState);
    useLayoutEffect(() => {
      const el = header.current;
      if (!el || typeof ResizeObserver === 'undefined') return;
      // The title's full width, also while it is truncated: a new name measures again.
      const measure = () => setRoom(headerRoom(el.clientWidth, titleText.current?.scrollWidth ?? 0, chipsRoom));
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }, [name, renaming, chipsRoom]);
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
    if ((fold || gitlabChip) && branchHref)
      folded.push({
        key: 'branch-link',
        label: branchLabel,
        icon: <HostMark href={branchHref} />,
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
    const specWords = spec && headerWords(spec.feature);
    if (fold && spec)
      folded.push({
        key: 'spec',
        label: specOpen
          ? `Close ${spec.tool === 'speckit' ? 'feature' : 'change'}`
          : `${SPEC_TOOL_LABEL[spec.tool]}: ${specWords}`,
        icon: <FileText />,
        onSelect: onToggleSpec,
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
    const projectWeb = project?.web_url;
    if (projectWeb)
      items.push({
        key: 'project-web',
        label: 'Open project on the web',
        icon: <HostMark href={projectWeb} branchLink={project.branch_link} />,
        separator: !folded.length,
        onSelect: () => window.open(projectWeb, '_blank', 'noopener,noreferrer'),
      });
    if (session.capabilities.mcp && (session.stage ?? 'active') === 'active')
      items.push({
        key: 'mcp',
        label: 'MCP servers…',
        icon: <Plug />,
        takesFocus: true,
        separator: !folded.length && !projectWeb,
        onSelect: () => onMcp(true),
      });
    const renamable = canRename(session, actions);
    // The Thread's own read also tells of a folder in no repository, such as a No Project folder.
    const vcs = ((!noGit && !changes?.no_git) || evidenceAvailable || evidenceError) && (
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
                initial={taskName(session)}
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
            {specIssue && !renaming && <IssueLink issue={specIssue} className="max-sm:hidden" />}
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
                  {noGit === 'not_repository' && <SetUpGitButton session={session} onDone={onRefreshChanges} />}
                </Popover.Content>
              </Popover.Root>
              {vcs}
            </>
          ) : (
            vcs && (
              <div role="group" aria-label="Version control" className="flex shrink-0 items-center">
                {vcs}
              </div>
            )
          )}
          {gitlabChip ? (
            <BranchGitLab compact={fold} />
          ) : (
            <>
              {/* With no pipeline to open, a GitLab Thread's note says why; the branch link keeps its place. */}
              <PipelineNote />
              {branchHref && !fold && (
                <Tip label={branchLabel}>
                  <a
                    id="branch-link"
                    href={branchHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={branchLabel}
                    className={buttonVariants({ size: 'icon-md', className: 'text-file-link' })}
                  >
                    <HostMark href={branchHref} />
                  </a>
                </Tip>
              )}
            </>
          )}
          {spec && !fold && (
            <Tip
              label={`${SPEC_TOOL_LABEL[spec.tool]} ${spec.tool === 'speckit' ? 'feature' : 'change'}: ${spec.feature.id}`}
            >
              <Button
                id="spec-link"
                size="md"
                aria-pressed={specOpen}
                aria-label={`${SPEC_TOOL_LABEL[spec.tool]}: ${specWords}`}
                className="px-2 text-muted"
                onClick={onToggleSpec}
              >
                <FileText />
                <span className="text-ink">{specWords}</span>
              </Button>
            </Tip>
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
