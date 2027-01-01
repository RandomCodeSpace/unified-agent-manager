import { Count } from '@nodaic/ui';
import { CheckCheck, House, Plus, Search, Settings as SettingsIcon } from 'lucide-react';
import { memo, useId, type ReactNode } from 'react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { accountProblem, cliProblem } from '../../lib/health';
import { MOTION_NOTICE, motionNoticeDue } from '../../lib/motion';
import { usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import { canSettle, needsYouCount } from '../../lib/tasks';
import type { Only } from '../../lib/useListView';
import { BUILD_VERSION, shortVersion } from '../../lib/update';
import { diskLowText } from '../../lib/worktrees';
import { Dot } from '../common/status';
import { useApp } from '../common/primitives';
import type { SettingsPlace } from '../../lib/useViewState';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { UamMark } from '../ui/uam';
import { restartNotice } from '../../lib/restart';

/** Project-level navigation and actions. */
export interface WorkspaceActions {
  /** Which threads the list shows. */
  only: Only;
  onOnly: (only: Only) => void;
  /** Opens or closes the search over another view than Home, whose field is always there. */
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
  /** Whether the sidebar is showing, and not only its rail. */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Opens Home, the list of threads in the full width. */
  onHome: () => void;
  settingsOpen: boolean;
  /** Opens Settings, or with a target on that page: Token costs' prices, or a page at one of its settings. */
  onSettings: (at?: SettingsPlace) => void;
  /** Starts the settle check of every finished Thread not checked yet and resolves to how many it checks; rejects once the failure is shown. From the logo's right-click menu. */
  onSuggestSettle?: () => Promise<number>;
}

export type TipSide = 'top' | 'right';

export const NewTaskButton = memo(function NewTaskButton({
  actions,
  id,
  side,
}: Readonly<{ actions: WorkspaceActions; id?: string; side?: TipSide }>) {
  return (
    <Tip
      side={side}
      label={
        <>
          New thread<span className="block text-muted">Alt+N</span>
        </>
      }
    >
      <Button
        id={id}
        variant="ghost"
        size="icon"
        aria-label="New thread"
        aria-keyshortcuts="Alt+N"
        tone="neutral"
        onClick={actions.onNewTask}
      >
        <Plus />
      </Button>
    </Tip>
  );
});

/** How many finished Threads can settle, on the rail; it opens Home with only these. */
export const CanSettleButton = memo(function CanSettleButton({ actions }: Readonly<{ actions: WorkspaceActions }>) {
  const ready = usePage((s) => s.sessions.filter(canSettle).length);
  if (!ready) return null;
  const label = `${ready} can settle`;
  return (
    <Count count={ready} tone="success" label={false}>
      <Tip label={label} side="right">
        <Button size="icon" aria-label={label} tone="success" onClick={() => showOnHome(actions, 'settle')}>
          <CheckCheck />
        </Button>
      </Tip>
    </Count>
  );
});

/** Shows only these threads. Their count has those of all projects, so the list has them too. */
export function showOnly({ onOnly, onFilter }: WorkspaceActions, only: Only) {
  onFilter(null);
  onOnly(only);
}

/** Opens Home with only these threads. */
export function showOnHome(actions: WorkspaceActions, only: Only) {
  showOnly(actions, only);
  actions.onHome();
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
        id={rail ? 'search-rail' : 'search-threads'}
        size={rail ? 'icon' : 'sm'}
        variant={rail ? 'ghost' : 'secondary'}
        aria-label={named ? `Search threads in ${named}` : 'Search threads'}
        aria-description={named ? undefined : label}
        aria-pressed={project ? true : undefined}
        className={cn(!rail && 'mx-1.5 min-w-0 flex-1 justify-start')}
        tone={project ? undefined : 'neutral'}
        onClick={() => actions.onSearchChange(true)}
      >
        <Search />
        {!rail && <span className={cn('truncate', !named && 'font-normal text-muted')}>{named ?? 'Search'}</span>}
      </Button>
    </Tip>
  );
}

/** The number of the threads that need the owner. */
export const useNeedsYou = () => usePage((s) => needsYouCount(s.sessions));

/** Home, on the rail or at the start of a phone's header, with the number of the threads that need the owner. */
export function HomeButton({
  actions,
  phone = false,
}: Readonly<{ actions: Pick<WorkspaceActions, 'onHome'>; phone?: boolean }>) {
  const count = useNeedsYou();
  const home = usePane((pane) => pane.home);
  const need = count === 1 ? '1 needs you' : `${count} need you`;
  return (
    <Count count={count} tone="attention" label={false}>
      <Tip label={count > 0 ? `Home: ${need}` : 'Home'} side={phone ? undefined : 'right'}>
        <Button
          id={phone ? 'home' : undefined}
          size={phone ? 'icon-md' : 'icon'}
          aria-label={count > 0 ? `Home, ${need}` : 'Home'}
          aria-current={home ? 'page' : undefined}
          tone={count > 0 && !phone ? 'attention' : 'neutral'}
          onClick={actions.onHome}
        >
          {phone ? <UamMark className="size-5 text-ink" /> : <House />}
        </Button>
      </Tip>
    </Count>
  );
}

/**
 * An icon with its name in a tip: the rail's and the sidebar footer's. A `notice` (something waiting there) is a
 * dot of `tone` on the icon's corner, its sentence in the tip and the button's description; the name stays the same.
 */
function FooterButton({
  label,
  icon,
  open,
  onClick,
  side,
  notice,
  tone = 'warning',
}: Readonly<{
  label: string;
  icon: ReactNode;
  /** Its page is open. */
  open: boolean;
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
              <span className="block text-muted">{notice}</span>
            </>
          ) : (
            label
          )
        }
        side={side}
      >
        <Button
          id="open-settings"
          size="icon"
          aria-label={label}
          aria-current={open ? 'page' : undefined}
          aria-describedby={notice ? noticeId : undefined}
          tone="neutral"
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
      open={actions.settingsOpen}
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
            <span className="block text-muted">{`${build[2]} ${build[2] === '1' ? 'commit' : 'commits'} after ${build[1]}, build ${build[3]}${build[4] ? ', with local changes' : ''}`}</span>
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
