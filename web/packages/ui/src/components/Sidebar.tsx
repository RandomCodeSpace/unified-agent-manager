import {
  Check,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  Plus,
  CloudOff,
  FolderPlus,
  GitBranch,
  Inbox,
  MessagesSquare,
  Pause,
  Pin,
  RefreshCw,
  Repeat,
  RotateCw,
  Settings as SettingsIcon,
  Search,
  X,
} from 'lucide-react';
import {
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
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
import {
  describeError,
  readOnly,
  taskName,
  type CustomModel,
  type Project,
  type SearchResults,
  type ServiceStatus,
  type SessionSummary,
} from '../api';
import { useApi } from '../ApiContext';
import { cn } from '../lib/cn';
import { accountProblem, cliProblem } from '../lib/health';
import { diskLowText } from '../lib/worktrees';
import { MOTION_NOTICE, motionNoticeDue } from '../lib/motion';
import {
  BUDGET_REACHED,
  filteredProject,
  groupTasks,
  needsYouNow,
  putAwayWork,
  sidebarTasks,
  isWorkingThread,
  threadTree,
  type ThreadBranch,
  taskStatus,
  type ThreadActivity,
} from '../lib/tasks';
import type { Connection } from '../state';
import {
  BAR_ROW,
  Dot,
  InlineName,
  ProjectBadge,
  Sep,
  Skeleton,
  StateLabel,
  TaskTitle,
  WorkingMark,
  dateTime,
  relTime,
  unclearBadges,
  useApp,
  useMinuteTick,
  useOffScreen,
} from './common';
import type { StatusWord } from './common/status';
import { formatCredits, lineCountsText } from '../lib/cost';
import { brandUses, type BrandUse } from '../lib/models';
import { MARKS } from '../lib/modelMarks';
import { ModelIcon } from './ModelIcon';
import { KeyHints, SearchProjects } from './ProjectPicker';
import { canRename, TaskList, taskMenuItems, useTaskActions } from './taskActions';
import { Button, iconBadgeClass, rowClass as baseRowClass } from './ui/button';
import { Collapse, FLASH_MS, usePresence } from './ui/collapse';
import { CommandDialog } from './ui/dialog';
import { Input } from './ui/input';
import { ContextMenu, useLazyContextMenu, type ActionItem } from './ui/menu';
import { Popover } from './ui/popover';
import { Tip } from './ui/tooltip';
import { UamMark, uamText } from './ui/uam';
import { UsageButton } from './UsageButton';
import {
  RestartConfirm,
  clearRestartReceipt,
  restartBusyCount,
  restartNewerVersion,
  restartNotice,
  restartStopLabel,
  restartTargetVersion,
  restartWaitCaption,
  saveRestartReceipt,
  serviceRestarted,
} from './UamService';
import { BUILD_VERSION, shortVersion } from '../lib/update';

/** Project-level navigation and actions. */
export interface WorkspaceActions {
  searchOpen: boolean;
  onSearchChange: (open: boolean) => void;
  /** Opens the New palette for threads, projects and routines. */
  onNewTask: () => void;
  onAddProject: () => void;
  /** Edit project: the one place for a Project's name, defaults, previous sessions and removal. */
  onEditProject: (p: Project) => void;
  /** A Project's routines, in the main pane. */
  onRoutines: (p: Project) => void;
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
  activity,
  open,
  onToggle,
  size = 'icon',
  inHeader = false,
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
  inHeader?: boolean;
  /** Tasks that need you, shown on the button (beside the logo in the sidebar header); hidden at zero. */ count?: number;
  side?: TipSide;
  className?: string;
  /** Gives the logo a right-click (long-press) menu, with no visible hint: Suggest auto settle, then a short line on what it started. */
  onSuggestSettle?: () => Promise<number>;
}>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const label = (open ? 'Hide sidebar' : 'Show sidebar') + (count > 0 ? `, ${count} need you` : '');
  const working = activity?.working.length ?? 0;
  const canPreview = working > 0 && (inHeader ? open : !open);
  const [preview, setPreview] = useState<'hover' | 'keyboard' | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLSpanElement>(null);
  const metaService = meta?.service ?? null;
  const [fetchedService, setFetchedService] = useState<ServiceStatus | null>(null);
  const [prevMetaService, setPrevMetaService] = useState(metaService);
  if (metaService !== prevMetaService) {
    setPrevMetaService(metaService);
    setFetchedService(metaService);
  }
  const service = fetchedService ?? metaService;
  const latestService = useRef<ServiceStatus | null>(service);
  useEffect(() => {
    latestService.current = service;
  }, [service]);
  const pendingRead = useRef<Promise<ServiceStatus | null> | null>(null);
  const [restartAction, setRestartAction] = useState<'start' | 'now' | 'idle' | 'cancel' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirm, setConfirm] = useState<{
    status: ServiceStatus;
    anchor: Element | null;
  } | null>(null);
  const context = useLazyContextMenu((show) => {
    if (!show) return;
    setPreview(null);
    if (!metaService) return;
    const read = api
      .service()
      .then((s) => {
        setFetchedService(s);
        return s;
      })
      .catch(() => null);
    pendingRead.current = read;
    void read.finally(() => {
      if (pendingRead.current === read) pendingRead.current = null;
    });
  });
  if (!canPreview && preview !== null) setPreview(null);
  const [started, setStarted] = useState('');
  useEffect(() => {
    if (!started) return;
    const done = setTimeout(() => setStarted(''), 3000);
    return () => clearTimeout(done);
  }, [started]);

  const restarting = service?.restart === 'restarting';
  const followRestart = useEffectEvent((next: ServiceStatus) => {
    if (service && serviceRestarted(service, next)) {
      setFetchedService(next);
      setStarted(`UAM restarted on ${next.running}.`);
      refreshMeta();
    } else if (next.restart !== 'restarting') {
      setFetchedService(next);
      refreshMeta();
    }
  });
  useEffect(() => {
    if (!restarting) return;
    let current = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      api
        .service()
        .then((s) => current && followRestart(s))
        .catch(() => {});
    }, 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [api, restarting]);

  async function runRestart(base: ServiceStatus, now: boolean, kind: 'start' | 'now' | 'idle') {
    setRestartAction(kind);
    saveRestartReceipt(base, now);
    try {
      const next = await api.restartService({ now });
      setConfirmOpen(false);
      setFetchedService(next);
      if (next.restart !== 'restarting') refreshMeta();
    } catch (e) {
      clearRestartReceipt();
      setStarted(`Could not restart: ${describeError(e)}`);
      void api.service().then(setFetchedService, () => {});
    } finally {
      setRestartAction(null);
    }
  }

  async function runCancel() {
    setRestartAction('cancel');
    try {
      const next = await api.cancelRestartService();
      clearRestartReceipt();
      setFetchedService(next);
      refreshMeta();
    } catch (e) {
      setStarted(`Could not cancel restart: ${describeError(e)}`);
    } finally {
      setRestartAction(null);
    }
  }

  async function onMenuRestart() {
    const current = (await pendingRead.current) ?? latestService.current;
    if (!current) return;
    if (current.error) {
      setStarted(`Could not restart: ${current.error}`);
      return;
    }
    if (current.restart === 'pending' || current.restart === 'restarting') return;
    if (restartBusyCount(current) > 0) {
      setConfirm({ status: current, anchor: shellRef.current });
      setConfirmOpen(true);
      return;
    }
    await runRestart(current, false, 'start');
  }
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
            <span className="block">UAM</span>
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
            <Button size={inHeader ? 'md' : size} className={cn('[&_svg]:size-5', inHeader && 'px-2', className)} />
          }
        >
          <UamMark className={cn('text-ink', working > 0 && !inHeader && side !== 'right' && 'translate-y-1')} />
          {/* The three rail counts differ in shape as well as colour: Working is a ring, Needs you a filled circle, Can settle a square. */}
          {/* Not in the open sidebar's header: each row there says it. */}
          {working > 0 && !inHeader && (
            <span
              aria-hidden="true"
              data-badge="working"
              className={cn(
                iconBadgeClass,
                'border border-activity bg-rail text-activity',
                side === 'right' && '-top-2.5',
              )}
            >
              {working}
            </span>
          )}
          {count > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention-fill px-1 text-meta font-semibold text-on-attention-fill tabular-nums forced-edge pointer-coarse:top-0.5 pointer-coarse:right-0.5"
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
  const canRestartMenu = !!service && !service.error;
  if (!onSuggestSettle && !canRestartMenu) return toggle;
  const settleItems: ActionItem[] = onSuggestSettle
    ? [
        {
          key: 'suggest-settle',
          label: 'Suggest auto settle',
          icon: <CheckCheck />,
          onSelect: () =>
            void onSuggestSettle().then(
              (n) =>
                setStarted(n ? `Checking ${n} ${n === 1 ? 'thread' : 'threads'}…` : 'No finished threads to check'),
              () => {},
            ),
        },
      ]
    : [];
  const newer = restartNewerVersion(service);
  const busyTotal = restartBusyCount(service);
  const restartTarget = service ? restartTargetVersion(service) : '';
  let restartSection: ReactNode = null;
  if (canRestartMenu && service) {
    if (service.restart === 'restarting') {
      restartSection = (
        <ContextMenu.Actions
          items={[
            {
              key: 'restarting',
              label: `Restarting UAM ${restartTarget}…`,
              icon: <WorkingMark />,
              disabled: true,
              separator: settleItems.length > 0,
              onSelect: () => {},
            },
          ]}
        />
      );
    } else if (service.restart === 'pending') {
      restartSection = (
        <>
          {settleItems.length > 0 && <ContextMenu.Separator />}
          <ContextMenu.Group>
            <ContextMenu.Label className="pt-1 text-warning">{restartWaitCaption(busyTotal)}</ContextMenu.Label>
            <ContextMenu.Actions
              items={[
                {
                  key: 'restart-now',
                  label: restartStopLabel(busyTotal),
                  icon: <RotateCw />,
                  onSelect: () => void runRestart(service, true, 'now'),
                },
                {
                  key: 'cancel-restart',
                  label: 'Cancel restart',
                  icon: <X />,
                  onSelect: () => void runCancel(),
                },
              ]}
            />
          </ContextMenu.Group>
        </>
      );
    } else {
      restartSection = (
        <ContextMenu.Actions
          items={[
            {
              key: 'restart-uam',
              label: newer ? `Restart onto ${newer}` : 'Restart UAM',
              icon: <RotateCw />,
              warning: !!newer,
              end: newer ? <Dot tone="warning" /> : undefined,
              separator: settleItems.length > 0,
              takesFocus: true,
              onSelect: () => void onMenuRestart(),
            },
          ]}
        />
      );
    }
  }
  const statusContent =
    restarting && service ? (
      <>
        <WorkingMark />
        <span>Restarting UAM {restartTarget}…</span>
      </>
    ) : (
      started || null
    );
  const status = statusContent && (
    <span
      role="status"
      className={cn(
        'pointer-events-none z-40 inline-flex items-center gap-1.5 rounded-md bg-float px-2.5 py-1.5 text-caption whitespace-nowrap text-body shadow-float transition-opacity duration-150 starting:opacity-0',
        side === 'right' ? 'fixed top-2 left-rail-collapsed ml-1.5' : 'absolute top-full left-0 mt-1',
      )}
    >
      {statusContent}
    </span>
  );
  return (
    <span ref={shellRef} {...context.shell} className="relative inline-flex">
      {toggle}
      {context.menu(
        <>
          {settleItems.length > 0 && <ContextMenu.Actions items={settleItems} />}
          {restartSection}
        </>,
      )}
      {confirm && (
        <RestartConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onClosed={() => setConfirm(null)}
          anchor={confirm.anchor}
          side={side === 'right' ? 'right' : 'bottom'}
          align="start"
          busy={confirm.status.busy ?? []}
          busyTotal={restartBusyCount(confirm.status)}
          runningAction={restartAction === 'now' || restartAction === 'idle' ? restartAction : null}
          onForce={() => void runRestart(confirm.status, true, 'now')}
          onIdle={() => void runRestart(confirm.status, false, 'idle')}
        />
      )}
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
            <span className="truncate">{uamText(taskName(thread) || 'New thread')}</span>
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
            'flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-[4px] bg-positive px-1 text-meta font-semibold text-on-positive tabular-nums ring-2 ring-rail hover:underline after:absolute after:-inset-y-1',
            // Beside New thread the tap area grows to the right only, so it takes none of New thread's taps.
            rail
              ? 'absolute -top-2.5 right-1 h-4 min-w-4 after:inset-x-0'
              : 'relative -mt-1 -ml-1 self-start after:left-0 after:-right-1.5',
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
                  {uamText(name)}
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
          New thread, project or routine<span className="block text-on-primary/70">New thread · Alt+N</span>
        </>
      }
    >
      <Button
        id={id}
        variant="ghost"
        size="icon"
        aria-label="New thread"
        aria-description="Also add a project or manage routines"
        aria-haspopup="dialog"
        aria-keyshortcuts="Alt+N"
        className="text-muted"
        onClick={actions.onNewTask}
      >
        <Plus />
      </Button>
    </Tip>
  );
}

function SearchButton({
  actions,
  project,
  rail = false,
}: Readonly<{ actions: WorkspaceActions; project?: Project | null; rail?: boolean }>) {
  const label = project ? `Search in ${project.name}` : 'Search projects, threads and conversations';
  return (
    <Tip label={label} side={rail ? 'right' : undefined}>
      <Button
        size={rail ? 'icon' : 'sm'}
        variant={rail ? 'ghost' : 'secondary'}
        aria-label="Search threads"
        aria-description={label}
        aria-haspopup="dialog"
        className={cn(
          'text-muted',
          !rail && 'mx-1.5 h-8 min-w-0 flex-1 justify-start px-2',
          project && 'bg-tint-selected text-ink',
        )}
        onClick={() => actions.onSearchChange(true)}
      >
        <Search />
        {!rail && <span className="truncate">{project?.name ?? 'Search'}</span>}
      </Button>
    </Tip>
  );
}

/**
 * An icon with its name in a tip: the rail's and the sidebar footer's. A `notice` (something waiting there) is a
 * dot of `tone` on the icon's corner, its sentence in the tip and the button's description; the name stays the same.
 */
function FooterButton({
  label,
  icon,
  pressed,
  onClick,
  side,
  notice,
  tone = 'warning',
}: Readonly<{
  label: string;
  icon: ReactNode;
  pressed: boolean;
  onClick: () => void;
  side?: TipSide;
  notice?: string;
  tone?: 'warning' | 'error';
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
          {notice && <Dot tone={tone} className="absolute top-0.5 right-0.5" />}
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
  const { meta, settings } = useApp();
  // What is broken and known without a check (Settings → Health). Custom models run signed out: there it is no fault.
  const signIn = settings.custom_models?.some((m) => m.role !== 'decision') ? '' : accountProblem(meta?.providers);
  const broken = [signIn && `GitHub Copilot: ${signIn}`, cliProblem(meta?.providers)].filter(Boolean);
  const notice = [...broken, restartNotice(meta?.service), diskLowText(meta?.disk), motionNoticeDue() && MOTION_NOTICE]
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
      tone={broken.length ? 'error' : 'warning'}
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
          <span
            aria-hidden="true"
            className={cn(iconBadgeClass, 'bg-attention-fill text-on-attention-fill', rail && '-top-2.5')}
          >
            {count}
          </span>
        )}
      </Button>
    </Tip>
  );
}

type RailSelection = Readonly<{ selectedId: string | null; activity: ThreadActivity }>;

type ThreadSections = ReturnType<typeof threadTree>;

function ThreadLists({
  sections: { pinned, others },
  label,
  mounted,
  render,
  fold,
  selectedId,
}: Readonly<{
  sections: ThreadSections;
  label: string;
  mounted?: ReadonlySet<string>;
  render: (thread: SessionSummary, count: number) => ReactNode;
  fold?: { closed: (id: string) => boolean; toggle: (id: string) => void; roving: boolean };
  selectedId: string | null;
}>) {
  const branch = ({ thread, children }: ThreadBranch) => {
    if (mounted && !mounted.has(thread.id)) return null;
    if (!children.length) return <li key={thread.id}>{render(thread, 0)}</li>;
    const closed = fold?.closed(thread.id);
    const selected = closed && children.some((child) => child.id === selectedId);
    const waiting = closed ? children.filter((child) => needsYouNow(child)).length : 0;
    const running = closed ? children.filter(isWorkingThread).length : 0;
    const shown = closed ? [] : mounted ? children.filter((child) => mounted.has(child.id)) : children;
    const title = taskName(thread) || 'Untitled thread';
    return (
      <li key={thread.id} data-branch={thread.id}>
        <div className={cn('flex items-stretch rounded-xs', selected && 'bg-tint-selected')}>
          {fold && (
            <button
              type="button"
              data-fold=""
              tabIndex={fold.roving ? -1 : 0}
              aria-label={`${closed ? 'Expand' : 'Collapse'} child threads of ${title}`}
              aria-expanded={!closed}
              className="flex w-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-fill-hover pointer-coarse:w-8"
              onClick={() => fold.toggle(thread.id)}
            >
              <ChevronRight aria-hidden="true" className={cn('size-4', !closed && 'rotate-z-90')} />
            </button>
          )}
          <div className="min-w-0 flex-1">
            {render(thread, children.length)}
            {(waiting > 0 || running > 0) && (
              <div className="flex flex-wrap gap-x-3 px-2.5 pb-1 text-meta">
                {waiting > 0 && (
                  <span className="font-semibold text-attention">
                    {waiting} {waiting === 1 ? 'needs' : 'need'} you
                  </span>
                )}
                {running > 0 && <span className="text-activity">{running} working</span>}
              </div>
            )}
          </div>
        </div>
        {shown.length > 0 && (
          <ul aria-label={`Child threads of ${title}`} className="ml-3 flex flex-col pointer-coarse:ml-4">
            {shown.map((child) => (
              <li
                key={child.id}
                className="relative pl-5 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-hairline-strong after:absolute after:top-1/2 after:left-0 after:w-4 after:border-b after:border-hairline-strong last:before:bottom-1/2"
              >
                {render(child, 0)}
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  };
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
          <ul aria-label="Pinned threads" className="mb-2 flex flex-col">
            {pinned.map(branch)}
          </ul>
        </>
      )}
      <ul aria-label={label} className="flex flex-col">
        {others.map(branch)}
      </ul>
    </>
  );
}

/** Use the same rows as the sidebar. Only build the list while the popover is open. */
function RailThreads({ selectedId, activity }: RailSelection) {
  const { projects, sessions, openTask } = useContext(TaskList);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { working } = activity;
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const unclear = useMemo(() => unclearBadges(open ? projects : []), [open, projects]);
  const sections = useMemo(() => {
    if (!open) return { pinned: [], others: [] };
    const { active, settled, archived } = groupTasks(sidebarTasks(projects, sessions, null, query));
    const running = new Set(working);
    active.sort((a, b) => Number(running.has(b)) - Number(running.has(a)));
    return threadTree(
      [...active, ...settled, ...archived],
      query ? sessions.filter((s) => activity.projectOf.has(s.project_id)) : undefined,
    );
  }, [open, projects, sessions, query, working, activity.projectOf]);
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
        render={<Button size="icon" aria-label="All threads" className="text-muted" />}
      >
        <MessagesSquare />
      </Popover.Trigger>
      <Popover.Content
        side="right"
        sideOffset={14}
        initialFocus={(type) => type === 'keyboard'}
        className="max-h-[min(70dvh,var(--available-height))] w-88 gap-2 p-2"
      >
        <Popover.Title className="px-1 pt-1">All threads</Popover.Title>
        <Input
          type="search"
          size="md"
          aria-label="Filter threads"
          placeholder="Filter by thread or project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="shrink-0"
        />
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <ThreadLists
            sections={sections}
            label="All threads"
            selectedId={selectedId}
            fold={
              query
                ? undefined
                : {
                    closed: (id) => !!closed[id],
                    toggle: (id) => setClosed((old) => ({ ...old, [id]: !old[id] })),
                    roving: false,
                  }
            }
            render={(s, count) => (
              <button
                type="button"
                aria-current={s.id === selectedId || undefined}
                className={cn(
                  threadRowClass,
                  'text-ink aria-[current=true]:bg-tint-selected aria-[current=true]:shadow-none',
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
                  unread={!!s.unread}
                  named={unclear.has(s.project_id)}
                  childCount={count}
                />
              </button>
            )}
          />
          {!sections.others.length && !sections.pinned.length && (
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
        <div className="relative flex w-rail-collapsed justify-center">
          <NewTaskButton actions={actions} side="right" />
          <CanSettleButton sessions={sessions} rail />
        </div>
        <SearchButton actions={actions} project={filteredProject(projects, actions.filter)} rail />
        {anyProject && <NeedsYouButton count={count} actions={actions} rail />}
        {anyProject && <RailThreads selectedId={selectedId} activity={activity} />}
      </div>
      <div className="mt-auto flex shrink-0 flex-col items-center gap-[inherit]">
        <ConnectionMark connection={connection} side="right" />
        <UsageButton variant="rail" onAddPrices={() => actions.onSettings('token-prices')} />
        <SettingsButton actions={actions} side="right" />
      </div>
    </nav>
  );
}

const CONNECTION_TEXT: Record<Connection, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Connection lost, reconnecting. Work continues on the server.',
  offline: 'Offline, retrying. Work continues on the server.',
};

/** What the banner says on a phone, where the whole sentence takes two lines and an open sheet covers the second. */
const CONNECTION_SHORT: Partial<Record<Connection, string>> = {
  reconnecting: 'Reconnecting. Work continues.',
  offline: 'Offline, retrying. Work continues.',
};

/** The connection's sentence in a banner, short on a phone. */
export function ConnectionWords({ connection }: Readonly<{ connection: Connection }>) {
  const short = CONNECTION_SHORT[connection];
  if (!short) return CONNECTION_TEXT[connection];
  return (
    <>
      <span className="sm:hidden">{short}</span>
      <span className="max-sm:hidden">{CONNECTION_TEXT[connection]}</span>
    </>
  );
}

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
export function onListKeyDown(e: KeyboardEvent<HTMLElement>) {
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT') return;
  const rows = navRows(e.currentTarget);
  // From a row's hover action (Settle), move relative to that row.
  const current =
    target.closest('[data-task-row]')?.querySelector<HTMLElement>('[data-nav]') ??
    target.closest<HTMLElement>('[data-nav]') ??
    target.closest('[data-branch]')?.querySelector<HTMLElement>('[data-nav]');
  const i = rows.indexOf(current as HTMLElement);
  const focus = (n: number) => {
    rows[Math.max(0, Math.min(rows.length - 1, n))]?.focus();
    e.preventDefault();
  };
  // A disclosure is a sibling of its row. Keep the row's existing horizontal actions.
  const branch = current?.closest('[data-branch]');
  const parentRow = branch?.querySelector<HTMLElement>(NAV);
  const fold = branch?.querySelector<HTMLButtonElement>('[data-fold]');
  if (fold && (target === current || target === fold)) {
    if (e.key === 'ArrowLeft' && current !== parentRow) {
      parentRow?.focus();
      return e.preventDefault();
    }
    if (
      current === parentRow &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
      fold.getAttribute('aria-expanded') === String(e.key === 'ArrowLeft')
    ) {
      fold.click();
      current?.focus();
      return e.preventDefault();
    }
  }
  // Right and Left step through the row's own actions: Settle, then the +N of the models it used.
  const rowActions = [
    ...(target.closest('[data-task-row]')?.querySelectorAll<HTMLElement>('[data-settle], [data-more]') ?? []),
  ];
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
      const next = rowActions[rowActions.indexOf(target) + 1];
      if (!next) return;
      next.focus();
      return e.preventDefault();
    }
    case 'ArrowLeft': {
      const at = rowActions.indexOf(target);
      if (at > 0) {
        rowActions[at - 1].focus();
        e.preventDefault();
      } else if (at === 0) focus(i);
    }
  }
}

/* ---------- Task row ---------- */

/** A shelf row's tip: the full title, its Project with the directory (none for No Project), and when the Task was created and settled. */
function shelfTip(s: SessionSummary, project: Project) {
  const at = (label: string, iso?: string) =>
    iso && (
      <span className="block">
        {label} <time dateTime={iso}>{dateTime(iso)}</time>
      </span>
    );
  return (
    <>
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      {!project.scratch && <span className="block text-on-primary/70 [overflow-wrap:anywhere]">{project.dir}</span>}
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
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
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

/** The +N pill after the marks; the main list lays a button of the same look over it for its tip. */
const MORE_PILL =
  'ml-[3px] inline-flex h-[15px] shrink-0 items-center rounded-full px-1 text-stamp font-semibold tabular-nums';

function brandName(use: BrandUse) {
  return use.brand ? MARKS[use.brand].name : use.model;
}

/**
 * The brands of the models a Thread used most, as 11px marks in overlapping 15px discs, then +N for the rest. A
 * model no brand matches has no mark and counts in +N under its ID.
 */
function ProviderStack({
  use,
  selected,
}: Readonly<{ use: NonNullable<ReturnType<typeof brandUses>>; selected: boolean }>) {
  const names = [...use.shown, ...use.more].map(brandName);
  return (
    <span data-providers="" className="flex shrink-0 items-center">
      {use.shown.map((b) => (
        <span
          key={b.brand}
          data-brand={b.brand}
          className={cn(
            'flex size-[15px] shrink-0 items-center justify-center rounded-full bg-canvas text-ink ring-[1.5px] not-first:-ml-1 dark:bg-surface',
            selected ? 'ring-tint-selected' : 'ring-rail',
          )}
        >
          <ModelIcon model={b.model} className="size-[11px]" />
        </span>
      ))}
      {use.more.length > 0 && (
        <span aria-hidden="true" className={cn(MORE_PILL, 'bg-fill text-muted')}>
          +{use.more.length}
        </span>
      )}
      <span className="sr-only">, used {names.join(', ')}</span>
    </span>
  );
}

/** What a brand used, for the +N tip: AI units, or requests while it reports none. */
function brandUseText(use: BrandUse) {
  if (use.ai_units > 0) return `${formatCredits(use.ai_units)} AI units`;
  return `${use.requests} ${use.requests === 1 ? 'request' : 'requests'}`;
}

/** The +N tip: the brands the stack leaves out, each with what it used; "Models used" when the stack shows none. */
function AlsoUsed({ more, alone }: Readonly<{ more: readonly BrandUse[]; alone: boolean }>) {
  return (
    <>
      <span className="block font-medium">{alone ? 'Models used' : 'Also used'}</span>
      {more.map((b) => (
        <span key={b.brand ?? `model:${b.model}`} className="mt-1 flex items-center gap-1.5">
          <ModelIcon model={b.model} className="size-3 shrink-0" fallback={<span className="size-3 shrink-0" />} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{brandName(b)}</span>
          <span className="shrink-0 text-on-primary/70 tabular-nums">{brandUseText(b)}</span>
        </span>
      ))}
    </>
  );
}

/** One line of the list: 31px, 44px for a finger. Its text starts at the same place whatever its state. */
const threadRowClass = cn(
  baseRowClass,
  'h-[31px] rounded-xs px-2.5 py-0 focus-visible:-outline-offset-2 pointer-coarse:h-11',
);

/** What a row shows of a state that waits on the owner; its name and its tip have the whole of it. */
const SHORT: Partial<Record<StatusWord, string>> = { 'Needs answer': 'Answer', 'Needs permission': 'Permission' };
/** The states with nothing left to do: a read row with one has a muted title. */
const QUIET = new Set(['Finished', 'Idle', 'Stopped', 'Settled', 'Archived']);

/** A working row's ring, paused while the row is scrolled out of the sidebar or the sidebar is collapsed (index.css). */
function RowWorkingMark() {
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  const off = useOffScreen(el);
  return (
    <span
      ref={setEl}
      data-row-mark=""
      className={cn('inline-flex shrink-0', off && '[&_*]:[animation-play-state:paused]')}
    >
      <WorkingMark className="text-activity" />
    </span>
  );
}

/**
 * The state at the row's right edge, in coloured text without a fill: an icon and a word, the ring alone while it works,
 * the time alone once it rests (then the word is for screen readers).
 */
function RowState({ session, unread }: Readonly<{ session: SessionSummary; unread: boolean }>) {
  const { label } = taskStatus(session, unread);
  const when = relTime(session.updated_at);
  const live = label === 'Working' || label === 'Starting';
  // A queue that waits for the owner's Resume says so in place of the resting state.
  const paused = !live && !SHORT[label] && label !== 'Error' && !!session.queue_paused;
  // A Thread held at its budget says so in place of Finished.
  const held = label === 'Finished' && !paused && !!session.budget?.reached;
  const rested = !paused && !held && (label === 'Finished' || label === 'Idle');
  if (rested)
    return (
      <>
        <span data-rung="done" className="sr-only">
          {label === 'Finished' && session.settle_suggestion ? 'Can settle' : label}
        </span>
        <Sep />
        <time dateTime={session.updated_at} className="text-state font-normal text-muted tabular-nums">
          {when}
        </time>
      </>
    );
  let text: string = label;
  let icon: ReactNode;
  if (live) icon = <RowWorkingMark />;
  else if (paused) {
    text = 'Queue paused';
    icon = <Pause aria-hidden="true" className="size-3.5 shrink-0" />;
  } else if (held) {
    text = BUDGET_REACHED;
    icon = <CircleCheck aria-hidden="true" className="size-3.5 shrink-0" />;
  }
  return (
    <>
      <StateLabel
        status={label}
        text={text}
        short={SHORT[label]}
        plain
        bare={live}
        icon={icon}
        className={cn('text-state font-medium', paused && 'text-warning', held && 'text-muted')}
      />
      <span className="sr-only">, {when}</span>
    </>
  );
}

/**
 * Shared task presentation, one line; owner-specific actions stay with each caller: the Project's badge, the title, then
 * the state at the right edge. The title gives way first and is cut at its end. `named` adds the Project's name after it
 * where the badge does not tell the Project apart, while the title keeps 120px; else the name is in the tip alone.
 */
export function TaskRowContent({
  session,
  project,
  selected,
  unread,
  named = false,
  childCount = 0,
  settleable = false,
  providerIcons = false,
}: Readonly<{
  session: SessionSummary;
  project?: Project;
  selected: boolean;
  unread: boolean;
  named?: boolean;
  childCount?: number;
  /** Settle takes the state's place under the pointer. */
  settleable?: boolean;
  /** Settings' Show provider icons on Threads: the brands of the models the Thread used follow its title. */
  providerIcons?: boolean;
}>) {
  const providers = providerIcons ? brandUses(session.models_used) : null;
  const strong = selected || unread || needsYouNow(session);
  const quiet = QUIET.has(taskStatus(session, unread).label) && !strong;
  return (
    <>
      {project && <ProjectBadge badge={project.badge} className="size-4 rounded-[3px] text-ui" />}
      {session.routine_id && (
        <>
          <Repeat aria-hidden="true" className="size-3 shrink-0 text-muted" />
          <span className="sr-only">Started by a routine: </span>
        </>
      )}
      {/* The name wraps to a second line, which this one hides, unless the title keeps 120px or all of itself beside it. */}
      <span
        data-title=""
        className="flex h-lh min-w-0 flex-1 flex-wrap content-start items-baseline gap-x-2 overflow-hidden text-ui"
      >
        <TaskTitle
          session={session}
          className={cn(
            'max-w-max min-w-0 flex-[1_1_120px] truncate',
            strong ? 'font-semibold' : 'font-normal',
            quiet && 'text-muted',
          )}
        />
        {named && project && (
          <span
            aria-hidden="true"
            data-project-name=""
            className="shrink-0 text-meta leading-[inherit] font-normal text-muted"
          >
            {project.name}
          </span>
        )}
      </span>
      {project && <span className="sr-only">, {project.name}</span>}
      {childCount > 0 && (
        <span className="rounded-xs bg-fill px-1 text-meta font-normal text-muted tabular-nums">
          <Sep />
          {childCount}
          <span className="sr-only"> child {childCount === 1 ? 'thread' : 'threads'}</span>
        </span>
      )}
      {providers && <ProviderStack use={providers} selected={selected} />}
      <span
        data-slot=""
        className={cn(
          'flex min-w-6 shrink-0 items-center justify-end',
          settleable && 'group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0',
        )}
      >
        <Sep />
        <RowState session={session} unread={unread} />
      </span>
    </>
  );
}

/**
 * `compact`: a Settled shelf row, the Project badge and title alone, faded until hovered, focused or selected.
 * The tip holds the rest: the full title, the Project, the branch and the changed files.
 * `tabStop`: the row holds the list's one tab stop.
 */
/** The name matches the search shows; the status line counts the rest. */
const SPOTLIGHT_CAP = 50;

/** Words shorter than this search names only: a prefix that short matches nearly every conversation. */
const CONVERSATION_QUERY = 3;

/**
 * The Threads whose conversation holds the search words, under the name matches: the Copilot CLI's own index, read
 * once typing pauses, and the previous read is cancelled. A Thread `listed` there is not listed again.
 */
function ConversationHits({
  query,
  sessions,
  listed,
}: Readonly<{ query: string; sessions: SessionSummary[]; listed: ReadonlySet<string> }>) {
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
  const found = shown?.data?.hits.filter((h) => byId.has(h.thread_id)) ?? [];
  const hits = found.filter((h) => !listed.has(h.thread_id));
  if (found.length > 0 && hits.length === 0) return null;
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
                  <span className="truncate text-ui text-ink">{uamText(taskName(s))}</span>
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
  named,
  compact = false,
  childCount,
  tabStop,
  customModels,
  providerIcons,
}: Readonly<{
  session: SessionSummary;
  project: Project;
  selected: boolean;
  unread: boolean;
  attention: boolean;
  /** The badge does not tell the Project apart: its name follows the title. */
  named: boolean;
  /** The list's shared clock refreshes relative times even when the Task has not changed. */ minute: number;
  compact?: boolean;
  childCount: number;
  tabStop: boolean;
  /** Settings' custom models: a failed turn on one names its cause in that provider's words. */
  customModels: readonly CustomModel[];
  /** Settings' Show provider icons on Threads. */
  providerIcons: boolean;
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
  // Settle or +N leaving under keyboard focus (the row went busy settling, the switch went off) hands focus to the row.
  const actionRef = useCallback(
    (el: HTMLButtonElement) => () => {
      if (el.matches(':focus-visible')) queueMicrotask(() => rowRef.current?.querySelector<HTMLElement>(NAV)?.focus());
    },
    [],
  );
  const status = taskStatus(s, unread, undefined, customModels);
  const providers = providerIcons ? brandUses(s.models_used) : null;
  const SettleIcon = status.label === 'Finished' && s.settle_suggestion ? CheckCheck : Check;
  const diff = (s as SessionSummary & { diff?: DiffStat }).diff;
  // One class string for the button and for the plain container that replaces it while renaming, so the swap never shifts layout.
  // The whole row, including Settle, uses `fill-hover` under the pointer. The open Thread keeps `bg-tint-selected`.
  const weight = strong ? 'font-medium text-ink' : 'text-body';
  const selectedRow = 'bg-tint-selected text-ink aria-[current=true]:bg-tint-selected aria-[current=true]:shadow-none';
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
      threadRowClass,
      selected ? selectedRow : 'group-hover/row:bg-fill-hover',
      readOnly(s) && !selected ? 'text-muted' : 'text-ink',
    );
  }

  const row = (
    // A Thread row has one height: rows scrolled out of the sidebar skip layout and paint, and keep it.
    <div
      ref={rowRef}
      data-task-row={s.id}
      data-unread={unread || undefined}
      className={
        compact
          ? undefined
          : 'group/row relative [contain-intrinsic-size:auto_31px] [content-visibility:auto] pointer-coarse:[contain-intrinsic-size:auto_44px]'
      }
    >
      {renaming ? (
        // Not a button while the input is inside: interactive content cannot nest in one.
        <div className={rowClass}>
          <ProjectBadge badge={project.badge} className={compact ? undefined : 'size-4 rounded-[3px] text-ui'} />
          <InlineName
            initial={taskName(s)}
            onSave={(v) => {
              endRename();
              void a.rename(s.id, v);
            }}
            onCancel={() => {
              endRename();
              a.cancelRename();
            }}
            className="h-7 min-w-0 flex-1"
            label="Thread name"
          />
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
                named={named}
                childCount={childCount}
                settleable={!!settle}
                providerIcons={providerIcons}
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
            ref={actionRef}
            size="icon-sm"
            tabIndex={-1}
            data-settle=""
            aria-label={`Settle ${taskName(s) || 'New thread'}`}
            className="pointer-events-none absolute inset-y-0 right-1.5 my-auto text-muted opacity-0 after:inset-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 pointer-coarse:after:inset-0"
            onClick={() => settle.onSelect()}
          >
            <SettleIcon aria-hidden="true" />
          </Button>
        </Tip>
      )}
      {providers && providers.more.length > 0 && !compact && !renaming && (
        // A sibling of the row button, laid over the row's own +N: the same line with nothing but it to see, so its tip
        // opens on hover, a tap, or focus from Right, without opening the Thread.
        <div className="pointer-events-none absolute inset-0 flex items-center gap-2 px-2.5">
          <span className="flex-1" />
          <Tip label={<AlsoUsed more={providers.more} alone={!providers.shown.length} />} side="right" openOnClick>
            <button
              ref={actionRef}
              type="button"
              tabIndex={-1}
              data-more=""
              aria-label={`${providers.shown.length ? 'Also used' : 'Models used'}: ${providers.more.map(brandName).join(', ')}`}
              className={cn(
                MORE_PILL,
                'pointer-events-auto relative text-transparent pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3',
              )}
            >
              +{providers.more.length}
            </button>
          </Tip>
          <span aria-hidden="true" className="invisible flex min-w-6 shrink-0 items-center justify-end">
            <RowState session={s} unread={unread} />
          </span>
        </div>
      )}
    </div>
  );

  return (
    <div {...context.shell}>
      {row}
      {context.menu(<ContextMenu.Actions items={items} />)}
    </div>
  );
});

/* ---------- The Settled shelf (archived Tasks are in Settings → Archived) ---------- */

/** Settled shows its latest this many rows until "Show all". */
const SHELF_CAP = 10;

/** "Show all" mounts this many more rows a frame, so the click paints at once and no one commit sets up every row. */
const SHELF_BATCH = 40;

/** A section's rows on screen: the first `SHELF_CAP` unless `all` (the first `cap` of all), plus the selected one when it is older. */
function capRows(rows: ListRow[], all: boolean, selectedKey: string | null, cap = Infinity): ListRow[] {
  const limit = all ? cap : SHELF_CAP;
  if (rows.length <= limit) return rows;
  const head = rows.slice(0, limit);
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
  // "Show all" adds its rows a batch a frame while the list is open.
  const [mounted, setMounted] = useState(SHELF_CAP);
  if (!all && mounted !== SHELF_CAP) setMounted(SHELF_CAP);
  const more = all && open && rows.length > mounted;
  useEffect(() => {
    if (!more) return;
    const frame = requestAnimationFrame(() => startTransition(() => setMounted((n) => n + SHELF_BATCH)));
    return () => cancelAnimationFrame(frame);
  }, [more, mounted]);
  if (rows.length === 0) return null;
  const pinned = !list.mounted ? rows.find((r) => r.key === selectedKey) : undefined;
  const shown = capRows(rows, all, selectedKey, mounted);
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
        <span>{label}</span>
        <span className="ml-auto tabular-nums">{rows.length}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 text-faint transition-transform duration-120 ease-app', open && 'rotate-z-90')}
        />
      </button>
      <Collapse open={open} onClosed={list.onClosed}>
        {/* The Thread list keeps most of the height: the open shelf scrolls within a quarter of the screen, at most 15rem (5 rows). */}
        <div className="max-h-[min(25dvh,15rem)] overflow-y-auto overscroll-contain">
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

/** How long the list holds its order and automatic shelf moves after the last pointer, key, focus or scroll event in it. */
export const LIST_HOLD_MS = 10_000;

/**
 * The held order with the rows it does not know yet in their own places: the known rows keep their sequence, in the
 * slots they fill in `sorted`. A new Thread or a widened Project scope shows at once without moving the known rows.
 */
export function holdOrder(held: readonly string[], sorted: readonly string[]): string[] {
  const listed = new Set(sorted);
  const known = new Set(held);
  const queue = held.filter((key) => listed.has(key));
  let next = 0;
  return sorted.map((key) => (known.has(key) ? queue[next++] : key));
}

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * Defer automatic shelf placement and the order by activity: rows always render the latest Task and action
 * eligibility, but they do not move under the pointer. Held changes land together once the list has had no pointer,
 * key, focus or scroll event for LIST_HOLD_MS and the pointer and focus are out of it.
 */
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
  // A Thread listed twice (a snapshot racing an insert) renders once; holdOrder needs unique keys.
  const sorted = [...new Set(rows.map((row) => row.key))];
  const [order, setOrder] = useState<readonly string[]>(sorted);
  const shownOrder = holdOrder(order, sorted);
  if (!sameOrder(shownOrder, order)) setOrder(shownOrder);
  // Task text/usage updates do not restart the quiet period; only a new placement target does.
  const pending = JSON.stringify({
    changes: [...desired].filter(([key, value]) => !samePlacement(shown.get(key), value)),
    order: sameOrder(shownOrder, sorted) ? null : sorted,
  });
  // When the list was last used, and when the oldest change it holds came in.
  const used = useRef(0);
  const held = useRef(0);
  useEffect(() => {
    const { changes, order: next } = JSON.parse(pending) as { changes: [string, Placement][]; order: string[] | null };
    const node = list.current;
    if ((!changes.length && !next) || !node) {
      held.current = 0;
      return;
    }
    held.current ||= Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      const wait = Math.max(used.current, held.current) + LIST_HOLD_MS - Date.now();
      timer = setTimeout(
        () => {
          // A stationary pointer or keyboard focus still owns this list. Leaving it starts a fresh quiet period.
          if (node.matches(':hover') || node.contains(node.ownerDocument.activeElement)) return;
          setPlacements((current) => {
            const placed = new Map(current);
            for (const [key, value] of changes) if (placed.has(key)) placed.set(key, value);
            return placed;
          });
          if (next) setOrder(next);
        },
        Math.max(0, wait),
      );
    };
    const use = () => {
      used.current = Date.now();
      schedule();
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
    for (const event of events) node.addEventListener(event, use, { passive: true, capture: true });
    schedule();
    return () => {
      clearTimeout(timer);
      for (const event of events) node.removeEventListener(event, use, true);
    };
  }, [pending, list, placements, order]);
  const grouped: Record<TaskGroup, ListRow[]> = { active: [], settled: [], archived: [] };
  const byKey = new Map(rows.map((row) => [row.key, row]));
  for (const key of shownOrder) grouped[shown.get(key)![0]].push(byKey.get(key)!);
  grouped.settled.sort((a, b) => shown.get(b.key)![1].localeCompare(shown.get(a.key)![1]));
  return grouped;
}

/** How many rows a progressive list mounts at first and then per frame: a little more than a desktop sidebar shows. */
const ROW_BATCH = 24;

/* ---------- Sidebar ---------- */

export const Sidebar = memo(function Sidebar({
  activity,
  loaded,
  projects,
  sessions,
  selectedId,
  actions,
  connection,
  version,
  count = 0,
  progressive = false,
  customModels,
  providerIcons = false,
}: {
  activity: ThreadActivity;
  /** False until the first snapshot: the list is a skeleton, never "No projects yet". */
  loaded: boolean;
  projects: Project[];
  sessions: SessionSummary[];
  selectedId: string | null;
  actions: WorkspaceActions;
  connection: Connection;
  version?: string;
  /** Tasks that need you (the collapsed rail's count), shown beside the header's logo. */
  count?: number;
  /** Mount the list a batch of rows per frame, so no one commit sets up every row. */
  progressive?: boolean;
  /** Settings' custom models, one array while they are unchanged so the memoized rows keep their props. */
  customModels: readonly CustomModel[];
  /** Settings' Show provider icons on Threads: each row ends its title line with the brands of the models it used. */
  providerIcons?: boolean;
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
  // Wait for the search dialog to return focus before opening another view.
  const afterSearch = useRef<(() => void) | null>(null);
  const leaveSearch = (run: () => void) => {
    afterSearch.current = run;
    setSpotlight(false);
  };
  const searching = !!query.trim();
  const matches = useMemo(() => (spotlight && searching ? rowsFor(query) : []), [spotlight, searching, rowsFor, query]);
  const { active, settled } = useSidebarGroups(rows, list);
  const unclear = unclearBadges(active.map((row) => row.project));
  const context = useMemo(
    () => sessions.filter((s) => activity.projectOf.has(s.project_id)),
    [sessions, activity.projectOf],
  );
  const sections = threadTree(
    active.map((row) => row.task),
    chosen ? context : undefined,
  );
  // The selected Thread stays in place behind the Settings dialog.
  const selectedKey = selectedId;
  const shelfScope = chosen ? chosen.id : 'all';
  const closedKey = (id: string) => `${shelfScope}:closed:${id}`;
  const closed = (id: string) => !!shelves[closedKey(id)];
  const branches = [...sections.pinned, ...sections.others];
  const listed = branches.flatMap(({ thread, children }) =>
    closed(thread.id) ? [thread.id] : [thread.id, ...children.map((c) => c.id)],
  );
  const parentId = branches.find(({ children }) => children.some((c) => c.id === selectedKey))?.thread.id;
  const selectedRow = parentId && closed(parentId) ? parentId : selectedKey;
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
  // A progressive list first mounts the rows that fill the list, then a batch per frame while it is on screen: each
  // row's menu and tip set themselves up as it mounts, and the whole list at once is a long task (a phone, a cold
  // open beside a long Thread). Rows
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
  const tabStop = [focused, selectedRow].find((key) => key && keys.includes(key)) ?? keys[0];
  const anyProject = projects.length > 0;
  const renderRow = (r: ListRow, compact = false, count = 0) => (
    <TaskRow
      project={r.project}
      key={r.key}
      session={r.task}
      selected={r.key === selectedKey}
      unread={!!r.task.unread}
      attention={needsYouNow(r.task)}
      named={unclear.has(r.project.id)}
      minute={minute}
      compact={compact}
      childCount={count}
      tabStop={r.key === tabStop}
      customModels={customModels}
      providerIcons={providerIcons}
    />
  );
  const renderThread = (task: SessionSummary, count: number) =>
    renderRow({ key: task.id, task, project: activity.projectOf.get(task.project_id)! }, false, count);
  const toggleShelf = (key: string) =>
    setShelves((s) => {
      const next = { ...s };
      if (s[key]) delete next[key];
      else next[key] = true;
      return next;
    });

  // Reveal an external selection once, without undoing a manual collapse while reading it.
  const reveal = parentId && selectedKey ? closedKey(parentId) + ':' + selectedKey : null;
  const [revealed, setRevealed] = useState<string | null>(null);
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (parentId && closed(parentId)) toggleShelf(closedKey(parentId));
  }
  useEffect(() => {
    try {
      localStorage.setItem(SHELVES_KEY, JSON.stringify(shelves));
    } catch {
      /* Kept for this page only. */
    }
  }, [shelves]);

  // Keep the selected row in view when the selection changes from outside the list, the list comes back on screen
  // (the phone's drawer stays mounted while closed, where measuring a row would lay out the whole skipped list), or
  // a progressive list mounts it.
  // The held order lands only once the list is quiet; the open Thread's row moving then is scrolled back into view too.
  const selectedAt = selectedRow ? listed.indexOf(selectedRow) : -1;
  const selectedMounted = !selectedKey || selectedAt < mountedRows;
  useEffect(() => {
    if (!selectedRow || !listShown || !selectedMounted) return;
    const frame = requestAnimationFrame(() => {
      list.current
        ?.querySelector<HTMLElement>(`[data-task-row="${CSS.escape(selectedRow)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedRow, listShown, selectedMounted, selectedAt]);

  const conn = CONNECTION_TONE[connection];

  // The list: a skeleton before the first snapshot, the invitation without a Project, the search's matches, or the Tasks with Settled under them.
  let body: ReactNode;
  let shelvesBody: ReactNode = null;
  if (!loaded) {
    body = <Skeleton label="Loading threads…" rows={8} className="gap-px" rowClassName="h-[30px] w-full rounded-xs" />;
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
        <ThreadLists
          sections={sections}
          label="Unsettled threads"
          mounted={moreRows ? new Set(listed.slice(0, mountedRows)) : undefined}
          selectedId={selectedId}
          fold={{ closed, toggle: (id) => toggleShelf(closedKey(id)), roving: true }}
          render={renderThread}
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
          onToggle={() => toggleShelf(`${shelfScope}:settled`)}
          tabStop={tabStop}
          render={(row, compact) => <li key={row.key}>{renderRow(row, compact)}</li>}
          all={settledAll}
          onAll={() => setSettledAll((v) => !v)}
        />
      </div>
    );
  }

  // The search, spotlight-style: the names that match (cut at SPOTLIGHT_CAP), then the conversations that hold the words.
  const named = searching ? matches.slice(0, SPOTLIGHT_CAP).map((r) => r.task) : [];
  const spotlightBody = searching && (
    <>
      <h2 className="px-2 py-2 text-caption font-medium text-muted" aria-live="polite">
        {matches.length ? 'Threads' : 'No thread names match'}
      </h2>
      <ThreadLists
        label="Matching threads"
        sections={threadTree(named, context)}
        render={renderThread}
        selectedId={selectedId}
      />
      <ConversationHits
        query={query}
        sessions={chosen ? sessions.filter((s) => s.project_id === chosen.id) : sessions}
        listed={new Set(named.map((s) => s.id))}
      />
    </>
  );
  const pickProject = (id: string | null) => {
    actions.onFilter(id);
    if (id) setQuery('');
    search.current?.focus();
  };
  const searchKeys = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (event.nativeEvent.isComposing) return;
    if (target === search.current && event.key === 'Backspace' && !query && chosen) {
      event.preventDefault();
      pickProject(null);
      return;
    }
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      !(target === search.current && event.key === 'Enter' && searching)
    ) {
      if (target.closest('[data-task-row]')) onListKeyDown(event);
      return;
    }
    const results = target.closest('[data-popup]')?.querySelectorAll<HTMLElement>(`[data-scope], ${NAV}, [data-hit]`);
    if (!results?.length) return;
    event.preventDefault();
    if (event.key === 'Enter') return results[0].click();
    const index = Array.from(results).indexOf(target);
    if (event.key === 'ArrowUp' && index <= 0) search.current?.focus();
    else results[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  };

  return (
    <nav aria-label="Threads" className="flex h-full min-h-0 flex-col bg-rail text-body">
      {/* Flat on the rail, in the same 44px row and 36px box as the Thread header's bar (common BAR_ROW), so the two top rows line up. */}
      <header className={cn(BAR_ROW, '@container max-sm:h-auto max-sm:py-1')}>
        <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 pr-1 pl-1.5 @max-[19rem]:gap-0 @max-[19rem]:px-0 @max-[16rem]:[&_button.size-7]:w-6 max-sm:h-auto max-sm:flex-wrap max-sm:py-1 pointer-coarse:gap-x-3">
          <SidebarToggle
            id="sidebar-hide"
            activity={activity}
            inHeader
            open={actions.sidebarOpen}
            onToggle={actions.onToggleSidebar}
            onSuggestSettle={actions.onSuggestSettle}
          />
          <SearchButton actions={actions} project={chosen} />
          {loaded && (sessions.length > 0 || projects.some((p) => !p.scratch)) && (
            <NeedsYouButton count={count} actions={actions} />
          )}
          <div className="ml-1 flex shrink-0 items-center">
            <NewTaskButton actions={actions} id="new-task" />
            <CanSettleButton sessions={sessions} />
          </div>
        </div>
      </header>
      <CommandDialog
        open={spotlight}
        onOpenChange={setSpotlight}
        onClosed={() => {
          setQuery('');
          picked.current = false;
          const run = afterSearch.current;
          afterSearch.current = null;
          run?.();
        }}
        initialFocus={search}
        finalFocus={() => !picked.current}
        label="Search threads"
      >
        <div className="flex items-center gap-2 border-b border-hairline px-3 text-muted">
          <Search aria-hidden="true" className="size-4 shrink-0" />
          {chosen && (
            <Button
              size="xs"
              className="max-w-[42%] bg-tint-selected text-ink"
              aria-label={`Clear project filter: ${chosen.name}`}
              onClick={() => pickProject(null)}
            >
              <ProjectBadge badge={chosen.badge} />
              <span className="truncate">{chosen.name}</span>
              <X />
            </Button>
          )}
          <input
            ref={search}
            type="search"
            aria-label="Search threads"
            placeholder={chosen ? 'Search threads and conversations' : 'Search projects, threads and conversations'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={searchKeys}
            className="h-11 min-w-0 w-full bg-transparent text-ui text-ink outline-none placeholder:text-muted forced-edge"
          />
        </div>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the rows are buttons; this relays arrow keys and closes the search once one opens its Thread. */}
        <div
          className="max-h-[min(60dvh,32rem)] overflow-y-auto overscroll-contain p-2 empty:hidden"
          onKeyDown={searchKeys}
          // On bubble, after the row's own click: closed in capture, the dialog can unmount before the row hears it.
          onClick={(e) => {
            if (!(e.target as Element).closest('[data-nav], [data-hit]')) return;
            picked.current = true;
            setSpotlight(false);
          }}
        >
          {spotlight && (
            <SearchProjects
              projects={projects}
              query={query}
              filter={chosen?.id ?? null}
              onPick={pickProject}
              onEdit={(p) => leaveSearch(() => actions.onEditProject(p))}
              onRoutines={(p) => leaveSearch(() => actions.onRoutines(p))}
            />
          )}
          {spotlightBody}
        </div>
        <KeyHints />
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
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2 pt-1 pb-3">{body}</div>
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
          <ConnectionWords connection={connection} />
        </output>
      )}
      {/* Connection problems appear above. The footer keeps Settings, activity and the installed version. */}
      <footer className="flex shrink-0 flex-col gap-1 px-2 pb-2">
        <div className="fade-rule mx-1 mb-1" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1 pointer-coarse:gap-2">
          <SettingsButton actions={actions} />
          <UsageButton side="top" onAddPrices={() => actions.onSettings('token-prices')} />
          <span className="flex-1" />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </nav>
  );
});
