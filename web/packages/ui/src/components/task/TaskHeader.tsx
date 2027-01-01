import { Menu, MenuGroup, MenuItem, Popover } from '@nodaic/ui';
import {
  Bot,
  ChevronRight,
  CheckCheck,
  CircleDot,
  CircleStop,
  Ellipsis,
  FileDiff,
  Folder,
  PanelRight,
  Pencil,
  Settings,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react';
import { memo, useContext, type ComponentProps, type ReactNode } from 'react';
import {
  readOnly,
  stageLabel,
  taskName,
  type Badge,
  type Changes as ChangesData,
  type Project,
  type SessionDetail,
  type SessionSummary,
} from '../../api';
import { PHONE_LINES, cn } from '../../lib/cn';
import { THREAD_ACTIONS } from '../../lib/overlays';
import { failureCause as failureCauseOf } from '../../lib/failure';
import { threadIssueName } from '../../lib/issues';
import { plural } from '../../lib/plural';
import { SHIP_STUCK, shipStuck } from '../../lib/ship';
import { BUDGET_REACHED, STOPPED_BY_YOU, WAITING, commandsLeft, waitingWhy, type ShownState } from '../../lib/tasks';
import { usePane } from '../../lib/shownPane';
import { stopWords } from '../../lib/stop';
import { PAGE_TITLE } from '../../lib/workPages';
import { awaitsUser } from '../../lib/transcript';
import { turnBusy } from '../../lib/turnState';
import { sameOutsideTranscript } from '../../state/same';
import { GitLabItemsContext, KindGlyph } from '../GitLabStrip';
import { SetUpGitButton } from '../SetUpGitButton';
import {
  HostMark,
  InlineName,
  ProjectBadge,
  STATE_LABELS,
  StateLabel,
  TaskTitle,
  useMedia,
  type StatusWord,
} from '../common';
import { useActions } from '../Subagents';
import { canRename, shipActions, taskMenuItems, useTaskActions } from '../taskActions';
import { hasSetup } from '../workColumn/hasSetup';
import { SettleChip } from './SettleChip';
import { Button } from '../ui/button';
import { PHONE } from '../../lib/phone';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Tip } from '../ui/tooltip';

export interface HeaderProps {
  leading?: ReactNode;
  /** The Task, read for its summary alone: the comparator below holds the header through frames that change nothing else. */
  session: SessionDetail;
  project: Project | undefined;
  state: ShownState;
  changes: ChangesData | null;
  /** What the finished turn's own record shows failed ("tests fail, a claim contradicted"), for the chip's hover only; '' when nothing did. */
  failures: string;
  /** Why a failed Thread failed (lib/failure), for the chip's hover. */
  failureCause?: string;
  onOpenChanges: () => void;
  /** Reads Changes again: after Set up git here, so the panel does not wait for its next poll. Stable across renders. */
  onRefreshChanges: () => void;
  onOpenFiles: () => void;
  terminalOpen: boolean;
  /** A command of the owner runs in it, also while it is closed. */
  terminalRuns: boolean;
  onTerminal: () => void;
  /** The finished turn has evidence to read (checks, claims, files), or it failed to load: without git the menu leads to it. */
  evidence?: boolean;
  /** The work column's button, while the column can sit beside the conversation: whether it shows, what a press does, and the press. */
  column?: { shown: boolean; label: string; onToggle: () => void } | null;
  /** The Thread that started this one, as the trail's first crumb (`session.spawned_by`): its name, undefined once it is gone, and its Project's badge. */
  spawnerName?: string;
  spawnerBadge?: Badge;
}

const CAN_SETTLE = 'Can settle';

/**
 * The header's state in words, the same few as the Thread list's (lib/tasks taskStatus); who stopped it, a phase or the
 * finished turn's failures are its detail, never another state. The bar says it by its fill and its name; a phone, which
 * has no sidebar beside it, also shows the glyph after the title.
 */
function headerState(
  session: SessionSummary,
  state: ShownState,
  failures: string,
  failureCause?: string,
): { word: string; detail?: string; icon?: ReactNode } {
  let detail = session.state_detail && session.state !== 'failed' ? session.state_detail : undefined;
  let word = STATE_LABELS[state];
  let icon: ReactNode;
  // "Stopped", with what stopped it when it was not you (lib/stop).
  const stop = state === 'cancelled' ? stopWords(session) : null;
  if (session.waiting) return { word: WAITING, detail: waitingWhy(session.waiting) };
  if (!turnBusy(state) && shipStuck(session)) return { word: SHIP_STUCK, detail: session.ship?.reason };
  if (state === 'working' && session.budget?.wrapping_up) {
    detail = 'Wrapping up: budget reached, tools are denied and the agent is writing a handoff';
  } else if (stop) {
    word = stop.short;
    detail = stop.title;
    if (stop.notYours) icon = <CircleStop aria-hidden="true" className="size-3.5 text-warning" />;
  } else if (state === 'closed' && session.not_started) {
    // A new branch is closed only until its first message.
    detail = 'Branched; starts with your first message';
  } else if (state === 'failed' || state === 'retrying') {
    // Why it failed, when known (lib/failure); its own text stays in the conversation.
    detail = failureCause ?? failureCauseOf(session);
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
    word = CAN_SETTLE;
    detail = session.settle_suggestion;
    icon = <CheckCheck aria-hidden="true" className="size-3.5 shrink-0 text-muted" />;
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
      <Menu
        trigger={
          <Button size="icon" aria-label="Show the thread that started this one" className="shrink-0" tone="neutral">
            <Ellipsis />
          </Button>
        }
      >
        <MenuItem onClick={open}>{name || 'New thread'}</MenuItem>
      </Menu>
    );
  } else {
    crumb = (
      <Tip label={`Started by ${name || 'New thread'}. Open it`}>
        <Button variant="ghost" size="sm" className="flex min-w-0 max-w-60 shrink justify-start" onClick={open}>
          {badge && <ProjectBadge badge={badge} />}
          <span className="truncate">{name || 'New thread'}</span>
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

/** The header's state chip: a read-only Thread's stage, a request that waits, else the state of a Thread at rest. */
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
    return <StateLabel status={settled ? 'Settled' : 'Archived'} className="ml-1 max-sm:hidden" />;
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
  // The live line over the message field says that it works, and at what: here it would be said twice.
  if (turnBusy(state) && !session.waiting) return null;
  const finished = shown.word === STATE_LABELS.completed;
  const stopped = shown.word === STOPPED_BY_YOU;
  // Where its settle check is, of a thread that the service checks: completed, and not about to go on.
  const settles = state === 'completed' && !session.waiting;
  const status = stopped
    ? 'Stopped'
    : shown.word === WAITING || shown.word === SHIP_STUCK
      ? shown.word
      : STATE_LABELS[state];
  const label = (
    <StateLabel
      status={status as StatusWord}
      bare={phone}
      text={shown.word}
      icon={shown.icon}
      title={shown.detail ?? (finished ? 'Turn finished' : undefined)}
      // Done asks nothing: the glyph alone keeps the colour of the state.
      tint={finished || stopped || shown.word === BUDGET_REACHED ? 'neutral' : undefined}
      className={cn(!phone && !settles && 'ml-1')}
    />
  );
  if (!settles) return label;
  return (
    <SettleChip session={session} phone={phone}>
      {label}
    </SettleChip>
  );
}

/** Without git there is no Changes: the warning says why, and offers to set git up. */
function NoGitWarning({
  session,
  noGit,
  onDone,
}: Readonly<{
  session: SessionSummary;
  noGit: NonNullable<Project['no_git']>;
  onDone: ComponentProps<typeof SetUpGitButton>['onDone'];
}>) {
  return (
    <Popover
      side="top"
      className="w-80"
      title={noGit === 'not_installed' ? 'Git is not installed' : 'Not a Git repository'}
      description={
        <>
          {noGit === 'not_installed' ? (
            'The server has no git in a standard location'
          ) : (
            <>
              <code className="font-mono text-caption break-all">{session.workdir}</code> is not in a Git repository
            </>
          )}
          , so this thread has no Changes view.
          {noGit === 'not_installed' &&
            ' Install it there, for example with sudo apt install git or sudo dnf install git.'}
        </>
      }
      trigger={
        <Button id="no-git" size="md" tone="warning">
          <TriangleAlert />
          <span className="max-sm:sr-only">
            {noGit === 'not_installed' ? 'Git not installed' : 'Not a Git repository'}
          </span>
        </Button>
      }
    >
      {noGit === 'not_repository' && <SetUpGitButton session={session} onDone={onDone} />}
    </Popover>
  );
}

/**
 * The Thread's header: its Project and state, small, over its name; then the work column's button, Terminal and the actions menu.
 * Changes, Files with the published pages, and the pages on the web are in the actions menu too, so they stay near while
 * the panel and the column are closed. A phone folds Terminal into the menu. The branch is on the composer's control row
 * (PlaceFoot).
 */
export const TaskHeader = memo(
  function TaskHeader({
    leading,
    session,
    project,
    state,
    changes,
    failures,
    failureCause,
    onOpenChanges,
    onRefreshChanges,
    onOpenFiles,
    terminalOpen,
    terminalRuns,
    onTerminal,
    evidence,
    column,
    spawnerName,
    spawnerBadge,
  }: Readonly<HeaderProps>) {
    const actions = useTaskActions();
    const ways = useActions();
    const renaming = actions.renaming?.id === session.id && actions.renaming.place === 'header';
    const busy = !!actions.busy[session.id];
    // Its last copy shows for longer than a moment, until the present one comes.
    const refreshing = usePane((pane) => pane.refreshing);
    const name = taskName(session);
    const noGit = project?.no_git;
    // Below `sm` the title keeps the row: the state shows its glyph alone, and Terminal moves into the actions menu.
    const phone = useMedia(PHONE);
    const gitlab = useContext(GitLabItemsContext)?.state;
    const work: ActionItem[] = [];
    // The Thread's own read also tells of a folder in no repository, such as a No Project folder.
    if (!noGit && !changes?.no_git) {
      const files = changes?.supported ? changes.files.length : 0;
      work.push({
        key: 'changes',
        label: 'Changes',
        hint: files ? plural(files, 'file') : undefined,
        icon: <FileDiff />,
        takesFocus: true,
        onSelect: onOpenChanges,
      });
    } else if (evidence)
      work.push({ key: 'changes', label: 'Evidence', icon: <FileDiff />, takesFocus: true, onSelect: onOpenChanges });
    work.push(...shipActions(session, actions));
    work.push({
      key: 'files',
      label: 'Files',
      hint: session.artifacts ? plural(session.artifacts, 'page') : undefined,
      icon: <Folder />,
      takesFocus: true,
      onSelect: onOpenFiles,
    });
    const web: ActionItem[] = [];
    const page = (key: string, label: string, alone: string, icon: ReactNode, url: string) =>
      web.push({ key, label, alone, icon, href: url });
    // The server fills the Project's branch link with the Thread's branch, or origin's default one while it is not pushed.
    const branchHref = session.branch_link_url;
    const branch = session.branch ?? project?.branch;
    if (branchHref) {
      const pushed = session.branch_link_branch === branch;
      page(
        'branch-link',
        pushed ? `Branch ${branch}` : `Branch ${session.branch_link_branch}: ${branch} is not pushed`,
        pushed ? `Open ${branch} on the web` : `${branch} is not pushed: open ${session.branch_link_branch}`,
        <HostMark href={branchHref} />,
        branchHref,
      );
    }
    const mr = [...(gitlab?.merge_requests ?? [])].sort(
      (a, b) => Number(b.state === 'opened') - Number(a.state === 'opened') || b.iid - a.iid,
    )[0];
    if (mr)
      page(
        'merge-request',
        `Merge request !${mr.iid}`,
        `Open merge request !${mr.iid}`,
        <KindGlyph r={{ kind: 'mr', id: mr.iid }} draft={mr.draft} />,
        mr.web_url,
      );
    const { issue } = session;
    if (issue)
      page(
        'issue',
        `Issue ${threadIssueName(issue)}`,
        `Open issue ${threadIssueName(issue)}`,
        <CircleDot />,
        issue.url,
      );
    const projectWeb = project?.web_url;
    if (projectWeb)
      page(
        'project-web',
        'Project',
        'Open project on the web',
        <HostMark href={projectWeb} branchLink={project.branch_link} />,
        projectWeb,
      );

    const onPhone: ActionItem[] = [];
    if (phone && project)
      onPhone.push({
        key: 'terminal',
        label: terminalOpen ? 'Close terminal' : 'Open terminal',
        hint: terminalRuns ? 'a command runs' : undefined,
        icon: <SquareTerminal />,
        takesFocus: !terminalOpen,
        onSelect: onTerminal,
      });
    // The message field of a phone has no room for "…" beside the ring.
    if (phone && ways && hasSetup(session))
      onPhone.push({
        key: 'setup',
        label: PAGE_TITLE.setup,
        icon: <Bot />,
        takesFocus: true,
        onSelect: () => ways.open({ kind: 'setup' }),
      });
    // A phone has Search behind the list of threads: three steps from here, where a desktop has two.
    const { editProject } = actions;
    if (phone && editProject && project)
      onPhone.push({
        key: 'project-settings',
        label: 'Project settings…',
        icon: <Settings />,
        onSelect: () => editProject(project.id, document.getElementById(THREAD_ACTIONS)),
      });
    const items = taskMenuItems(session, actions, 'header', { work, web, phone: onPhone });
    const renamable = canRename(session, actions);
    // The state is the card's still fill and its name (DESIGN.md Thread header); a read-only Thread's stage chip stands for it.
    const shown = headerState(session, state, failures, failureCause);
    const word = readOnly(session) ? stageLabel(session) : shown.word;

    return (
      <header className="relative z-10 flex shrink-0 border-b border-hairline px-1.5 py-1.5 sm:px-2 [@media(max-height:40rem)]:py-0.5">
        <div
          role="group"
          aria-label={`State: ${word}`}
          className={cn('flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 sm:pr-1', !leading && 'sm:pl-4')}
        >
          {leading}
          {/* In a low pane, such as a phone held sideways, both lines are one: the title, then the project and the state. */}
          <div className="group/title flex min-w-28 flex-1 flex-col [@container_(height<20rem)]:flex-row-reverse [@container_(height<20rem)]:items-center [@container_(height<20rem)]:justify-end [@container_(height<20rem)]:gap-3">
            {/* Where it belongs and how it is, small; then its name. */}
            <div className="flex h-5 min-w-0 items-center gap-1.5 text-meta text-muted">
              {session.spawned_by && (
                <ParentCrumb id={session.spawned_by} name={spawnerName} badge={spawnerBadge} phone={phone} />
              )}
              {project && (
                <>
                  <ProjectBadge badge={project.badge} size="s" />
                  <span className="min-w-0 truncate">{project.name}</span>
                </>
              )}
              {/* The state, in the Thread list's label (StateLabel); a finished thread's opens its settle check. A phone keeps the glyph alone, and a settled or archived one says so in its composer row. */}
              <HeaderState session={session} state={state} shown={shown} phone={phone} />
              {/* A Task action in flight is words: nothing in the header turns. */}
              {(busy || refreshing) && (
                <output className="shrink-0">{refreshing ? 'Refreshing thread…' : 'Updating…'}</output>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
              {renaming ? (
                <InlineName
                  initial={taskName(session)}
                  label="Thread name"
                  className="h-8 max-w-md text-title"
                  onSave={(v) => void actions.rename(session.id, v)}
                  onCancel={actions.cancelRename}
                  onSuggest={actions.regenerateTitle && (() => actions.regenerateTitle!(session.id))}
                  suggesting={!!session.title_pending || !!actions.titling?.[session.id]}
                />
              ) : (
                <h1
                  className={cn('min-w-0 truncate text-heading text-ink max-sm:text-title', PHONE_LINES)}
                  title={name || undefined}
                  onDoubleClick={() => renamable && actions.startRename(session.id, 'header')}
                >
                  <TaskTitle session={session} />
                </h1>
              )}
              {/* The pencil keeps its slot after the title and only fades in when the title is hovered or it is focused: nothing beside it moves. */}
              {renamable && !renaming && (
                <Tip label="Rename">
                  <Button
                    size="icon"
                    aria-label="Rename thread"
                    className="shrink-0 opacity-0 group-hover/title:opacity-100 focus-visible:opacity-100 max-sm:hidden"
                    tone="neutral"
                    onClick={() => actions.startRename(session.id, 'header')}
                  >
                    <Pencil />
                  </Button>
                </Tip>
              )}
            </div>
          </div>
          {noGit && <NoGitWarning session={session} noGit={noGit} onDone={onRefreshChanges} />}
          {column && (
            <Tip label={column.label}>
              <Button
                id="work-column-toggle"
                size="icon-md"
                aria-label="Work column"
                // The column itself shows that it is open: no pressed fill beside it.
                aria-expanded={column.shown}
                tone="neutral"
                onClick={column.onToggle}
              >
                <PanelRight />
              </Button>
            </Tip>
          )}
          {project && !phone && (
            <Tip label={`Terminal in ${project.name}${terminalRuns ? ', a command runs' : ''}`}>
              <Button
                id="terminal-link"
                size="icon-md"
                aria-pressed={terminalOpen}
                aria-label={terminalRuns ? 'Terminal, a command runs' : 'Terminal'}
                tone={terminalRuns ? 'work' : 'neutral'}
                onClick={onTerminal}
              >
                <SquareTerminal />
              </Button>
            </Tip>
          )}
          <Menu
            align="end"
            trigger={
              <Button id={THREAD_ACTIONS} size="icon-md" aria-label="Thread actions" tone="neutral">
                <Ellipsis />
              </Button>
            }
          >
            {() =>
              // More than a phone's two lines hold: the whole name is one tap away.
              phone && name.length > 50 ? (
                <MenuGroup label={name}>
                  <ActionItems items={items} />
                </MenuGroup>
              ) : (
                <ActionItems items={items} />
              )
            }
          </Menu>
        </div>
      </header>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof HeaderProps)[]).every(
      (key) => a[key] === b[key] || (key === 'session' && sameOutsideTranscript(a.session, b.session)),
    ),
);
