import {
  CheckCheck,
  ChevronRight,
  CircleCheck,
  Clock,
  FilePen,
  CloudOff,
  FolderPlus,
  GitBranch,
  Inbox,
  RefreshCw,
  Repeat,
  Settings as SettingsIcon,
  Search,
  SquarePen,
} from 'lucide-react';
import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { describeError, readOnly, taskName, type Project, type SearchResults, type SessionSummary } from '../api';
import { useApi } from '../ApiContext';
import { cn } from '../lib/cn';
import { diskLowText } from '../lib/worktrees';
import { MOTION_NOTICE, motionNoticeDue } from '../lib/motion';
import {
  filteredProject,
  groupTasks,
  needsYouNow,
  putAwayWork,
  sidebarTasks,
  taskStatus,
  type Unread,
} from '../lib/tasks';
import type { Connection } from '../state';
import {
  BAR_ROW,
  Dot,
  InlineName,
  ProjectBadge,
  Skeleton,
  StateLabel,
  TaskTitle,
  WorkingMark,
  dateTime,
  relTime,
  useApp,
  useMinuteTick,
} from './common';
import { lineCountsText } from '../lib/cost';
import { ProjectFilterPicker } from './ProjectPicker';
import { canRename, taskMenuItems, useTaskActions } from './taskActions';
import { Button, rowClass as baseRowClass } from './ui/button';
import { Collapse, FLASH_MS, usePresence } from './ui/collapse';
import { CommandDialog } from './ui/dialog';
import { ContextMenu, useLazyContextMenu, type ActionItem } from './ui/menu';
import { Popover } from './ui/popover';
import { Tip } from './ui/tooltip';
import { Uam } from './ui/uam';
import { UsageButton } from './UsageButton';
import { restartNotice } from './UamService';
import { BUILD_VERSION, shortVersion } from '../lib/update';

/** Project-level navigation and actions. */
export interface WorkspaceActions {
  /** Opens the New task palette (or the draft at once when there is one Project). */
  onNewTask: () => void;
  onAddProject: () => void;
  /** Edit project: the one place for a Project's name, defaults, previous sessions and removal. */
  onEditProject: (p: Project) => void;
  /** A Project's routines, in the main pane. */
  onRoutines: (p: Project) => void;
  /** Whether Routines is showing; the sidebar's Routines button opens every Project's, or closes the view. */
  routinesOpen: boolean;
  onAllRoutines: () => void;
  /** The Project the sidebar is filtered to; null shows every Project. Remembered per browser. */
  filter: string | null;
  onFilter: (id: string | null) => void;
  /** Whether the sidebar (or, on a narrow screen, the drawer) is showing. */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Whether Home (the Needs you overview) is the active view. */
  homeOpen: boolean;
  /** Opens actionable Home without collapsing the desktop sidebar. */
  onHome: () => void;
  settingsOpen: boolean;
  /** Opens Settings, or with a target on that page: Token costs' prices. */
  onSettings: (target?: 'token-prices') => void;
  /** Starts the settle check of every finished Thread not checked yet and resolves to how many it checks; rejects once the failure is shown. From the logo's right-click menu. */
  onSuggestSettle?: () => Promise<number>;
}

/**
 * The sidebar toggle (Ctrl/Cmd+B). In the sidebar header it hides the sidebar; at the start
 * of the main pane's header, once hidden, it brings it back. On a narrow screen it opens
 * and closes the drawer instead.
 */
export function SidebarToggle({
  id,
  open,
  onToggle,
  size = 'icon',
  wordmark = false,
  count = 0,
  side,
  className,
  onSuggestSettle,
}: Readonly<{
  id?: string;
  open: boolean;
  onToggle: () => void;
  size?: 'icon' | 'icon-md';
  wordmark?: boolean;
  /** Tasks that need you, shown on the button (beside the wordmark in the sidebar header); hidden at zero. */ count?: number;
  side?: TipSide;
  className?: string;
  /** Gives the logo a right-click (long-press) menu, with no visible hint: Suggest auto settle, then a short line on what it started. */
  onSuggestSettle?: () => Promise<number>;
}>) {
  const label = (open ? 'Hide sidebar' : 'Show sidebar') + (count > 0 ? `, ${count} need you` : '');
  const context = useLazyContextMenu();
  const [started, setStarted] = useState('');
  useEffect(() => {
    if (!started) return;
    const done = setTimeout(() => setStarted(''), 3000);
    return () => clearTimeout(done);
  }, [started]);
  const toggle = (
    <Tip
      side={side}
      label={
        <>
          {label}
          <span className="block text-on-primary/70">Ctrl+B</span>
        </>
      }
    >
      <Button
        id={id}
        size={wordmark ? 'md' : size}
        aria-label={label}
        aria-expanded={open}
        aria-keyshortcuts="Control+B Meta+B"
        className={cn('[&_svg]:size-4', wordmark && 'px-2', className)}
        onClick={onToggle}
      >
        {wordmark ? (
          <span className="text-title font-semibold text-ink [&_svg]:size-[1em]!">
            <Uam />
          </span>
        ) : (
          <Brand markOnly />
        )}
        {count > 0 && (
          <span
            aria-hidden="true"
            className={cn(
              'flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 text-meta font-semibold text-on-primary tabular-nums',
              !wordmark && 'absolute -top-0.5 -right-0.5 pointer-coarse:top-0.5 pointer-coarse:right-0.5',
            )}
          >
            {count}
          </span>
        )}
      </Button>
    </Tip>
  );
  if (!onSuggestSettle) return toggle;
  const items: ActionItem[] = [
    {
      key: 'suggest-settle',
      label: 'Suggest auto settle',
      icon: <CheckCheck />,
      onSelect: () =>
        void onSuggestSettle().then(
          (n) => setStarted(n ? `Checking ${n} ${n === 1 ? 'thread' : 'threads'}…` : 'No finished threads to check'),
          () => {},
        ),
    },
  ];
  return (
    <span {...context.shell} className="relative inline-flex">
      {toggle}
      {context.menu(<ContextMenu.Actions items={items} />)}
      {started && (
        <span
          role="status"
          className="absolute top-full left-0 z-40 mt-1 rounded-md bg-float px-2.5 py-1.5 text-caption whitespace-nowrap text-body shadow-float transition-opacity duration-150 starting:opacity-0"
        >
          {started}
        </span>
      )}
    </span>
  );
}

type TipSide = 'top' | 'right';

/**
 * The header's "N can settle": the Threads the settle check marked, in the rows' own double tick. It opens their list,
 * each with its name (opens it) and Settle; the list never filters the sidebar. Absent at zero; a phone shows the tick and number.
 */
function CanSettleButton({ sessions }: Readonly<{ sessions: SessionSummary[] }>) {
  const a = useTaskActions();
  const ready = sessions.filter((s) => (s.stage ?? 'active') === 'active' && !!s.settle_suggestion && !readOnly(s));
  if (ready.length === 0) return null;
  const label = `${ready.length} can settle`;
  return (
    <Popover.Root>
      <Popover.Trigger
        render={<Button size="xs" variant="ghost" aria-label={label} className="ml-1 gap-1 font-normal text-muted" />}
      >
        <CheckCheck aria-hidden="true" />
        <span className="tabular-nums">{ready.length}</span>
        <span className="max-sm:hidden">can settle</span>
      </Popover.Trigger>
      <Popover.Content
        side="bottom"

        className="w-72 max-h-(--available-height) overflow-y-auto"
      >
        <Popover.Title className="text-eyebrow text-muted uppercase">Can settle</Popover.Title>
        <ul className="flex flex-col">
          {ready.map((s) => {
            const name = taskName(s) || 'New thread';
            return (
              <li key={s.id} className="flex min-h-8 items-center gap-2">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left text-ui text-ink hover:underline"
                  onClick={() => a.select(s.id)}
                >
                  {name}
                </button>
                <Button
                  size="xs"
                  variant="secondary"
                  aria-label={`Settle ${name}`}
                  loading={!!a.busy[s.id]}
                  onClick={() => a.settle(s.id)}
                >
                  Settle
                </Button>
              </li>
            );
          })}
        </ul>
      </Popover.Content>
    </Popover.Root>
  );
}

/* ---------- Header and footer controls (the sidebar's, and the collapsed rail's) ---------- */

/** `labelled`: named in words beside its glyph (the sidebar's header); the collapsed rail keeps the glyph alone, its name in a tip. */
/** New thread, named in its tip; `tonal` (the sidebar header's) keeps the fill that marks it the main action. */
function NewTaskButton({
  actions,
  id,
  side,
  tonal = false,
}: Readonly<{ actions: WorkspaceActions; id?: string; side?: TipSide; tonal?: boolean }>) {
  return (
    <Tip
      side={side}
      label={
        <>
          New thread<span className="block text-on-primary/70">Alt+N</span>
        </>
      }
    >
      <Button
        id={id}
        variant={tonal ? 'secondary' : 'ghost'}
        size="icon"
        aria-label="New thread"
        aria-keyshortcuts="Alt+N"
        className={tonal ? 'max-sm:ml-auto' : 'text-muted'}
        onClick={actions.onNewTask}
      >
        <SquarePen />
      </Button>
    </Tip>
  );
}

function AddProjectButton({ actions, side }: Readonly<{ actions: WorkspaceActions; side?: TipSide }>) {
  return (
    <Tip label="Add project" side={side}>
      <Button size="icon" aria-label="Add project" className="text-muted" onClick={actions.onAddProject}>
        <FolderPlus />
      </Button>
    </Tip>
  );
}

function FilterButton({
  projects,
  actions,
  side,
}: Readonly<{ projects: Project[]; actions: WorkspaceActions; side?: TipSide }>) {
  return (
    <ProjectFilterPicker
      projects={projects}
      filter={actions.filter}
      onFilter={actions.onFilter}
      onEdit={actions.onEditProject}
      onRoutines={actions.onRoutines}
      side={side === 'right' ? 'right' : undefined}
    />
  );
}

function RoutinesButton({ actions, side }: Readonly<{ actions: WorkspaceActions; side?: TipSide }>) {
  return (
    <Tip label="Routines" side={side}>
      <Button
        size="icon"
        aria-label="Routines"
        aria-pressed={actions.routinesOpen}
        className="text-muted"
        onClick={actions.onAllRoutines}
      >
        <Clock />
      </Button>
    </Tip>
  );
}

/**
 * An icon with its name in a tip: the rail's and the sidebar footer's. A `notice` (something waiting there) is an
 * amber dot on the icon's corner, its sentence in the tip and the button's description; the name stays the same.
 */
function FooterButton({
  label,
  icon,
  pressed,
  onClick,
  side,
  notice,
}: Readonly<{
  label: string;
  icon: ReactNode;
  pressed: boolean;
  onClick: () => void;
  side?: TipSide;
  notice?: string;
}>) {
  const noticeId = useId();
  return (
    <>
      <Tip
        label={
          notice ? (
            <>
              {label}
              <span className="block text-on-primary/70">{notice}</span>
            </>
          ) : (
            label
          )
        }
        side={side}
      >
        <Button
          size="icon"
          aria-label={label}
          aria-pressed={pressed}
          aria-describedby={notice ? noticeId : undefined}
          className="text-muted"
          onClick={onClick}
        >
          {icon}
          {notice && <Dot tone="warning" className="absolute top-0.5 right-0.5" />}
        </Button>
      </Tip>
      {notice && (
        <span id={noticeId} className="sr-only">
          {notice}
        </span>
      )}
    </>
  );
}

function SettingsButton({ actions, side }: Readonly<{ actions: WorkspaceActions; side?: TipSide }>) {
  const meta = useApp().meta;
  const cliUpdate = meta?.providers.some((p) => p.cli_update);
  const notice = [
    restartNotice(meta?.service),
    cliUpdate && 'Copilot CLI update available',
    diskLowText(meta?.disk),
    motionNoticeDue() && MOTION_NOTICE,
  ]
    .filter(Boolean)
    .join('; ');
  return (
    <FooterButton
      label="Settings"
      icon={<SettingsIcon />}
      pressed={actions.settingsOpen}
      onClick={() => actions.onSettings()}
      side={side}
      notice={notice || undefined}
    />
  );
}

/**
 * The rail's connection: silent while connected (the status is for screen readers), a warning or
 * error glyph with its sentence in a tip once the stream is lost. Colour is never the only sign.
 */
function ConnectionMark({ connection, side }: Readonly<{ connection: Connection; side?: TipSide }>) {
  if (connection === 'connected' || connection === 'connecting')
    return <output className="sr-only">{CONNECTION_TEXT[connection]}</output>;
  const Icon = connection === 'offline' ? CloudOff : RefreshCw;
  return (
    <Tip label={CONNECTION_TEXT[connection]} side={side}>
      <output
        className={cn(
          'flex size-7 items-center justify-center',
          connection === 'offline' ? 'text-error' : 'text-warning',
        )}
      >
        <Icon aria-hidden="true" className="size-4" />
        <span className="sr-only">{CONNECTION_TEXT[connection]}</span>
      </output>
    </Tip>
  );
}

/** "v0.7.1-161-g228dbee0" reads as "v0.7.1+161"; the tip keeps the whole build. Release versions read as they are. */
function VersionMeta({ version }: Readonly<{ version: string }>) {
  const build = BUILD_VERSION.exec(version);
  const short = shortVersion(version);
  return (
    <Tip
      label={
        <>
          UAM {version}
          {build && (
            <span className="block text-on-primary/70">{`${build[2]} ${build[2] === '1' ? 'commit' : 'commits'} after ${build[1]}, build ${build[3]}${build[4] ? ', with local changes' : ''}`}</span>
          )}
        </>
      }
    >
      <span data-version className="min-w-0 truncate text-meta text-muted tabular-nums">
        {short}
      </span>
    </Tip>
  );
}

/**
 * Clickable Needs you entry for the collapsed rail: opens actionable Home without expanding the sidebar.
 * Carries the Needs you count on its corner while active; quiet when zero.
 */
function NeedsYouRailButton({ count, actions }: Readonly<{ count: number; actions: WorkspaceActions }>) {
  const label = count > 0 ? `Needs you, ${count}` : 'Needs you';
  return (
    <Tip label={count > 0 ? `Needs you (${count})` : 'Needs you'} side="right">
      <Button
        size="icon"
        aria-label={label}
        aria-current={actions.homeOpen ? 'page' : undefined}
        className={cn(
          count > 0
            ? actions.homeOpen
              ? 'bg-attention-wash text-attention not-aria-disabled:hover:bg-attention-wash not-aria-disabled:hover:text-attention'
              : 'text-attention not-aria-disabled:hover:text-attention'
            : actions.homeOpen
              ? 'bg-selection text-ink not-aria-disabled:hover:bg-selection'
              : 'text-muted',
        )}
        onClick={actions.onHome}
      >
        <Inbox />
        {count > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 text-meta font-semibold text-on-primary tabular-nums pointer-coarse:top-0.5 pointer-coarse:right-0.5"
          >
            {count}
          </span>
        )}
      </Button>
    </Tip>
  );
}

/**
 * Clickable Needs you navigation row for the expanded sidebar: split from the logo collapse button so one click opens
 * actionable Home while the desktop sidebar stays put. Hidden at zero count's number, lit in attention when waiting.
 */
function NeedsYouNavButton({ count, actions }: Readonly<{ count: number; actions: WorkspaceActions }>) {
  const label = count > 0 ? `Needs you, ${count}` : 'Needs you';
  return (
    <div className="shrink-0 px-2 pb-1">
      <button
        type="button"
        aria-label={label}
        aria-current={actions.homeOpen ? 'page' : undefined}
        className={cn(
          baseRowClass,
          'h-8 px-2.5 py-0 font-medium focus-visible:-outline-offset-2 pointer-coarse:h-11',
          count > 0
            ? actions.homeOpen
              ? 'bg-attention-wash text-attention hover:bg-attention-wash hover:text-attention aria-[current=page]:bg-attention-wash'
              : 'text-attention hover:bg-fill-hover hover:text-attention'
            : actions.homeOpen
              ? 'bg-selection text-ink aria-[current=page]:bg-selection'
              : 'text-muted',
        )}
        onClick={actions.onHome}
      >
        <Inbox aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Needs you</span>
        {count > 0 && (
          <span aria-hidden="true" className="shrink-0 text-caption font-semibold tabular-nums">
            {count}
          </span>
        )}
      </button>
    </div>
  );
}

/**
 * The collapsed sidebar (wide layout): a narrow rail (`--spacing-rail-collapsed`) on the sidebar's floor. At the top the UAM
 * mark (shows the sidebar), then Needs you (opens Home without expanding the rail), the Project filter, Routines, Add project and New task,
 * in the sidebar header's order; at the foot Settings and the connection. Each is the expanded
 * sidebar's own control, so it opens the same thing; tips open to the right.
 */
export function SidebarRail({
  projects,
  actions,
  connection,
  count,
}: Readonly<{ projects: Project[]; actions: WorkspaceActions; connection: Connection; count: number }>) {
  const anyProject = projects.length > 0;
  return (
    <nav aria-label="Sidebar" className="flex h-full w-rail-collapsed flex-col items-center bg-rail pb-2 text-body">
      <div className="flex h-header shrink-0 items-center">
        <SidebarToggle
          id="sidebar-show"
          open={false}
          onToggle={actions.onToggleSidebar}
          side="right"
          onSuggestSettle={actions.onSuggestSettle}
        />
      </div>
      <div className="flex flex-col items-center gap-1.5 pointer-coarse:gap-4">
        {anyProject && <NeedsYouRailButton count={count} actions={actions} />}
        {anyProject && <FilterButton projects={projects} actions={actions} side="right" />}
        {projects.length > 0 && <RoutinesButton actions={actions} side="right" />}
        <AddProjectButton actions={actions} side="right" />
        {anyProject && <NewTaskButton actions={actions} side="right" />}
      </div>
      <span className="flex-1" />
      <div className="flex flex-col items-center gap-1.5 pointer-coarse:gap-4">
        <SettingsButton actions={actions} side="right" />
        <UsageButton side="right" onAddPrices={() => actions.onSettings('token-prices')} />
        <ConnectionMark connection={connection} side="right" />
      </div>
    </nav>
  );
}

export const CONNECTION_TEXT: Record<Connection, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Connection lost, reconnecting. Work continues on the server.',
  offline: 'Offline, retrying. Work continues on the server.',
};

const CONNECTION_TONE = {
  connecting: 'warning',
  connected: 'success',
  reconnecting: 'warning',
  offline: 'error',
} as const;

const SHELVES_KEY = 'uam.shelves';

function readShelves(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(SHELVES_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** The u mark: a lowercase u in ink whose right stem ends in an accent dot, the agent. The app icons draw it on a graphite tile. */
export function Brand({ className, markOnly = false }: Readonly<{ className?: string; markOnly?: boolean }>) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <svg aria-hidden="true" viewBox="3 3 14 14" className="size-4 shrink-0">
        <path
          d="M6 5.4V10.4A4 4 0 0 0 14 10.4V9.4"
          fill="none"
          strokeWidth="2.6"
          strokeLinecap="round"
          className="stroke-ink"
        />
        <circle cx="14" cy="5.4" r="1.9" className="fill-accent" />
      </svg>
      {!markOnly && <span className="text-title font-semibold text-ink">UAM</span>}
    </span>
  );
}

/* ---------- Keyboard navigation ---------- */

const NAV = '[data-nav]:not([disabled])';
/** The list's rows on screen: a closed shelf's rows are inert. */
const navRows = (root: Element) =>
  Array.from(root.querySelectorAll<HTMLElement>(NAV)).filter(
    (el) => el.offsetParent !== null && !el.closest('[inert]'),
  );

/**
 * The list is one tab stop (roving `tabIndex`). Arrow keys move between the Task and shelf rows on screen (a
 * closed shelf's rows are inert), Home/End jump; Right reaches a row's Settle and Left comes back.
 */
function onListKeyDown(e: KeyboardEvent<HTMLElement>) {
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT') return;
  const rows = navRows(e.currentTarget);
  // From a row's hover action (Settle), move relative to that row.
  const current =
    target.closest('[data-task-row]')?.querySelector<HTMLElement>('[data-nav]') ??
    target.closest<HTMLElement>('[data-nav]');
  const i = rows.indexOf(current as HTMLElement);
  const focus = (n: number) => {
    rows[Math.max(0, Math.min(rows.length - 1, n))]?.focus();
    e.preventDefault();
  };
  switch (e.key) {
    case 'ArrowDown':
      return focus(i + 1);
    case 'ArrowUp':
      return focus(i - 1);
    case 'Home':
      return focus(0);
    case 'End':
      return focus(rows.length - 1);
    case 'ArrowRight': {
      const settle = target.closest('[data-task-row]')?.querySelector<HTMLElement>('[data-settle]');
      if (!settle || settle === target) return;
      settle.focus();
      return e.preventDefault();
    }
    case 'ArrowLeft':
      if (target.matches('[data-settle]')) focus(i);
  }
}

/* ---------- Task row ---------- */

/** A shelf row's tip: the full title, its Project with the directory, and when the Task was created and settled. */
function shelfTip(s: SessionSummary, project: Project) {
  const at = (label: string, iso?: string) =>
    iso && (
      <span className="block">
        {label} <time dateTime={iso}>{dateTime(iso)}</time>
      </span>
    );
  return (
    <>
      <span className="block font-medium">{taskName(s) || 'New thread'}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      <span className="block text-on-primary/70 [overflow-wrap:anywhere]">{project.dir}</span>
      <span className="mt-1 block text-on-primary/70">
        {at('Created', s.created_at)}
        {at('Settled', s.settled_at)}
        {s.stage === 'settled' && s.settled_by && <span className="block">{SETTLED_BY[s.settled_by]}</span>}
      </span>
    </>
  );
}

/** Why the service settled a Task, in a Settled row's tip. */
const SETTLED_BY = {
  auto: 'Settled automatically after 7 quiet days',
  merged: 'Settled automatically once its branch was merged',
  reviewed: 'Settled after you reviewed it',
} as const;

/** This Task's own changes (contract C1), when the service reports them. */
type DiffStat = { files: number; additions: number; deletions: number };

/** The branch the Thread works on: its worktree's or its folder's, else (older servers, a detached head) the Project's. */
const taskBranch = (s: SessionSummary, project?: Project) => s.worktree?.branch ?? s.branch ?? project?.branch;

/** A Task row's tip, styled like a shelf row's: the full title, its Project, the state in words, the Thread's branch, the Task's changes and its folder's unsaved git work. */
function rowTip(s: SessionSummary, project: Project, status: string, diff?: DiffStat) {
  // The 7-day settle skips a Thread with unsaved work: the tip says why it is still here. The summary shows that work
  // only for a Thread in its own worktree; in a shared folder the folder's counts are not the Thread's.
  const stopsSettle = readOnly(s) ? null : putAwayWork(s);
  const quietDays = Math.floor((Date.now() - Date.parse(s.updated_at)) / 86_400_000);
  return (
    <>
      <span className="block font-medium">{taskName(s) || 'New thread'}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      <span className="mt-1 block text-on-primary/70">
        <span className="block">{status}</span>
        {s.routine_id && <span className="block">Started by a routine</span>}
        {s.settle_suggestion && <span className="block">Can settle: {s.settle_suggestion}</span>}
        {taskBranch(s, project) && (
          <span className="flex items-center gap-1">
            <GitBranch aria-hidden="true" className="size-3 shrink-0" />
            {taskBranch(s, project)}
          </span>
        )}
        {diff && diff.files > 0 && (
          <span className="block">
            {diff.files} {diff.files === 1 ? 'file' : 'files'} changed ·{' '}
            {lineCountsText(diff.additions, diff.deletions)} lines
          </span>
        )}
        {stopsSettle && quietDays >= 7 && (
          <span className="block">{`Quiet ${quietDays} days; stays active until this work is saved`}</span>
        )}
      </span>
    </>
  );
}

/** Shared task presentation; owner-specific actions stay with each caller. */
export function TaskRowContent({
  session,
  project,
  selected,
  unread,
  settleable = false,
}: Readonly<{ session: SessionSummary; project?: Project; selected: boolean; unread: boolean; settleable?: boolean }>) {
  const status = taskStatus(session, unread);
  const changed = session.diff?.files ?? 0;
  // On the row only off the Project folder's current branch (the tip always names it); a folder on no named branch (a detached head) compares the Project's default.
  const own = taskBranch(session, project);
  const branch = own === (project?.branch ?? project?.default_branch) ? undefined : own;
  // Active threads take the semantic activity token; only a waiting state keeps a filled tag.
  const live = status.label === 'Working' || status.label === 'Starting';
  // The settle suggestion is the state word itself: "Can settle" where the row said Finished. Hover still turns it into Settle.
  const suggested = status.label === 'Finished' && !!session.settle_suggestion;
  const finishedRead = status.label === 'Finished' && !unread && !suggested;
  return (
    <>
      <span className="flex w-full min-w-0 items-center gap-1.5">
        {project && <ProjectBadge badge={project.badge} />}
        {/* The name and the branch share what the state leaves: a long branch truncates first, the name past 60% of it. */}
        <span className="flex min-w-0 items-center gap-1.5 font-normal text-muted">
          <span className={cn('truncate', branch ? 'max-w-[60%] shrink-0' : 'min-w-0')}>
            {project?.name ?? 'Project'}
          </span>
          {branch && (
            <span className="min-w-0 truncate text-meta font-normal text-muted">
              <span aria-hidden="true" className="mr-1.5 text-faint">
                ·
              </span>
              <GitBranch aria-hidden="true" className="mr-1 inline-block size-3 align-text-bottom" />
              <span>{branch}</span>
            </span>
          )}
        </span>
        {/* The files this Thread changed, after its name: its own, never its folder's. Glyph and count, the words for screen readers. */}
        {changed > 0 && (
          <span className="flex shrink-0 items-center gap-0.5 text-meta font-normal text-warning tabular-nums">
            <FilePen aria-hidden="true" className="size-3" />
            {changed}
            <span className="sr-only">
              {changed} {changed === 1 ? 'file' : 'files'} changed by this thread
            </span>
          </span>
        )}
        <span className="flex-1" />
        <StateLabel
          status={status.label}
          unread={unread}
          text={suggested ? 'Can settle' : undefined}
          icon={
            live ? (
              <WorkingMark className="text-activity" />
            ) : suggested && !unread ? (
              <CheckCheck aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
            ) : undefined
          }
          className={cn(
            'justify-end',
            live && 'text-activity',
            finishedRead && 'text-success',
            settleable && 'min-w-14 group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0',
          )}
        />
      </span>
      {/* Keep Project and state first in the accessible name while the title leads visually. */}
      <span className="order-first flex w-full min-w-0 items-baseline gap-1.5">
        {session.routine_id && (
          <>
            <Repeat aria-hidden="true" className="size-3 shrink-0 self-center text-badge-violet" />
            <span className="sr-only">Started by a routine: </span>
          </>
        )}
        <TaskTitle session={session} className={cn('min-w-0 flex-1 truncate text-ui', selected && 'font-semibold')} />
        <time dateTime={session.updated_at} className="shrink-0 text-meta font-normal text-muted tabular-nums">
          {relTime(session.updated_at)}
        </time>
      </span>
    </>
  );
}

/**
 * `compact`: a Settled shelf row, the Project badge and title on one line, faded until hovered, focused or selected; the tip holds the rest.
 * Otherwise a Task row, never more than two lines: Project badge/name, the branch where it is not the folder's, and state, then Task title and time;
 * its tip holds the full detail (what a waiting row waits on, a finished turn's outcome).
 * `tabStop`: the row holds the list's one tab stop.
 */
/** The name matches the search shows; the status line counts the rest. */
const SPOTLIGHT_CAP = 50;

/** Words shorter than this search names only: a prefix that short matches nearly every conversation. */
const CONVERSATION_QUERY = 3;

/**
 * The Threads whose conversation holds the search words, under the name matches: the Copilot CLI's own index, read
 * once typing pauses, and the previous read is cancelled.
 */
function ConversationHits({ query, sessions }: Readonly<{ query: string; sessions: SessionSummary[] }>) {
  const api = useApi();
  const a = useTaskActions();
  const q = query.trim();
  const [result, setResult] = useState<{ q: string; data?: SearchResults; error?: string } | null>(null);
  useEffect(() => {
    if (q.length < CONVERSATION_QUERY) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search(q, controller.signal).then(
        (data) => setResult({ q, data }),
        (err: unknown) => {
          if (!controller.signal.aborted) setResult({ q, error: describeError(err) });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, q]);
  if (q.length < CONVERSATION_QUERY) return null;
  const shown = result?.q === q ? result : null;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const hits = shown?.data?.hits.filter((h) => byId.has(h.thread_id)) ?? [];
  let note = '';
  if (!shown) note = 'Searching conversations…';
  else if (shown.error) note = shown.error;
  else if (shown.data && !shown.data.available) note = shown.data.reason ?? '';
  else if (hits.length === 0) note = 'No conversation mentions it.';
  return (
    <section aria-label="In conversations" className="mt-4 flex flex-col gap-1">
      <h2 className="px-2 py-1 text-caption text-muted">In conversations</h2>
      {note && (
        <p role="status" className={cn('px-2 text-caption', shown?.error ? 'text-error' : 'text-muted')}>
          {note}
        </p>
      )}
      {hits.length > 0 && (
        <ul className="flex flex-col gap-1 animate-fade-in">
          {hits.map((h) => {
            const s = byId.get(h.thread_id)!;
            return (
              <li key={h.thread_id}>
                <button
                  type="button"
                  data-hit=""
                  onClick={() => a.select(s.id)}
                  className={cn(
                    baseRowClass,
                    'flex-col items-stretch gap-0.5 px-2.5 py-2 text-caption focus-visible:-outline-offset-2',
                  )}
                >
                  <span className="truncate text-ui text-ink">{taskName(s)}</span>
                  <span className="line-clamp-2 text-muted">
                    {h.snippet.map((p, i) =>
                      p.match ? (
                        <mark key={i} className="bg-transparent font-medium text-ink">
                          {p.text}
                        </mark>
                      ) : (
                        <span key={i}>{p.text}</span>
                      ),
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const TaskRow = memo(function TaskRow({
  session: s,
  project,
  selected,
  unread,
  attention,
  compact = false,
  tabStop,
}: Readonly<{
  session: SessionSummary;
  project: Project;
  selected: boolean;
  unread: boolean;
  attention: boolean;
  /** The list's shared clock refreshes relative times even when the Task has not changed. */ minute: number;
  compact?: boolean;
  tabStop: boolean;
}>) {
  const a = useTaskActions();
  // A touch release after opening the context menu must not select the Task and close the drawer.
  const contextOpen = useRef(false);
  const context = useLazyContextMenu((open) => {
    contextOpen.current = open;
  });
  const rowRef = useRef<HTMLDivElement>(null);
  const strong = selected || attention || unread;
  const items = taskMenuItems(s, a, 'row');
  // The menu's own Settle item, shown on hover only while its rules allow it.
  const settle = compact ? undefined : items.find((item) => item.key === 'settle' && !item.disabled);
  const renaming = a.renaming?.id === s.id && a.renaming.place === 'row';
  // Enter or Esc ends a rename with its input focused: focus goes back to the row once the input is gone.
  const refocus = useRef(false);
  const endRename = () => {
    refocus.current = !!rowRef.current?.contains(document.activeElement);
  };
  useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    rowRef.current?.querySelector<HTMLElement>(NAV)?.focus();
  }, [renaming]);
  // A row leaving the list (settled, archived) with keyboard focus inside hands it to the row now in its place.
  useLayoutEffect(() => {
    const node = rowRef.current;
    return () => {
      const nav = node?.closest('nav');
      if (!nav || !node?.querySelector(':focus-visible')) return;
      const at = navRows(nav).indexOf(node.querySelector<HTMLElement>(NAV)!);
      queueMicrotask(() => {
        const rows = navRows(nav);
        (rows[at] ?? rows.at(-1))?.focus();
      });
    };
  }, []);
  // Settle leaving under keyboard focus (its row went busy settling) hands focus to the row first.
  const settleRef = useCallback(
    (el: HTMLButtonElement) => () => {
      if (el.matches(':focus-visible')) queueMicrotask(() => rowRef.current?.querySelector<HTMLElement>(NAV)?.focus());
    },
    [],
  );
  const status = taskStatus(s, unread);
  const suggested = status.label === 'Finished' && !!s.settle_suggestion;
  const diff = (s as SessionSummary & { diff?: DiffStat }).diff;
  // One class string for the button and for the plain container that replaces it while renaming, so the swap never shifts layout.
  // A Thread row is flat on the rail, a 46px tile on a 48px pitch: `fill-hover` under the pointer (anywhere on the row, its Settle included), the open one `bg-selection` with a subtle left mark.
  // Its title leads on line 1 in `ink`; the Project and semantic status sit underneath.
  const weight = strong ? 'font-medium text-ink' : 'text-body';
  const selectedRow =
    'bg-selection text-ink aria-[current=true]:bg-selection aria-[current=true]:shadow-none before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-ink';
  let rowClass: string;
  if (compact) {
    rowClass = cn(
      baseRowClass,
      'h-8 py-0 focus-visible:-outline-offset-2 pointer-coarse:h-11',
      weight,
      // Quiet at rest by colour, never by opacity (it would take the title under AA); the row's own ink on hover and focus.
      !selected &&
        cn('text-muted', strong ? 'hover:text-ink focus-visible:text-ink' : 'hover:text-body focus-visible:text-body'),
      selected && selectedRow,
    );
  } else {
    rowClass = cn(
      baseRowClass,
      'min-h-11.5 flex-col items-stretch justify-center gap-0.5 px-2.5 py-0 text-caption focus-visible:-outline-offset-2',
      selected ? selectedRow : 'group-hover/row:bg-fill-hover',
      readOnly(s) && !selected ? 'text-muted' : 'text-ink',
      strong && 'font-medium',
    );
  }

  const row = (
    <div ref={rowRef} data-task-row={s.id} className={compact ? undefined : 'group/row relative'}>
      {renaming ? (
        // Not a button while the input is inside: interactive content cannot nest in one.
        // gap-0: the 28px input and the project line beneath fit the row's 46px, so the rows below stay put.
        <div className={cn(rowClass, !compact && 'gap-0')}>
          <InlineName
            initial={s.name}
            onSave={(v) => {
              endRename();
              void a.rename(s.id, v);
            }}
            onCancel={() => {
              endRename();
              a.cancelRename();
            }}
            className="h-7 w-full"
            label="Thread name"
          />
          {!compact && (
            <span className="flex w-full min-w-0 items-center gap-1.5 text-meta text-muted">
              <ProjectBadge badge={project.badge} />
              <span className="truncate text-caption">{project.name}</span>
            </span>
          )}
        </div>
      ) : (
        <Tip label={compact ? shelfTip(s, project) : rowTip(s, project, status.text, diff)} side="right">
          <button
            type="button"
            data-nav={s.id}
            tabIndex={tabStop ? 0 : -1}
            aria-current={selected ? 'true' : undefined}
            className={rowClass}
            onClick={(event) => {
              if (contextOpen.current) {
                event.preventDefault();
                return;
              }
              a.select(s.id);
            }}
            onDoubleClick={() => canRename(s, a) && a.startRename(s.id, 'row')}
            onKeyDown={(e) => {
              if (e.key === 'F2' && canRename(s, a)) {
                e.preventDefault();
                a.startRename(s.id, 'row');
              }
            }}
          >
            {compact ? (
              <>
                <ProjectBadge badge={project.badge} />
                <span className="sr-only">{project.name}, </span>
                <TaskTitle session={s} className={cn('min-w-0 flex-1 truncate', selected && 'font-semibold')} />
              </>
            ) : (
              <TaskRowContent session={s} project={project} selected={selected} unread={unread} settleable={!!settle} />
            )}
          </button>
        </Tip>
      )}
      {settle && !renaming && (
        // A sibling of the row button, so Settle replaces the status without selecting the Task.
        // No touch target of its own: a tap on the status opens the Thread; touch Settle is in the long-press and header menus.
        // Not a tab stop of its own: Right from the row reaches it (onListKeyDown), and the row's menu has it too.
        <Tip label={settle.label}>
          <Button
            ref={settleRef}
            size="xs"
            tabIndex={-1}
            data-settle=""
            aria-label={`Settle ${taskName(s) || 'New thread'}`}
            className={cn(
              'pointer-events-none absolute right-1.5 bottom-px min-w-16 justify-end gap-1 opacity-0 after:inset-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 not-aria-disabled:hover:bg-fill-strong pointer-coarse:after:inset-0',
              // A suggested row keeps its "Can settle" look on hover, so the suggestion is still there under the pointer.
              suggested ? 'px-1.5 font-medium text-ink' : 'px-1 font-normal text-muted',
            )}
            onClick={() => settle.onSelect()}
          >
            {suggested ? <CheckCheck aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
            {settle.label}
          </Button>
        </Tip>
      )}
    </div>
  );

  return (
    <li>
      <div {...context.shell}>
        {row}
        {context.menu(<ContextMenu.Actions items={items} />)}
      </div>
    </li>
  );
});

/* ---------- The Settled shelf (archived Tasks are in Settings → Archived) ---------- */

/** Settled shows its latest this many rows until "Show all". */
const SHELF_CAP = 10;

/** A section's rows on screen: the first `SHELF_CAP` unless `all`, plus the selected one when it is older. */
function capRows(rows: ListRow[], all: boolean, selectedKey: string | null): ListRow[] {
  if (all || rows.length <= SHELF_CAP) return rows;
  const head = rows.slice(0, SHELF_CAP);
  const picked = rows.find((r) => r.key === selectedKey);
  return picked && !head.includes(picked) ? [...head, picked] : head;
}

/** The keys of a section's rows on screen, in order: its header (`shelf:<label>`), then its Tasks while open (and `more:<label>` past the cap), else the selected one pinned below it. */
function shelfKeys(label: string, rows: ListRow[], open: boolean, selectedKey: string | null, all: boolean): string[] {
  if (rows.length === 0) return [];
  return [
    `shelf:${label}`,
    ...capRows(rows, all, selectedKey)
      .filter((r) => open || r.key === selectedKey)
      .map((r) => r.key),
    ...(open && rows.length > SHELF_CAP ? [`more:${label}`] : []),
  ];
}

/** Settled, under the Task list's scroller: its open rows scroll on their own within 40% of the screen, so the Task list keeps the rest. */
function Shelf({
  label,
  rows,
  selectedKey,
  open,
  onToggle,
  tabStop,
  render,
  all,
  onAll,
}: Readonly<{
  label: string;
  rows: ListRow[];
  selectedKey: string | null;
  open: boolean;
  onToggle: () => void;
  /** The key of the row holding the list's tab stop. */ tabStop?: string;
  /** Every row, not only the latest SHELF_CAP. */ all: boolean;
  onAll: () => void;
  render: (row: ListRow, compact: boolean) => ReactNode;
}>) {
  // The selected row moves to its pinned copy once the closing list has stepped away, not while it fades.
  const list = usePresence(open);
  if (rows.length === 0) return null;
  const pinned = !list.mounted ? rows.find((r) => r.key === selectedKey) : undefined;
  const shown = capRows(rows, all, selectedKey);
  return (
    <>
      <button
        type="button"
        data-nav={`shelf:${label}`}
        tabIndex={tabStop === `shelf:${label}` ? 0 : -1}
        aria-expanded={open}
        className={cn(
          baseRowClass,
          'mt-1 h-7 shrink-0 py-0 text-caption text-muted hover:text-body focus-visible:-outline-offset-2 pointer-coarse:h-11',
        )}
        onClick={onToggle}
      >
        <span className="whitespace-nowrap">
          {label} <span className="tabular-nums text-muted">{rows.length}</span>
        </span>
        <span className="fade-rule flex-1" aria-hidden="true" />
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 text-faint transition-transform duration-120 ease-app', open && 'rotate-z-90')}
        />
      </button>
      <Collapse open={open} onClosed={list.onClosed}>
        <div className="max-h-[40dvh] overflow-y-auto overscroll-contain">
          <ul className="flex flex-col gap-px pt-px">
            {/* The pinned copy below owns the selected row while the shelf is closed. */}
            {shown.filter((r) => r !== pinned).map((r) => render(r, true))}
          </ul>
          {rows.length > SHELF_CAP && (
            <Button
              size="sm"
              variant="subtle"
              data-nav={`more:${label}`}
              tabIndex={tabStop === `more:${label}` ? 0 : -1}
              className="mt-px w-full justify-start text-caption font-normal text-muted focus-visible:-outline-offset-2 pointer-coarse:h-11"
              onClick={onAll}
            >
              {all ? 'Show fewer' : `Show all ${rows.length}`}
            </Button>
          )}
        </div>
      </Collapse>
      {pinned && <ul className="flex flex-col gap-px">{render(pinned, true)}</ul>}
    </>
  );
}

/** A Task in the list, keyed by its ID. */
interface ListRow {
  key: string;
  task: SessionSummary;
  project: Project;
}

type TaskGroup = keyof ReturnType<typeof groupTasks>;
type Placement = readonly [group: TaskGroup, order: string];
const samePlacement = (a: Placement | undefined, b: Placement) => a?.[0] === b[0] && a[1] === b[1];

/** Defer only automatic shelf placement. Rows always render the latest Task and action eligibility. */
function useSidebarGroups(rows: ListRow[], list: RefObject<HTMLDivElement | null>) {
  const rowOf = new Map(rows.map((row) => [row.task, row]));
  const desired = new Map<string, Placement>();
  for (const [group, tasks] of Object.entries(groupTasks(rows.map((row) => row.task)))) {
    for (const task of tasks) desired.set(rowOf.get(task)!.key, [group as TaskGroup, task.settled_at ?? '']);
  }
  const [placements, setPlacements] = useState(desired);
  const shown = new Map<string, Placement>();
  for (const row of rows) {
    const target = desired.get(row.key)!;
    const automatic = target[0] === 'settled' && !!row.task.settled_by;
    shown.set(row.key, automatic ? (placements.get(row.key) ?? target) : target);
  }
  // New Tasks, resumed work, explicit stage changes and removed sources take effect in this render.
  if (shown.size !== placements.size || [...shown].some(([key, value]) => !samePlacement(placements.get(key), value)))
    setPlacements(shown);
  // Task text/usage updates do not restart the quiet period; only a new placement target does.
  const pending = JSON.stringify([...desired].filter(([key, value]) => !samePlacement(shown.get(key), value)));
  useEffect(() => {
    const changes = JSON.parse(pending) as [string, Placement][];
    const node = list.current;
    if (!changes.length || !node) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // A stationary pointer or keyboard focus still owns this list. Leaving it starts a fresh quiet period.
        if (node.matches(':hover') || node.contains(node.ownerDocument.activeElement)) return;
        setPlacements((current) => {
          const next = new Map(current);
          for (const [key, value] of changes) if (next.has(key)) next.set(key, value);
          return next;
        });
      }, 5000);
    };
    const events = [
      'pointerenter',
      'pointerleave',
      'pointermove',
      'pointerdown',
      'pointerup',
      'focusin',
      'focusout',
      'keydown',
      'scroll',
    ] as const;
    for (const event of events) node.addEventListener(event, schedule, { passive: true, capture: true });
    schedule();
    return () => {
      clearTimeout(timer);
      for (const event of events) node.removeEventListener(event, schedule, true);
    };
  }, [pending, list, placements]);
  const grouped: Record<TaskGroup, ListRow[]> = { active: [], settled: [], archived: [] };
  for (const row of rows) grouped[shown.get(row.key)![0]].push(row);
  grouped.settled.sort((a, b) => shown.get(b.key)![1].localeCompare(shown.get(a.key)![1]));
  return grouped;
}

/** How many rows a progressive list mounts at first and then per frame: a little more than a phone's drawer shows. */
const ROW_BATCH = 16;

/* ---------- Sidebar ---------- */

export const Sidebar = memo(function Sidebar({
  loaded,
  projects,
  sessions,
  selectedId,
  hasNews,
  actions,
  connection,
  version,
  count = 0,
  progressive = false,
}: {
  /** False until the first snapshot: the list is a skeleton, never "No projects yet". */
  loaded: boolean;
  projects: Project[];
  sessions: SessionSummary[];
  selectedId: string | null;
  hasNews: Unread;
  actions: WorkspaceActions;
  connection: Connection;
  version?: string;
  /** Tasks that need you (the collapsed rail's count), shown beside the header's wordmark. */
  count?: number;
  /** Mount the list a batch of rows per frame (the phone's drawer), so no one commit sets up every row. */
  progressive?: boolean;
}) {
  const minute = useMinuteTick();
  // The search lives in its dialog: closed, it starts empty.
  const [query, setQuery] = useState('');
  const [shelves, setShelves] = useState<Record<string, boolean>>(readShelves);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const chosen = filteredProject(projects, actions.filter);
  // The Tasks matching q: the list's (no q) and the search's.
  const rowsFor = useCallback(
    (q: string): ListRow[] => {
      const projectMap = new Map(projects.map((project) => [project.id, project]));
      return sidebarTasks(projects, sessions, actions.filter, q).map((task) => ({
        key: task.id,
        task,
        project: projectMap.get(task.project_id)!,
      }));
    },
    [projects, sessions, actions.filter],
  );
  const rows = useMemo(() => rowsFor(''), [rowsFor]);
  const [spotlight, setSpotlight] = useState(false);
  // A pick moves focus to the Thread it opens, not back to the search button.
  const picked = useRef(false);
  const searching = !!query.trim();
  const matches = useMemo(() => (spotlight && searching ? rowsFor(query) : []), [spotlight, searching, rowsFor, query]);
  const { active, settled } = useSidebarGroups(rows, list);
  // Latest activity first, whatever their state, the pinned ones on top (a stable sort); only the shelf placement waits for a quiet list.
  const unsettled = [...active].sort((a, b) => Number(!!b.task.pinned) - Number(!!a.task.pinned));
  const pinnedCount = unsettled.filter((r) => r.task.pinned).length;
  // While Settings covers the pane, no Thread row is highlighted as the active view.
  const selectedKey = actions.settingsOpen ? null : selectedId;
  const shelfScope = chosen ? chosen.id : 'all';
  const settledOpen = !!shelves[`${shelfScope}:settled`];
  const [settledAll, setSettledAll] = useState(false);
  // A row settling out of the list flashes the closed shelf's header: where it went.
  const wasActive = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const moved = !settledOpen && settled.some((r) => wasActive.current.has(r.key));
    wasActive.current = new Set(active.map((r) => r.key));
    const header = moved && list.current?.querySelector<HTMLElement>('[data-nav="shelf:Settled"]');
    if (!header) return;
    header.classList.add('animate-flash');
    window.setTimeout(() => header.classList.remove('animate-flash'), FLASH_MS);
  });
  // A progressive list first mounts the rows that fill the drawer, then a batch per frame while it is on screen: each
  // row's menu and tip set themselves up as it mounts, and the whole list at once is a long task on a phone. Rows
  // mounted in the closed drawer would all be styled and laid out at once when it first opens. Mounted rows stay.
  const listed = unsettled;
  const listShown = actions.sidebarOpen;
  const [mountedRows, setMountedRows] = useState(progressive ? ROW_BATCH : Infinity);
  const moreRows = listed.length > mountedRows;
  useEffect(() => {
    if (!moreRows || !listShown) return;
    const frame = requestAnimationFrame(() => startTransition(() => setMountedRows((n) => n + ROW_BATCH)));
    return () => cancelAnimationFrame(frame);
  }, [moreRows, mountedRows, listShown]);
  // The row holding the list's one tab stop: the last focused while it is on screen, else the open Task's, else the first.
  const [focused, setFocused] = useState<string | null>(null);
  const keys = [...unsettled.map((r) => r.key), ...shelfKeys('Settled', settled, settledOpen, selectedKey, settledAll)];
  const tabStop = [focused, selectedKey].find((key) => key && keys.includes(key)) ?? keys[0];
  const anyProject = projects.length > 0;
  const renderRow = (r: ListRow, compact = false) => (
    <TaskRow
      project={r.project}
      key={r.key}
      session={r.task}
      selected={r.key === selectedKey}
      unread={hasNews(r.task)}
      attention={needsYouNow(r.task, hasNews)}
      minute={minute}
      compact={compact}
      tabStop={r.key === tabStop}
    />
  );
  const toggleSettled = () =>
    setShelves((s) => {
      const next = { ...s, [`${shelfScope}:settled`]: !settledOpen };
      try {
        localStorage.setItem(SHELVES_KEY, JSON.stringify(next));
      } catch {
        /* Kept for this page only. */
      }
      return next;
    });

  // Keep the selected row in view when the selection changes from outside the list, the list comes back on screen
  // (the phone's drawer stays mounted while closed, where measuring a row would lay out the whole skipped list), or
  // a progressive list mounts it.
  const selectedMounted = listed.findIndex((r) => r.key === selectedKey) < mountedRows;
  useEffect(() => {
    if (!selectedKey || !listShown || !selectedMounted) return;
    const frame = requestAnimationFrame(() => {
      list.current
        ?.querySelector<HTMLElement>(`[data-task-row="${CSS.escape(selectedKey)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedKey, listShown, selectedMounted]);

  const conn = CONNECTION_TONE[connection];

  // The list: a skeleton before the first snapshot, the invitation without a Project, the search's matches, or the Tasks with Settled under them.
  let body: ReactNode;
  let shelvesBody: ReactNode = null;
  if (!loaded) {
    body = <Skeleton label="Loading threads…" rows={5} className="gap-0.5" rowClassName="h-11.5 w-full rounded-md" />;
  } else if (!anyProject) {
    body = (
      <div className="flex flex-col items-start gap-3 px-2 pt-6">
        <p className="text-ui text-muted">No projects yet. A project is a directory on this host.</p>
        <Button variant="secondary" size="sm" onClick={actions.onAddProject}>
          <FolderPlus />
          Add project
        </Button>
      </div>
    );
  } else {
    body = (
      <>
        {pinnedCount > 0 && (
          <>
            {/* The Settled header's shape, not a control: the list's label says it to screen readers. */}
            <p aria-hidden="true" className="flex h-7 items-center gap-2 px-2 text-caption text-muted">
              <span className="whitespace-nowrap">
                Pinned <span className="tabular-nums">{pinnedCount}</span>
              </span>
              <span className="fade-rule flex-1" />
            </p>
            <ul aria-label="Pinned threads" className="flex flex-col gap-0.5 animate-fade-in">
              {unsettled.slice(0, Math.min(pinnedCount, mountedRows)).map((r) => renderRow(r))}
            </ul>
            {pinnedCount < unsettled.length && <div className="fade-rule mx-1 my-1.5" aria-hidden="true" />}
          </>
        )}
        <ul aria-label="Unsettled threads" className="flex flex-col gap-0.5 animate-fade-in">
          {unsettled.slice(pinnedCount, mountedRows).map((r) => renderRow(r))}
        </ul>
        {active.length === 0 && <p className="px-2 py-3 text-caption text-muted">No active threads.</p>}
      </>
    );
    // Settled sits at the foot, outside the Task list's scroller, so opening it never pushes the Tasks off screen.
    shelvesBody = (
      <div className="flex shrink-0 flex-col px-2">
        <Shelf
          label="Settled"
          rows={settled}
          selectedKey={selectedKey}
          open={settledOpen}
          onToggle={toggleSettled}
          tabStop={tabStop}
          render={renderRow}
          all={settledAll}
          onAll={() => setSettledAll((v) => !v)}
        />
      </div>
    );
  }

  // The search, spotlight-style: the names that match (cut at SPOTLIGHT_CAP), then the conversations that hold the words.
  const spotlightBody = searching && (
    <>
      <p className="px-2 py-2 text-caption text-muted" role="status">
        {matches.length === 0
          ? 'No thread names match'
          : `${matches.length} matching ${matches.length === 1 ? 'thread' : 'threads'}${matches.length > SPOTLIGHT_CAP ? `, the latest ${SPOTLIGHT_CAP} shown` : ''}`}
      </p>
      {matches.length === 0 && (
        <p className="px-2 text-caption text-muted">{`Searches names, projects, folders, branches${chosen ? ` in ${chosen.name}` : ''}.`}</p>
      )}
      <ul aria-label="Matching threads" className="flex flex-col gap-0.5">
        {matches.slice(0, SPOTLIGHT_CAP).map((r) => renderRow(r))}
      </ul>
      <ConversationHits query={query} sessions={sessions} />
    </>
  );
  const firstResult = (from: HTMLElement) =>
    from.closest('[data-popup]')?.querySelector<HTMLElement>(`${NAV}, [data-hit]`);

  return (
    <nav aria-label="Threads" className="flex h-full min-h-0 flex-col bg-rail text-body">
      {/* Flat on the rail, in the same 44px row and 36px box as the Thread header's bar (common BAR_ROW), so the two top rows line up. */}
      <header className={cn(BAR_ROW, 'max-sm:h-auto max-sm:py-1')}>
        <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 pr-1 pl-1.5 max-sm:h-auto max-sm:flex-wrap max-sm:py-1">
          <SidebarToggle
            id="sidebar-hide"
            wordmark
            open={actions.sidebarOpen}
            onToggle={actions.onToggleSidebar}
            onSuggestSettle={actions.onSuggestSettle}
          />
          <CanSettleButton sessions={sessions} />
          <span className="flex-1" />
          <Tip label="Search">
            <Button
              size="icon"
              aria-label="Search threads"
              aria-haspopup="dialog"
              className="text-muted"
              onClick={() => setSpotlight(true)}
            >
              <Search />
            </Button>
          </Tip>
          {anyProject && <FilterButton projects={projects} actions={actions} />}
          {projects.length > 0 && <RoutinesButton actions={actions} />}
          <AddProjectButton actions={actions} />
          {anyProject && <NewTaskButton actions={actions} id="new-task" tonal />}
        </div>
      </header>
      {loaded && (sessions.length > 0 || projects.some((p) => !p.scratch)) && (
        <NeedsYouNavButton count={count} actions={actions} />
      )}
      <CommandDialog
        open={spotlight}
        onOpenChange={(o) => {
          if (o) picked.current = false;
          setSpotlight(o);
        }}
        onClosed={() => setQuery('')}
        initialFocus={search}
        finalFocus={() => !picked.current}
        label="Search threads"
      >
        <label className="flex items-center gap-2 border-b border-hairline px-3 text-muted">
          <Search aria-hidden="true" className="size-4 shrink-0" />
          <input
            ref={search}
            type="search"
            aria-label="Search threads"
            placeholder="Search threads and conversations"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Down enters the results; Enter opens the first.
              const first = (e.key === 'ArrowDown' || e.key === 'Enter') && firstResult(e.currentTarget);
              if (!first) return;
              e.preventDefault();
              if (e.key === 'ArrowDown') first.focus();
              else first.click();
            }}
            className="h-11 min-w-0 w-full bg-transparent text-ui text-ink outline-none placeholder:text-muted"
          />
        </label>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the rows are buttons; this relays arrow keys and closes the search once one opens its Thread. */}
        <div
          className="max-h-[min(60dvh,32rem)] overflow-y-auto overscroll-contain p-2 empty:hidden"
          onKeyDown={(e) => onListKeyDown(e)}
          // On bubble, after the row's own click: closed in capture, the dialog can unmount before the row hears it.
          onClick={(e) => {
            if (!(e.target as Element).closest('[data-nav], [data-hit]')) return;
            picked.current = true;
            setSpotlight(false);
          }}
        >
          {spotlightBody}
        </div>
      </CommandDialog>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the rows are buttons; this only relays arrow keys between them. */}
      <div
        ref={list}
        className="flex min-h-0 flex-1 flex-col"
        aria-busy={!loaded || undefined}
        onKeyDown={(e) => onListKeyDown(e)}
        onFocus={(e) => {
          const key = (e.target as HTMLElement).dataset.nav;
          if (key) setFocused(key);
        }}
      >
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2 pt-1 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {body}
        </div>
        {shelvesBody}
      </div>

      {/* Only in the narrow layout's drawer, which covers the main pane's banner; side by side, that banner says it once. */}
      {connection !== 'connected' && (
        <output
          className={cn(
            'mx-2 mb-2 flex items-start gap-2 rounded-sm px-2 py-1.5 text-caption min-[960px]:hidden',
            connection === 'offline' ? 'bg-error-wash text-error' : 'bg-warning-wash text-warning',
          )}
        >
          <Dot tone={conn} className="mt-1.5" />
          {CONNECTION_TEXT[connection]}
        </output>
      )}
      {/* The foot, one row: Settings as an icon with a tip, then one flat button for the account allowance and the AI work in flight, then the version. A lost connection is the banner above; while connected the status is for screen readers only. */}
      <footer className="flex shrink-0 flex-col gap-1 px-2 pb-2">
        <div className="fade-rule mx-1 mb-1" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1">
          <SettingsButton actions={actions} />
          <UsageButton
            variant="chip"
            side="top"
            className="ml-1"
            onAddPrices={() => actions.onSettings('token-prices')}
          />
          <span className="flex-1" />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </nav>
  );
});
