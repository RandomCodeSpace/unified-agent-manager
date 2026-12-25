import { CheckCheck, ChevronRight, Inbox, Plus, Search, Settings as SettingsIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { readOnly, taskName, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { accountProblem, cliProblem } from '../../lib/health';
import { MOTION_NOTICE, motionNoticeDue } from '../../lib/motion';
import { BUILD_VERSION, shortVersion } from '../../lib/update';
import { diskLowText } from '../../lib/worktrees';
import { Dot } from '../common/status';
import { useApp } from '../common/primitives';
import type { SettingsPage } from '../SettingsNav';
import { useTaskActions } from '../taskActions';
import { Button, iconBadgeClass, rowClass } from '../ui/button';
import { Popover } from '../ui/popover';
import { Tip } from '../ui/tooltip';
import { uamText } from '../ui/uam';
import { restartNotice } from '../../lib/restart';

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
  /** Opens Settings, or with a target on that page: Token costs' prices, or a page at one of its settings. */
  onSettings: (target?: 'token-prices' | { page: SettingsPage; setting?: string }) => void;
  /** Starts the settle check of every finished Thread not checked yet and resolves to how many it checks; rejects once the failure is shown. From the logo's right-click menu. */
  onSuggestSettle?: () => Promise<number>;
}

export type TipSide = 'top' | 'right';

export function NewTaskButton({
  actions,
  id,
  side,
}: Readonly<{ actions: WorkspaceActions; id?: string; side?: TipSide }>) {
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

/**
 * How many finished Threads can settle, and the list to settle them from. In the sidebar it is a line above Settled,
 * where they go; the collapsed rail has room for its icon and the count alone.
 */
export function CanSettleButton({ sessions, rail }: Readonly<{ sessions: SessionSummary[]; rail?: boolean }>) {
  const a = useTaskActions();
  const ready = sessions.filter((s) => (s.stage ?? 'active') === 'active' && !!s.settle_suggestion && !readOnly(s));
  if (ready.length === 0) return null;
  const label = `${ready.length} can settle`;
  return (
    <Popover.Root>
      {rail ? (
        <Tip label={label} side="right">
          <Popover.Trigger render={<Button size="icon" aria-label={label} className="text-positive" />}>
            <CheckCheck />
            <span
              aria-hidden="true"
              className={cn(iconBadgeClass, '-top-2.5 rounded-[4px] bg-positive text-on-positive')}
            >
              {ready.length}
            </span>
          </Popover.Trigger>
        </Tip>
      ) : (
        <Popover.Trigger
          className={cn(
            rowClass,
            'mt-1 h-7 shrink-0 py-0 text-caption text-positive hover:text-positive focus-visible:-outline-offset-2 pointer-coarse:h-11',
          )}
        >
          <CheckCheck aria-hidden="true" className="size-3.5" />
          {label}
          <ChevronRight aria-hidden="true" className="ml-auto size-3.5 text-faint" />
        </Popover.Trigger>
      )}
      <Popover.Content
        side={rail ? 'right' : 'top'}
        sideOffset={rail ? 8 : 4}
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

export function SearchButton({
  actions,
  project,
  rail = false,
}: Readonly<{ actions: WorkspaceActions; project?: Project | null; rail?: boolean }>) {
  const label = project ? `Search in ${project.name}` : 'Search projects, threads, conversations and settings';
  // Beside the icon stands the project's name, which the button's name then holds.
  const named = rail ? undefined : project?.name;
  return (
    <Tip label={label} side={rail ? 'right' : undefined}>
      <Button
        size={rail ? 'icon' : 'sm'}
        variant={rail ? 'ghost' : 'secondary'}
        aria-label={named ? `Search threads in ${named}` : 'Search threads'}
        aria-description={named ? undefined : label}
        aria-haspopup="dialog"
        className={cn(
          'text-muted',
          !rail && 'mx-1.5 h-8 min-w-0 flex-1 justify-start px-2',
          project && 'bg-tint-selected text-ink',
        )}
        onClick={() => actions.onSearchChange(true)}
      >
        <Search />
        {!rail && <span className="truncate">{named ?? 'Search'}</span>}
      </Button>
    </Tip>
  );
}

/** The header and collapsed rail open Home without changing the sidebar width. */
export function NeedsYouButton({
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

export function SettingsButton({ actions, side }: Readonly<{ actions: WorkspaceActions; side?: TipSide }>) {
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

/** "v0.7.1-161-g228dbee0" reads as "v0.7.1+161"; the tip keeps the whole build. Release versions read as they are. */
export function VersionMeta({ version }: Readonly<{ version: string }>) {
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
      <span data-version className="ml-auto min-w-0 truncate text-meta text-muted tabular-nums">
        {short}
      </span>
    </Tip>
  );
}
