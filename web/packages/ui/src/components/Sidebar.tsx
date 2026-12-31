import { Dot as Point, Note, Separator, type RowsControl } from '@nodaic/ui';
import { FolderPlus } from 'lucide-react';
import {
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
import { readOnly, type CustomModel, type Project } from '../api';
import { cn } from '../lib/cn';
import { usePage } from '../lib/page';
import { plural } from '../lib/plural';
import { PaneContext } from '../lib/shownPane';
import {
  filteredProject,
  groupTasks,
  isWorkingThread,
  needsYouCount,
  needsYouNow,
  settledChildren,
  sidebarTasks,
  threadTree,
} from '../lib/tasks';
import { BAR_ROW, Dot } from './common/status';
import { Skeleton } from './common/primitives';
import { CONNECTION_TEXT, CONNECTION_TONE, ConnectionWords } from './sidebar/connection';
import {
  CanSettleButton,
  NewTaskButton,
  SearchButton,
  SettingsButton,
  VersionMeta,
  type WorkspaceActions,
} from './sidebar/controls';
import type { SearchDialog as Search } from './sidebar/search';
import { Shelf } from './sidebar/shelf';
import { NO_DOING, ThreadRows, useThreadSections } from './sidebar/threadRows';
import { SidebarToggle } from './sidebar/toggle';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { UsageButton } from './UsageButton';

const SHELVES_KEY = 'uam.shelves';

function readShelves(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(SHELVES_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** The shelves and cards with this one changed; only the ones not in their first state are kept. */
function flipped(shelves: Record<string, boolean>, key: string): Record<string, boolean> {
  const next = { ...shelves };
  if (shelves[key]) delete next[key];
  else next[key] = true;
  return next;
}

const SidebarHead = memo(function SidebarHead({
  actions,
  chosen,
}: Readonly<{ actions: WorkspaceActions; chosen: Project | null }>) {
  return (
    // Flat on the rail, in the same 44px row and 36px box as the Thread header's bar (common BAR_ROW), so the two top rows line up.
    <header className={cn(BAR_ROW, '@container max-sm:h-auto max-sm:py-1')}>
      <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 pr-1 pl-1.5 @max-[19rem]:gap-0 @max-[19rem]:px-0 @max-[16rem]:[&_button.size-7]:w-6 max-sm:h-auto max-sm:flex-wrap max-sm:py-1 pointer-coarse:gap-x-3">
        <SidebarToggle
          id="sidebar-hide"
          inHeader
          open
          onToggle={actions.onToggleSidebar}
          onSuggestSettle={actions.onSuggestSettle}
        />
        <SearchButton actions={actions} project={chosen} />
        <div className="ml-1 flex shrink-0 items-center">
          <NewTaskButton actions={actions} id="new-task" />
        </div>
      </div>
    </header>
  );
});

const SidebarFoot = memo(function SidebarFoot({
  actions,
  version,
}: Readonly<{ actions: WorkspaceActions; version: string | undefined }>) {
  const { connection } = useContext(PaneContext);
  return (
    <>
      {/* Only in the narrow layout's drawer, which covers the main pane's banner; side by side, that banner says it once. */}
      {connection !== 'connected' && (
        <Note
          role="status"
          tone={connection === 'offline' ? 'danger' : 'warning'}
          className="mx-2 mb-2 shrink-0 min-[960px]:hidden"
        >
          <span className="flex items-start gap-2">
            <Dot tone={CONNECTION_TONE[connection]} className="mt-1.5" />
            <ConnectionWords connection={connection} />
          </span>
        </Note>
      )}
      {/* Connection problems appear above. The footer keeps Settings, Usage and the installed version. */}
      <footer className="@container/foot flex shrink-0 flex-col gap-1 px-2 pb-2">
        <Separator strong className="mx-1 mb-1" />
        <div className="flex min-w-0 items-center gap-0.5 pointer-coarse:gap-2">
          <SettingsButton actions={actions} />
          <UsageButton side="top" onAddPrices={() => actions.onSettings({ page: 'models', setting: 'token-prices' })} />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </>
  );
});

/** Which threads the list shows: all of them, or only the ones that need the owner or that work. */
type Only = 'you' | 'work' | null;

/** A line above the list that counts the threads that need the owner and that work; a press on one shows only these. */
const Tally = memo(function Tally({
  only,
  onOnly,
  onHome,
}: Readonly<{ only: Only; onOnly: (only: Only) => void; onHome: () => void }>) {
  const you = usePage((s) => needsYouCount(s.sessions));
  const work = usePage((s) => s.sessions.filter((one) => !readOnly(one) && isWorkingThread(one)).length);
  const own = usePage((s) => s.modelCalls?.background ?? 0);
  // The last one is gone: the list shows all threads again.
  const over = !!only && !{ you, work }[only];
  useEffect(() => {
    if (over) onOnly(null);
  }, [over, onOnly]);
  if (!you && !work) return null;
  const part = (which: 'you' | 'work', n: number, words: string, tip?: string) =>
    n > 0 && (
      <Tip
        label={
          tip ??
          (only === which ? 'Show all threads' : `Show only the threads that ${which === 'you' ? 'need you' : 'work'}`)
        }
      >
        <Button
          size="xs"
          tone="neutral"
          aria-pressed={only === which}
          onClick={() => onOnly(only === which ? null : which)}
        >
          <Point tone={which === 'you' ? 'attention' : 'work'} />
          <span>
            <strong className="text-ink tabular-nums">{n}</strong> {words}
          </span>
        </Button>
      </Tip>
    );
  return (
    <div
      role="group"
      aria-label="Show only"
      className="flex shrink-0 items-center gap-1 px-2 pb-1 pointer-coarse:h-11 pointer-coarse:pb-0"
    >
      {part('you', you, you === 1 ? 'needs you' : 'need you')}
      {part(
        'work',
        work,
        'working',
        own > 0 ? `${work} working, and ${plural(own, 'call')} of Background AI` : undefined,
      )}
      {only === 'you' && (
        <Button size="xs" className="ml-auto" onClick={onHome}>
          Overview
        </Button>
      )}
    </div>
  );
});

/**
 * The Threads beside the main pane: the header's controls, the list with Settled under it, and the footer. What is open
 * and what the list shows is kept here; the list itself is Nodaic's `Rows` (sidebar/threadRows.tsx). On a phone
 * app/PageFrame.tsx shows it in the drawer.
 */
export const Sidebar = memo(function Sidebar({
  actions,
  version,
  SearchDialog,
  customModels,
}: {
  actions: WorkspaceActions;
  version?: string;
  /** The search dialog's code, once the page has it (behindHome.ts); a press on Search asks for it at once. */
  SearchDialog?: typeof Search;
  /** Settings' custom models. */
  customModels: readonly CustomModel[];
}) {
  // False until the first snapshot: the list is a skeleton, never "No projects yet".
  const loaded = usePage((s) => s.loaded);
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  // A closed drawer has no use for what the threads do now.
  const listShown = actions.sidebarOpen;
  const doing = usePage((s) => (listShown ? s.doing : NO_DOING));
  // The selected Thread stays in place behind the Settings dialog.
  const current = usePage((s) => s.selectedId) ?? undefined;
  const projectOf = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const [shelves, setShelves] = useState<Record<string, boolean>>(readShelves);
  const [only, setOnly] = useState<Only>(null);
  const chosen = filteredProject(projects, actions.filter);
  const { active, settled } = useMemo(
    () => groupTasks(sidebarTasks(projects, sessions, actions.filter, '')),
    [projects, sessions, actions.filter],
  );
  const context = useMemo(() => sessions.filter((s) => projectOf.has(s.project_id)), [sessions, projectOf]);
  // Of the Threads this Project filter lists, as the cards' other children are.
  const settledKids = useMemo(() => settledChildren(settled), [settled]);
  const tree = useMemo(() => {
    const shows = only && { you: needsYouNow, work: isWorkingThread }[only];
    return threadTree(shows ? active.filter(shows) : active, chosen || only ? context : undefined);
  }, [active, chosen, context, only]);
  const shelfScope = chosen ? chosen.id : 'all';
  const cards = useMemo(
    () => ({ closed: (id: string) => !!shelves[`${shelfScope}:closed:${id}`], settled: settledKids }),
    [shelves, shelfScope, settledKids],
  );
  const toggleShelf = useCallback((key: string) => setShelves((old) => flipped(old, key)), []);
  const foldCard = useCallback((id: string) => toggleShelf(`${shelfScope}:closed:${id}`), [toggleShelf, shelfScope]);
  const sections = useThreadSections({ sections: tree, projectOf, doing, customModels, current, cards });
  useEffect(() => {
    try {
      localStorage.setItem(SHELVES_KEY, JSON.stringify(shelves));
    } catch {
      /* Kept for this page only. */
    }
  }, [shelves]);

  // A Thread that is chosen from outside opens its card once, without undoing a manual collapse while reading it.
  const parentId = [...tree.pinned, ...tree.others].find(({ children }) => children.some((c) => c.id === current))
    ?.thread.id;
  const reveal = parentId && `${shelfScope}:${parentId}:${current}`;
  const [revealed, setRevealed] = useState<string>();
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (parentId && cards.closed(parentId)) foldCard(parentId);
  }
  // Its row comes into view when the choice changes and when the list comes back on screen.
  const control = useRef<RowsControl>(null);
  useLayoutEffect(() => {
    if (!current || !listShown || !loaded) return;
    // After this change of the page and before its picture.
    queueMicrotask(() => control.current?.goTo(current));
  }, [current, listShown, loaded]);

  // Only the page's first part of the list: a skeleton before the first snapshot, or the invitation without a Project.
  let body: ReactNode;
  if (!loaded) {
    body = <Skeleton label="Loading threads…" rows={8} size="row" className="gap-px px-2 pt-1" />;
  } else if (!projects.length) {
    body = (
      <div className="flex flex-col items-start gap-3 px-4 pt-6">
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
        <ThreadRows
          label="Unsettled threads"
          className="min-h-0 flex-1"
          sections={sections}
          projectOf={projectOf}
          customModels={customModels}
          current={current}
          control={control}
          onFold={foldCard}
          memory="threads"
          empty="No active threads."
        />
        {/* Settled sits at the foot, outside the list's scroller, so opening it never pushes the Threads off screen. */}
        <div className="flex shrink-0 flex-col px-2">
          <CanSettleButton />
          <Shelf
            threads={settled}
            projectOf={projectOf}
            current={current}
            open={!!shelves[`${shelfScope}:settled`]}
            onToggle={() => toggleShelf(`${shelfScope}:settled`)}
          />
        </div>
      </>
    );
  }

  return (
    // Isolated, what stands above the list is drawn on the sidebar's background, with letters as sharp as the list's.
    <nav aria-label="Threads" className="isolate flex h-full min-h-0 flex-col bg-rail text-body">
      <SidebarHead actions={actions} chosen={chosen} />
      {SearchDialog && (
        <SearchDialog
          projects={projects}
          sessions={sessions}
          projectOf={projectOf}
          customModels={customModels}
          actions={actions}
          chosen={chosen}
        />
      )}
      {loaded && <Tally only={only} onOnly={setOnly} onHome={actions.onHome} />}
      <div className="flex min-h-0 flex-1 flex-col" aria-busy={!loaded || undefined}>
        {body}
      </div>
      <SidebarFoot actions={actions} version={version} />
    </nav>
  );
});
