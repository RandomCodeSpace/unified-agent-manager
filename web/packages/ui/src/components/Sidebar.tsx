import {
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  FilePen,
  CloudOff,
  FolderPlus,
  GitBranch,
  Inbox,
  MessagesSquare,
  Pin,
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
  useContext,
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
import { createPortal } from 'react-dom';
import { describeError, readOnly, taskName, type Project, type SearchResults, type SessionSummary } from '../api';
import { useApi } from '../ApiContext';
import { cn } from '../lib/cn';
import { diskLowText } from '../lib/worktrees';
import { MOTION_NOTICE, motionNoticeDue } from '../lib/motion';
import {
  filteredProject,
  groupTasks,
  needsYouNow,
  projectThreadGroups,
  putAwayWork,
  sidebarTasks,
  taskStatus,
  type ThreadActivity,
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
import { canRename, TaskList, taskMenuItems, useTaskActions } from './taskActions';
import { Button, iconBadgeClass, rowClass as baseRowClass } from './ui/button';
import { Collapse, FLASH_MS, usePresence } from './ui/collapse';
import { CommandDialog } from './ui/dialog';
import { Input } from './ui/input';
import { ContextMenu, useLazyContextMenu, type ActionItem } from './ui/menu';
import { Popover } from './ui/popover';
import { Tip } from './ui/tooltip';
import { Uam } from './ui/uam';
import { CallsStatus, UsageButton } from './UsageButton';
import { restartNotice } from './UamService';
import { BUILD_VERSION, shortVersion } from '../lib/update';

/** Project-level navigation and actions. */
export interface WorkspaceActions {
  searchOpen: boolean;
  onSearchChange: (open: boolean) => void;
  /** Opens the New task palette (or the draft at once when there is one Project). */
  onNewTask: () => void;
  onAddProject: () => void;
  /** Edit project: the one place for a Project's name, defaults, previous sessions and removal. */
  onEditProject: (p: Project) => void;
  /** A Project's routines, in the main pane. */
  onRoutines: (p: Project) => void;
  /** Whether Routines is showing; the sidebar's Routines button opens every Project's, or closes the view. */
  routinesOpen: boolean;
  routineCount: number | null;
  onAllRoutines: () => void;
  /** The Project the sidebar is filtered to; null shows every Project. Remembered per browser. */
  filter: string | null;
  onFilter: (id: string | null) => void;
  collapsedProjects: Record<string, boolean>;
  onToggleProject: (id: string) => void;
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
  activity,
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
  activity?: ThreadActivity;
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
  const working = activity?.working.length ?? 0;
  const canPreview = working > 0 && (wordmark ? open : !open);
  const [preview, setPreview] = useState<'hover' | 'keyboard' | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const context = useLazyContextMenu((show) => {
    if (show) setPreview(null);
  });
  if (!canPreview && preview !== null) setPreview(null);
  const [started, setStarted] = useState('');
  useEffect(() => {
    if (!started) return;
    const done = setTimeout(() => setStarted(''), 3000);
    return () => clearTimeout(done);
  }, [started]);
  const toggle = (
    <Popover.Root
      open={canPreview && !!preview}
      onOpenChange={(next, details) => {
        // A click always toggles the sidebar. Hover and ArrowDown open the working list.
        if (next && (!canPreview || details.reason === 'trigger-press')) return details.cancel();
        setPreview(next ? 'hover' : null);
      }}
    >
      <Tip
        side={side}
        disabled={canPreview}
        label={
          <>
            {label}
            <span className="block text-on-primary/70">Ctrl+B</span>
          </>
        }
      >
        <Popover.Trigger
          id={id}
          openOnHover={canPreview}
          delay={180}
          closeDelay={220}
          aria-label={label}
          aria-description={canPreview ? `${working} working. Down arrow to view working threads.` : undefined}
          aria-expanded={open}
          aria-haspopup={canPreview ? 'dialog' : undefined}
          aria-keyshortcuts="Control+B Meta+B"
          onClick={onToggle}
          onKeyDown={(event) => {
            if (canPreview && event.key === 'ArrowDown') {
              event.preventDefault();
              if (preview) popup.current?.querySelector('button')?.focus();
              else setPreview('keyboard');
            }
          }}
          render={
            <Button
              size={wordmark ? 'md' : size}
              className={cn('[&_svg]:size-4', wordmark && 'px-2 @max-[19rem]:w-7 @max-[19rem]:px-0', className)}
            />
          }
        >
          {wordmark ? (
            <>
              <span className="text-title font-semibold text-ink @max-[19rem]:hidden [&_svg]:size-[1em]!">
                <Uam />
              </span>
              <Brand markOnly className={cn('@min-[19rem]:hidden', working > 0 && 'translate-y-1')} />
            </>
          ) : (
            <Brand markOnly className={working && side !== 'right' ? 'translate-y-1' : undefined} />
          )}
          {working > 0 && (
            <span
              aria-hidden="true"
              className={cn(
                iconBadgeClass,
                'bg-activity',
                side === 'right' && '-top-2.5',
                wordmark && '-top-1 right-auto left-full -ml-2',
              )}
            >
              {working}
            </span>
          )}
          {count > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 text-meta font-semibold text-on-primary tabular-nums pointer-coarse:top-0.5 pointer-coarse:right-0.5"
            >
              {count}
            </span>
          )}
        </Popover.Trigger>
      </Tip>
      {activity && canPreview && (
        <Popover.Content
          ref={popup}
          side={side ?? 'bottom'}
          sideOffset={side === 'right' ? 14 : 6}
          initialFocus={preview === 'keyboard'}
          className="w-80 max-h-[min(70dvh,var(--available-height))] p-2"
        >
          <div className="flex items-center justify-between px-2 py-1">
            <Popover.Title>{working} working</Popover.Title>
            <span className="text-caption text-badge-blue">{activity.activeCount} open</span>
          </div>
          <WorkingThreads activity={activity} onClose={() => setPreview(null)} />
        </Popover.Content>
      )}
    </Popover.Root>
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
  const status = started && (
    <span
      role="status"
      className={cn(
        'pointer-events-none z-40 rounded-md bg-float px-2.5 py-1.5 text-caption whitespace-nowrap text-body shadow-float transition-opacity duration-150 starting:opacity-0',
        side === 'right' ? 'fixed top-2 left-rail-collapsed ml-1.5' : 'absolute top-full left-0 mt-1',
      )}
    >
      {started}
    </span>
  );
  return (
    <span {...context.shell} className="relative inline-flex">
      {toggle}
      {context.menu(<ContextMenu.Actions items={items} />)}
      {/* The collapsed rail clips its contents, including fixed descendants. */}
      {status && side === 'right' ? createPortal(status, document.body) : status}
    </span>
  );
}

type TipSide = 'top' | 'right';

function WorkingThreads({ activity, onClose }: Readonly<{ activity: ThreadActivity; onClose: () => void }>) {
  const { openTask } = useContext(TaskList);
  return (
    <div className="min-h-0 overflow-y-auto overscroll-contain">
      {activity.working.map((thread) => {
        const project = activity.projectOf.get(thread.project_id)!;
        return (
          <button
            key={thread.id}
            type="button"
            className={cn(
              baseRowClass,
              'h-11.5 flex-col items-stretch justify-center gap-0.5 text-ink focus-visible:-outline-offset-2',
            )}
            onClick={() => {
              onClose();
              openTask(thread.id);
            }}
          >
            <span className="truncate">{taskName(thread) || 'New thread'}</span>
            <span className="flex items-center gap-1.5 text-caption text-muted">
              <ProjectBadge badge={project.badge} />
              <span className="truncate">{project.name}</span>
              <span className="ml-auto shrink-0">{relTime(thread.updated_at)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The count sits on the corner of New thread and opens its own list without filtering the sidebar. */
function CanSettleButton({ sessions, rail }: Readonly<{ sessions: SessionSummary[]; rail?: boolean }>) {
  const a = useTaskActions();
  const ready = sessions.filter((s) => (s.stage ?? 'active') === 'active' && !!s.settle_suggestion && !readOnly(s));
  if (ready.length === 0) return null;
  const label = `${ready.length} can settle`;
  return (
    <Popover.Root>
      <Tip label={label} side={rail ? 'right' : undefined}>
        <Popover.Trigger
          aria-label={label}
          className={cn(
            'flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-positive px-1 text-meta font-semibold text-on-positive tabular-nums ring-2 ring-rail hover:underline after:absolute after:inset-x-0 after:-inset-y-1',
            rail ? 'absolute -top-2.5 right-1 h-4 min-w-4' : 'relative -mt-1 -ml-1 self-start',
          )}
        >
          {ready.length}
        </Popover.Trigger>
      </Tip>
      <Popover.Content
        side={rail ? 'right' : 'bottom'}
        align={rail ? 'start' : 'end'}
        sideOffset={rail ? 8 : 18}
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
                  variant="link"
                  className="px-1.5 font-medium text-muted"
                  aria-label={`Settle ${name}`}
                  loading={!!a.busy[s.id]}
                  onClick={() => a.settle(s.id)}
                >
                  <CheckCheck aria-hidden="true" />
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

function NewTaskButton({ actions, id, side }: Readonly<{ actions: WorkspaceActions; id?: string; side?: TipSide }>) {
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
        variant="ghost"
        size="icon"
        aria-label="New thread"
        aria-keyshortcuts="Alt+N"
        className="text-muted"
        onClick={actions.onNewTask}
      >
        <SquarePen />
      </Button>
    </Tip>
  );
}

function SearchButton({ actions, side }: Readonly<{ actions: WorkspaceActions; side?: TipSide }>) {
  return (
    <Tip label="Search" side={side}>
      <Button
        size="icon"
        aria-label="Search threads"
        aria-haspopup="dialog"
        className="text-muted"
        onClick={() => actions.onSearchChange(true)}
      >
        <Search />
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
  const count = actions.routineCount;
  const description = count === null ? undefined : `${count} ${count === 1 ? 'routine' : 'routines'}`;
  return (
    <Tip label={description ?? 'Routines'} side={side}>
      <Button
        size="icon"
        aria-label="Routines"
        aria-description={description}
        aria-pressed={actions.routinesOpen}
        className="text-muted"
        onClick={actions.onAllRoutines}
      >
        <Clock />
        {count !== null && (
          <span aria-hidden="true" className={cn(iconBadgeClass, 'bg-muted', side === 'right' && '-top-2.5')}>
            {count}
          </span>
        )}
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

/** The header and collapsed rail open Home without changing the sidebar width. */
function NeedsYouButton({
  count,
  actions,
  rail = false,
}: Readonly<{ count: number; actions: WorkspaceActions; rail?: boolean }>) {
  const label = count > 0 ? `Needs you, ${count}` : 'Needs you';
  return (
    <Tip label={count > 0 ? `Needs you (${count})` : 'Needs you'} side="right">
      <Button
        size="icon"
        aria-label={label}
        aria-current={actions.homeOpen ? 'page' : undefined}
        className={count > 0 ? 'text-attention not-aria-disabled:hover:text-attention' : 'text-muted'}
        onClick={actions.onHome}
      >
        <Inbox />
        {count > 0 && (
          <span aria-hidden="true" className={cn(iconBadgeClass, 'bg-attention', rail && '-top-2.5')}>
            {count}
          </span>
        )}
      </Button>
    </Tip>
  );
}

type RailSelection = Readonly<{ selectedId: string | null; hasNews: Unread; activity: ThreadActivity }>;

/** The Pinned shelf stays above the Project disclosures and outside their filters. */
function ProjectThreads({
  sections: { pinned, groups },
  actions,
  selectedId,
  limit = Infinity,
  tabStop,
  searching = false,
  rail = false,
  render,
}: Readonly<{
  sections: ReturnType<typeof projectThreadGroups>;
  actions: WorkspaceActions;
  selectedId: string | null;
  limit?: number;
  tabStop?: string;
  searching?: boolean;
  rail?: boolean;
  render: (thread: SessionSummary, grouped: boolean) => ReactNode;
}>) {
  // The drawer's progressive mount budget spans all visible rows, including the disclosure buttons.
  let remaining = limit - pinned.length;
  const lists: ReactNode[] = [];
  for (const { project, threads } of groups) {
    if (remaining <= 0) break;
    const key = `project:${project.id}`;
    const expanded = searching || !actions.collapsedProjects[project.id];
    const current = !expanded && threads.some((thread) => thread.id === selectedId);
    remaining--;
    const heading = (
      <>
        <ProjectBadge badge={project.badge} />
        <span className="min-w-0 truncate">{project.name}</span>
        <span className="shrink-0 font-normal text-muted tabular-nums">{threads.length}</span>
      </>
    );
    lists.push(
      <li key={project.id}>
        <h2 className={cn('sticky top-0 z-10 text-caption font-semibold text-body', rail ? 'bg-float' : 'bg-rail')}>
          {searching ? (
            <span className="flex h-8 items-center gap-2 px-2.5">{heading}</span>
          ) : (
            <button
              type="button"
              data-nav={rail ? undefined : key}
              tabIndex={rail || tabStop === key ? 0 : -1}
              aria-label={`Project ${project.name}, ${threads.length} ${threads.length === 1 ? 'thread' : 'threads'}`}
              aria-expanded={expanded}
              aria-current={current || undefined}
              className="flex h-8 w-full items-center gap-2 rounded-xs px-2.5 hover:bg-fill-hover focus-visible:-outline-offset-2 aria-[current=true]:bg-selection pointer-coarse:h-11"
              onClick={() => actions.onToggleProject(project.id)}
            >
              {heading}
              <ChevronRight
                aria-hidden="true"
                className={cn('ml-auto size-3.5 shrink-0 text-muted', expanded && 'rotate-90')}
              />
            </button>
          )}
        </h2>
        {expanded && (
          <ul aria-label={project.name} className="flex flex-col gap-0.5">
            {(remaining < threads.length ? threads.slice(0, remaining) : threads).map((thread) => render(thread, true))}
          </ul>
        )}
      </li>,
    );
    if (expanded) remaining -= threads.length;
  }
  return (
    <>
      {pinned.length > 0 && (
        <>
          <p aria-hidden="true" className="flex h-8 items-center gap-2 px-2.5 text-caption font-semibold text-body">
            <Pin className="size-3.5 text-muted" />
            <span>
              Pinned <span className="font-normal text-muted tabular-nums">{pinned.length}</span>
            </span>
          </p>
          <ul aria-label="Pinned threads" className="mb-2 flex flex-col gap-0.5">
            {pinned.slice(0, limit).map((thread) => render(thread, false))}
          </ul>
        </>
      )}
      <ul aria-label={rail ? 'Threads by project' : 'Unsettled threads'} className="flex flex-col gap-2">
        {lists}
      </ul>
    </>
  );
}

/** Use the same rows as the sidebar. Only build the list while the popover is open. */
function RailThreads({
  selectedId,
  hasNews,
  activity,
  actions,
}: RailSelection & Readonly<{ actions: WorkspaceActions }>) {
  const { projects, sessions, openTask } = useContext(TaskList);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { activeCount, working } = activity;
  const sections = useMemo(() => {
    if (!open) return { pinned: [], groups: [] };
    const { active, settled, archived } = groupTasks(sidebarTasks(projects, sessions, null, query));
    const running = new Set(working);
    active.sort((a, b) => Number(running.has(b)) - Number(running.has(a)));
    return projectThreadGroups(projects, [...active, ...settled, ...archived]);
  }, [open, projects, sessions, query, working]);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <Popover.Trigger
        openOnHover
        delay={180}
        closeDelay={220}
        render={
          <Button
            size="icon"
            aria-label={`Threads, ${activeCount} active`}
            className={activeCount ? 'text-badge-blue' : 'text-muted'}
          />
        }
      >
        <MessagesSquare />
        {activeCount > 0 && (
          <span aria-hidden="true" className={cn(iconBadgeClass, '-top-2.5 bg-badge-blue')}>
            {activeCount}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Content
        side="right"
        sideOffset={14}
        initialFocus={(type) => type === 'keyboard'}
        className="max-h-[min(70dvh,var(--available-height))] w-88 gap-2 p-2"
      >
        <div className="flex items-center justify-between px-1 pt-1">
          <Popover.Title>All threads</Popover.Title>
          {activeCount > 0 && <span className="text-caption text-badge-blue">{activeCount} active</span>}
        </div>
        <Input
          type="search"
          size="md"
          aria-label="Filter threads"
          placeholder="Filter by thread or project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="shrink-0"
        />
        <div className="min-h-0 scroll-pt-8 overflow-y-auto overscroll-contain">
          <ProjectThreads
            sections={sections}
            actions={actions}
            selectedId={selectedId}
            searching={!!query.trim()}
            rail
            render={(s, grouped) => (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={s.id === selectedId || undefined}
                  className={cn(
                    baseRowClass,
                    'h-11.5 flex-col items-stretch justify-center gap-0.5 text-ink aria-[current=true]:bg-selection aria-[current=true]:shadow-none focus-visible:-outline-offset-2',
                  )}
                  onClick={() => {
                    setOpen(false);
                    setQuery('');
                    openTask(s.id);
                  }}
                >
                  <TaskRowContent
                    session={s}
                    project={activity.projectOf.get(s.project_id)}
                    selected={s.id === selectedId}
                    unread={hasNews(s)}
                    grouped={grouped}
                  />
                </button>
              </li>
            )}
          />
          {!sections.groups.length && !sections.pinned.length && (
            <p className="p-2 text-caption text-muted">{query ? 'No matching threads.' : 'No threads yet.'}</p>
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

/** Desktop navigation when the sidebar is collapsed. */
export function SidebarRail({
  activity,
  selectedId,
  hasNews,
  actions,
  connection,
  count,
}: RailSelection & Readonly<{ actions: WorkspaceActions; connection: Connection; count: number }>) {
  const { projects, sessions } = useContext(TaskList);
  const anyProject = projects.length > 0;
  return (
    <nav
      aria-label="Sidebar"
      className="flex h-full w-rail-collapsed flex-col items-center gap-3 overflow-y-auto bg-rail py-3 text-body pointer-coarse:gap-4"
    >
      <div className="flex shrink-0 flex-col items-center gap-[inherit]">
        <SidebarToggle
          id="sidebar-show"
          activity={activity}
          open={false}
          onToggle={actions.onToggleSidebar}
          side="right"
          onSuggestSettle={actions.onSuggestSettle}
        />
        {anyProject && <NeedsYouButton count={count} actions={actions} rail />}
        {anyProject && <RailThreads selectedId={selectedId} hasNews={hasNews} activity={activity} actions={actions} />}
        <UsageButton variant="rail" onAddPrices={() => actions.onSettings('token-prices')} />
        {anyProject && <FilterButton projects={projects} actions={actions} side="right" />}
        {projects.length > 0 && <RoutinesButton actions={actions} side="right" />}
        {anyProject && (
          <div className="relative flex w-rail-collapsed justify-center">
            <NewTaskButton actions={actions} side="right" />
            <CanSettleButton sessions={sessions} rail />
          </div>
        )}
        <SearchButton actions={actions} side="right" />
        <AddProjectButton actions={actions} side="right" />
      </div>
      <div className="mt-auto flex shrink-0 flex-col items-center gap-[inherit]">
        <ConnectionMark connection={connection} side="right" />
        <CallsStatus rail />
        <SettingsButton actions={actions} side="right" />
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
  grouped = false,
}: Readonly<{
  session: SessionSummary;
  project?: Project;
  selected: boolean;
  unread: boolean;
  settleable?: boolean;
  grouped?: boolean;
}>) {
  const status = taskStatus(session, unread);
  const changed = session.diff?.files ?? 0;
  // On the row only off the Project folder's current branch (the tip always names it); a folder on no named branch (a detached head) compares the Project's default.
  const own = taskBranch(session, project);
  const branch = own === (project?.branch ?? project?.default_branch) ? undefined : own;
  // Active threads take the semantic activity token; only a waiting state keeps a filled tag.
  const live = status.label === 'Working' || status.label === 'Starting';
  // The settle suggestion replaces Finished. The row's separate Settle action appears on hover.
  const suggested = status.label === 'Finished' && !!session.settle_suggestion;
  const finishedRead = status.label === 'Finished' && !unread && !suggested;
  return (
    <>
      <span
        className={cn(
          'flex w-full min-w-0 items-center gap-1.5',
          grouped && settleable && 'group-hover/row:pr-16 group-has-focus-visible/row:pr-16',
        )}
      >
        {!grouped && project && <ProjectBadge badge={project.badge} />}
        {/* Grouped rows keep the Project in their accessible name and reuse the space for the branch. */}
        <span
          className={cn('flex min-w-0 items-center gap-1.5 font-normal text-muted', grouped && !branch && 'sr-only')}
        >
          <span
            className={cn(
              'truncate',
              grouped ? 'sr-only' : branch && 'max-w-[60%] shrink-0 @max-[21rem]/threads:max-w-full',
            )}
          >
            {project?.name ?? 'Project'}
          </span>
          {branch && (
            <span className={cn('min-w-0 truncate text-meta', !grouped && '@max-[21rem]/threads:sr-only')}>
              {!grouped && (
                <span aria-hidden="true" className="mr-1.5 text-faint">
                  ·
                </span>
              )}
              <GitBranch aria-hidden="true" className="mr-1 inline-block size-3 align-text-bottom" />
              <span>{branch}</span>
            </span>
          )}
        </span>
        {/* The files this Thread changed, after its name: its own, never its folder's. Glyph and count, the words for screen readers. */}
        {changed > 0 && (
          <span
            className={cn(
              'flex shrink-0 items-center gap-0.5 text-meta font-normal text-warning tabular-nums',
              !grouped && '@max-[21rem]/threads:sr-only',
            )}
          >
            <FilePen aria-hidden="true" className="size-3" />
            {changed}
            <span className="sr-only">
              {changed} {changed === 1 ? 'file' : 'files'} changed by this thread
            </span>
          </span>
        )}
        {!grouped && <span className="flex-1" />}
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
            grouped ? 'order-first' : 'justify-end',
            live && 'text-activity',
            finishedRead && 'text-success',
            !grouped && settleable && 'min-w-14 group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0',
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
        <TaskTitle
          session={session}
          className={cn(
            'min-w-0 flex-1 truncate text-ui @max-[21rem]/threads:line-clamp-2 @max-[21rem]/threads:whitespace-normal @max-[21rem]/threads:[overflow-wrap:anywhere]',
            selected && 'font-semibold',
          )}
        />
        <time dateTime={session.updated_at} className="shrink-0 text-meta font-normal text-muted tabular-nums">
          {relTime(session.updated_at)}
        </time>
      </span>
    </>
  );
}

/**
 * `compact`: a Settled shelf row, the Project badge and title on one line, faded until hovered, focused or selected; the tip holds the rest.
 * The title and time sit above the project and state. Below 336px the title can wrap to a second line
 * and the tip keeps the branch and changed files available.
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
  grouped = false,
  tabStop,
}: Readonly<{
  session: SessionSummary;
  project: Project;
  selected: boolean;
  unread: boolean;
  attention: boolean;
  /** The list's shared clock refreshes relative times even when the Task has not changed. */ minute: number;
  compact?: boolean;
  grouped?: boolean;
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
  const SettleIcon = status.label === 'Finished' && s.settle_suggestion ? CheckCheck : Check;
  const diff = (s as SessionSummary & { diff?: DiffStat }).diff;
  // One class string for the button and for the plain container that replaces it while renaming, so the swap never shifts layout.
  // The whole row, including Settle, uses `fill-hover` under the pointer. The open Thread keeps `bg-selection`.
  // Its title leads on line 1 in `ink`; the Project and semantic status sit underneath.
  const weight = strong ? 'font-medium text-ink' : 'text-body';
  const selectedRow = 'bg-selection text-ink aria-[current=true]:bg-selection aria-[current=true]:shadow-none';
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
      'min-h-11.5 flex-col items-stretch justify-center gap-0.5 rounded-xs px-2.5 py-0 text-caption focus-visible:-outline-offset-2 @max-[21rem]/threads:py-1',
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
              <TaskRowContent
                session={s}
                project={project}
                selected={selected}
                unread={unread}
                settleable={!!settle}
                grouped={grouped}
              />
            )}
          </button>
        </Tip>
      )}
      {settle && !renaming && (
        // A sibling of the row button, so Settle works without selecting the Task.
        // No touch target of its own: a tap on the status opens the Thread; touch Settle is in the long-press and header menus.
        // Not a tab stop of its own: Right from the row reaches it (onListKeyDown), and the row's menu has it too.
        <Tip label={settle.label}>
          <Button
            ref={settleRef}
            size="xs"
            tabIndex={-1}
            data-settle=""
            aria-label={`Settle ${taskName(s) || 'New thread'}`}
            variant="link"
            className="pointer-events-none absolute right-1.5 bottom-px min-w-16 justify-end px-1 font-medium text-muted opacity-0 after:inset-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 pointer-coarse:after:inset-0"
            onClick={() => settle.onSelect()}
          >
            <SettleIcon aria-hidden="true" />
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
  activity,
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
  activity: ThreadActivity;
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
      return sidebarTasks(projects, sessions, actions.filter, q).map((task) => ({
        key: task.id,
        task,
        project: activity.projectOf.get(task.project_id)!,
      }));
    },
    [projects, sessions, actions.filter, activity.projectOf],
  );
  const rows = useMemo(() => rowsFor(''), [rowsFor]);
  const { searchOpen: spotlight, onSearchChange: setSpotlight } = actions;
  // A pick moves focus to the Thread it opens, not back to the search button.
  const picked = useRef(false);
  const searching = !!query.trim();
  const matches = useMemo(() => (spotlight && searching ? rowsFor(query) : []), [spotlight, searching, rowsFor, query]);
  const { active, settled } = useSidebarGroups(rows, list);
  const sections = projectThreadGroups(
    projects,
    active.map((row) => row.task),
  );
  const listed = sections.pinned.map((s) => s.id);
  for (const { project, threads } of sections.groups) {
    listed.push(`project:${project.id}`);
    if (!actions.collapsedProjects[project.id]) {
      for (const thread of threads) listed.push(thread.id);
    }
  }
  // The selected Thread stays in place behind the Settings dialog.
  const selectedKey = selectedId;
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
  const keys = [...listed, ...shelfKeys('Settled', settled, settledOpen, selectedKey, settledAll)];
  const tabStop =
    [focused, selectedKey].find((key) => key && keys.includes(key)) ??
    listed.find((key) => !key.startsWith('project:')) ??
    keys[0];
  const anyProject = projects.length > 0;
  const renderRow = (r: ListRow, compact = false, grouped = false) => (
    <TaskRow
      project={r.project}
      key={r.key}
      session={r.task}
      selected={r.key === selectedKey}
      unread={hasNews(r.task)}
      attention={needsYouNow(r.task, hasNews)}
      minute={minute}
      compact={compact}
      grouped={grouped}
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
  const selectedMounted = !selectedKey || listed.indexOf(selectedKey) < mountedRows;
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
        <ProjectThreads
          sections={sections}
          actions={actions}
          selectedId={selectedId}
          limit={mountedRows}
          tabStop={tabStop}
          render={(task, grouped) =>
            renderRow({ key: task.id, task, project: activity.projectOf.get(task.project_id)! }, false, grouped)
          }
        />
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
      <header className={cn(BAR_ROW, '@container max-sm:h-auto max-sm:py-1')}>
        <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 pr-1 pl-1.5 @max-[19rem]:gap-0 @max-[19rem]:px-0 @max-[16rem]:[&_button.size-7]:w-6 max-sm:h-auto max-sm:flex-wrap max-sm:py-1">
          <SidebarToggle
            id="sidebar-hide"
            activity={activity}
            wordmark
            open={actions.sidebarOpen}
            onToggle={actions.onToggleSidebar}
            onSuggestSettle={actions.onSuggestSettle}
          />
          <span className="flex-1" />
          <SearchButton actions={actions} />
          <AddProjectButton actions={actions} />
          {loaded && (sessions.length > 0 || projects.some((p) => !p.scratch)) && (
            <NeedsYouButton count={count} actions={actions} />
          )}
          <UsageButton onAddPrices={() => actions.onSettings('token-prices')} />
          {anyProject && <FilterButton projects={projects} actions={actions} />}
          {projects.length > 0 && <RoutinesButton actions={actions} />}
          {anyProject && (
            <div className="flex shrink-0 items-center max-sm:ml-auto">
              <NewTaskButton actions={actions} id="new-task" />
              <CanSettleButton sessions={sessions} />
            </div>
          )}
        </div>
      </header>
      <CommandDialog
        open={spotlight}
        onOpenChange={setSpotlight}
        onClosed={() => {
          setQuery('');
          picked.current = false;
        }}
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
        className="@container/threads flex min-h-0 flex-1 flex-col"
        aria-busy={!loaded || undefined}
        onKeyDown={(e) => onListKeyDown(e)}
        onFocus={(e) => {
          const key = (e.target as HTMLElement).dataset.nav;
          if (key) setFocused(key);
        }}
      >
        <div className="min-h-0 flex-1 scroll-pt-8 overflow-x-hidden overflow-y-auto overscroll-contain px-2 pt-1 pb-3">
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
      {/* Connection problems appear above. The footer keeps Settings, activity and the installed version. */}
      <footer className="flex shrink-0 flex-col gap-1 px-2 pb-2">
        <div className="fade-rule mx-1 mb-1" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1">
          <SettingsButton actions={actions} />
          <CallsStatus />
          <span className="flex-1" />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </nav>
  );
});
