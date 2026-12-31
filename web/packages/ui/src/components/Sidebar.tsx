import { Note, RowArea, Separator, flash } from '@nodaic/ui';
import { FolderPlus } from 'lucide-react';
import {
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import type { CustomModel, Project } from '../api';
import { cn } from '../lib/cn';
import { usePage } from '../lib/page';
import { PaneContext } from '../lib/shownPane';
import { filteredProject, settledChildren, sidebarTasks, threadTree } from '../lib/tasks';
import { BAR_ROW, Dot, unclearBadges } from './common/status';
import { Skeleton, useMinuteTick } from './common/primitives';
import { CONNECTION_TEXT, CONNECTION_TONE, ConnectionWords } from './sidebar/connection';
import {
  CanSettleButton,
  NeedsYouButton,
  NewTaskButton,
  SearchButton,
  SettingsButton,
  VersionMeta,
  type WorkspaceActions,
} from './sidebar/controls';
import { useSidebarGroups, type ListRow } from './sidebar/order';
import { LostRow, TaskRow } from './sidebar/row';
import type { RowLine } from './sidebar/rowContent';
import type { SearchDialog as Search } from './sidebar/search';
import { Shelf, SHELF_ID } from './sidebar/shelf';
import { SidebarToggle } from './sidebar/toggle';
import { ThreadLists, type CardFold, type RenderRow } from './sidebar/tree';
import { Button } from './ui/button';
import { WorkingButton } from './sidebar/working';
import { UsageButton } from './UsageButton';
import { VisualBoundary } from './VisualBoundary';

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

/** How many rows the list mounts at first and then per frame: a little more than a desktop sidebar shows. */
const ROW_BATCH = 24;

/** One Thread's row. Another choice draws again only the row that was chosen and the one that is. */
const ListedRow = memo(function ListedRow(
  row: Readonly<Omit<ComponentProps<typeof TaskRow>, 'selected' | 'unread' | 'providerIcons'>>,
) {
  const { id, unread } = row.session;
  const selected = usePage((s) => s.selectedId === id);
  const providerIcons = usePage((s) => !!s.settings.provider_icons);
  return (
    <VisualBoundary resetKey={row.session} fallback={<LostRow id={id} />}>
      <TaskRow {...row} selected={selected} unread={!!unread} providerIcons={providerIcons} />
    </VisualBoundary>
  );
});

const SidebarHead = memo(function SidebarHead({
  actions,
  chosen,
}: Readonly<{ actions: WorkspaceActions; chosen: Project | null }>) {
  const inUse = usePage((s) => s.loaded && (s.sessions.length > 0 || s.projects.some((p) => !p.scratch)));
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
        {inUse && <NeedsYouButton actions={actions} />}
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
      {/* Connection problems appear above. The footer keeps Settings, Usage, the Threads at work and the installed version. */}
      <footer className="@container/foot flex shrink-0 flex-col gap-1 px-2 pb-2">
        <Separator strong className="mx-1 mb-1" />
        <div className="flex min-w-0 items-center gap-0.5 pointer-coarse:gap-2">
          <SettingsButton actions={actions} />
          <UsageButton side="top" onAddPrices={() => actions.onSettings('token-prices')} />
          <WorkingButton />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </>
  );
});

/**
 * The Threads beside the main pane: the header's controls, the list with Settled under it, and the footer. Its parts are
 * in `sidebar/`; what is open, focused and mounted is kept here. On a phone app/PageFrame.tsx shows it in the drawer.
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
  /** Settings' custom models, one array while they are unchanged so the memoized rows keep their props. */
  customModels: readonly CustomModel[];
}) {
  // False until the first snapshot: the list is a skeleton, never "No projects yet".
  const loaded = usePage((s) => s.loaded);
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  // The selected Thread stays in place behind the Settings dialog.
  const selectedKey = usePage((s) => s.selectedId);
  const projectOf = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const minute = useMinuteTick();
  const [shelves, setShelves] = useState<Record<string, boolean>>(readShelves);
  const list = useRef<HTMLDivElement>(null);
  const chosen = filteredProject(projects, actions.filter);
  const rows = useMemo(
    () =>
      sidebarTasks(projects, sessions, actions.filter, '').map((task) => ({
        key: task.id,
        task,
        project: projectOf.get(task.project_id)!,
      })),
    [projects, sessions, actions.filter, projectOf],
  );
  const { active, settled } = useSidebarGroups(rows, list);
  const unclear = useMemo(() => unclearBadges(active.map((row) => row.project)), [active]);
  const context = useMemo(() => sessions.filter((s) => projectOf.has(s.project_id)), [sessions, projectOf]);
  // Of the Threads this Project filter lists, as the cards' other children are.
  const settledKids = useMemo(() => settledChildren(settled.map((row) => row.task)), [settled]);
  const sections = useMemo(
    () =>
      threadTree(
        active.map((row) => row.task),
        chosen ? context : undefined,
      ),
    [active, chosen, context],
  );
  const shelfScope = chosen ? chosen.id : 'all';
  const closedKey = (id: string) => `${shelfScope}:closed:${id}`;
  const closed = useCallback((id: string) => !!shelves[`${shelfScope}:closed:${id}`], [shelves, shelfScope]);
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
    const header = moved && list.current?.querySelector(`#${SHELF_ID}`)?.parentElement;
    if (header) flash(header);
  }, [active, settled, settledOpen]);
  // The list first mounts the rows that fill it, then a batch per frame while it is on screen: each
  // row's menu and tip set themselves up as it mounts, and the whole list at once is a long task (a phone, a cold
  // open beside a long Thread). Rows
  // mounted in the closed drawer would all be styled and laid out at once when it first opens. Mounted rows stay.
  const listShown = actions.sidebarOpen;
  const [mountedRows, setMountedRows] = useState(ROW_BATCH);
  const moreRows = listed.length > mountedRows;
  useEffect(() => {
    if (!moreRows || !listShown) return;
    const frame = requestAnimationFrame(() => startTransition(() => setMountedRows((n) => n + ROW_BATCH)));
    return () => cancelAnimationFrame(frame);
  }, [moreRows, mountedRows, listShown]);
  const anyProject = projects.length > 0;
  const renderRow = useCallback(
    (r: ListRow, compact = false, { place, foreign, group }: RowLine = { place: 'list' }, fold?: CardFold) => (
      <ListedRow
        key={r.key}
        project={r.project}
        session={r.task}
        named={unclear.has(r.project.id)}
        minute={minute}
        compact={compact}
        place={place}
        foreign={foreign}
        parts={group?.parts}
        waiting={group?.waiting}
        closed={group?.closed}
        holdsSelected={fold?.holdsSelected}
        onFold={fold?.onFold}
        customModels={customModels}
      />
    ),
    [unclear, minute, customModels],
  );
  const renderThread: RenderRow = useCallback(
    (task, line, fold) =>
      renderRow({ key: task.id, task, project: projectOf.get(task.project_id)! }, false, line, fold),
    [renderRow, projectOf],
  );
  const toggleShelf = useCallback((key: string) => setShelves((s) => flipped(s, key)), []);
  const toggleSettled = useCallback(() => toggleShelf(`${shelfScope}:settled`), [toggleShelf, shelfScope]);
  const flipSettledAll = useCallback(() => setSettledAll((v) => !v), []);
  const toggleCard = useCallback(
    (id: string) => setShelves((s) => flipped(s, `${shelfScope}:closed:${id}`)),
    [shelfScope],
  );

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
  // the list mounts it.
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

  const fold = useMemo(() => ({ closed, toggle: toggleCard, settled: settledKids }), [closed, toggleCard, settledKids]);
  // The names of the rows, as text: the same set while they are the same.
  const first = moreRows ? listed.slice(0, mountedRows).join(' ') : undefined;
  const mounted = useMemo(() => (first === undefined ? undefined : new Set(first.split(' '))), [first]);
  const settledKey = settled.some((row) => row.key === selectedKey) ? selectedKey : null;

  // The list: a skeleton before the first snapshot, the invitation without a Project, or the Tasks with Settled under them.
  let body: ReactNode;
  let shelvesBody: ReactNode = null;
  if (!loaded) {
    body = <Skeleton label="Loading threads…" rows={8} size="row" className="gap-px" />;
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
          mounted={mounted}
          // Of use only in a closed card, which then says that it holds the Thread.
          selectedId={selectedRow === selectedKey ? null : selectedKey}
          fold={fold}
          render={renderThread}
        />
        {active.length === 0 && <p className="px-2 py-3 text-caption text-muted">No active threads.</p>}
      </>
    );
    // Settled sits at the foot, outside the Task list's scroller, so opening it never pushes the Tasks off screen.
    shelvesBody = (
      <div className="flex shrink-0 flex-col px-2">
        <CanSettleButton />
        <Shelf
          label="Settled"
          rows={settled}
          selectedKey={settledKey}
          open={settledOpen}
          onToggle={toggleSettled}
          render={renderRow}
          all={settledAll}
          onAll={flipSettledAll}
        />
      </div>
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
          context={context}
          actions={actions}
          chosen={chosen}
          renderThread={renderThread}
        />
      )}
      {/* One tab stop for the Threads and the shelf below them. */}
      <RowArea ref={list} className="@container/threads flex min-h-0 flex-1 flex-col" aria-busy={!loaded || undefined}>
        {/* The sidebar's own background again: the browser scrolls only an opaque pane without drawing the page anew. All its
            rows are painted: one skipped while out of view comes in empty where the page's thread is slow (css.test.ts). */}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-rail px-2 pt-1 pb-3">
          {body}
        </div>
        {shelvesBody}
      </RowArea>
      <SidebarFoot actions={actions} version={version} />
    </nav>
  );
});
