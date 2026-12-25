import { FolderPlus } from 'lucide-react';
import { memo, startTransition, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CustomModel, Project, SessionSummary } from '../api';
import { cn } from '../lib/cn';
import {
  filteredProject,
  needsYouNow,
  settledChildren,
  sidebarTasks,
  threadTree,
  type ThreadActivity,
} from '../lib/tasks';
import type { Connection } from '../state';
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
import { onListKeyDown } from './sidebar/keys';
import { useSidebarGroups, type ListRow } from './sidebar/order';
import { TaskRow } from './sidebar/row';
import type { RowLine } from './sidebar/rowContent';
import type { SearchDialog as Search } from './sidebar/search';
import { Shelf, shelfKeys } from './sidebar/shelf';
import { SidebarToggle } from './sidebar/toggle';
import { ThreadLists, type RenderRow } from './sidebar/tree';
import { Button } from './ui/button';
import { FLASH_MS } from './ui/collapse';
import { WorkingButton } from './sidebar/working';
import { UsageButton } from './UsageButton';

const SHELVES_KEY = 'uam.shelves';

function readShelves(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(SHELVES_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** How many rows a progressive list mounts at first and then per frame: a little more than a desktop sidebar shows. */
const ROW_BATCH = 24;

/**
 * The Threads beside the main pane: the header's controls, the list with Settled under it, and the footer. Its parts are
 * in `sidebar/`; what is open, focused and mounted is kept here. On a phone app/SidebarColumn.tsx shows it in the drawer.
 */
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
  SearchDialog,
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
  /** The search dialog's code, once the page has it (behindHome.ts); a press on Search asks for it at once. */
  SearchDialog?: typeof Search;
  /** Settings' custom models, one array while they are unchanged so the memoized rows keep their props. */
  customModels: readonly CustomModel[];
  /** Settings' Show provider icons on Threads: each row ends its title line with the brands of the models it used. */
  providerIcons?: boolean;
}) {
  const minute = useMinuteTick();
  const [shelves, setShelves] = useState<Record<string, boolean>>(readShelves);
  const list = useRef<HTMLDivElement>(null);
  const chosen = filteredProject(projects, actions.filter);
  const rows = useMemo(
    () =>
      sidebarTasks(projects, sessions, actions.filter, '').map((task) => ({
        key: task.id,
        task,
        project: activity.projectOf.get(task.project_id)!,
      })),
    [projects, sessions, actions.filter, activity.projectOf],
  );
  const { active, settled } = useSidebarGroups(rows, list);
  const unclear = unclearBadges(active.map((row) => row.project));
  const context = useMemo(
    () => sessions.filter((s) => activity.projectOf.has(s.project_id)),
    [sessions, activity.projectOf],
  );
  // Of the Threads this Project filter lists, as the cards' other children are.
  const settledKids = settledChildren(settled.map((row) => row.task));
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
  const flash = useRef<number>(undefined);
  useEffect(() => {
    const moved = !settledOpen && settled.some((r) => wasActive.current.has(r.key));
    wasActive.current = new Set(active.map((r) => r.key));
    const header = moved && list.current?.querySelector<HTMLElement>('[data-nav="shelf:Settled"]');
    if (!header) return;
    window.clearTimeout(flash.current);
    header.classList.add('animate-flash');
    flash.current = window.setTimeout(() => header.classList.remove('animate-flash'), FLASH_MS);
  }, [active, settled, settledOpen]);
  useEffect(() => () => window.clearTimeout(flash.current), []);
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
  const renderRow = (r: ListRow, compact = false, { place, foreign, group }: RowLine = { place: 'list' }) => (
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
      place={place}
      foreign={foreign}
      parts={group?.parts}
      waiting={group?.waiting}
      closed={group?.closed}
      tabStop={r.key === tabStop}
      customModels={customModels}
      providerIcons={providerIcons}
    />
  );
  const renderThread: RenderRow = (task, line) =>
    renderRow({ key: task.id, task, project: activity.projectOf.get(task.project_id)! }, false, line);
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

  // The list: a skeleton before the first snapshot, the invitation without a Project, or the Tasks with Settled under them.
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
          fold={{ closed, toggle: (id) => toggleShelf(closedKey(id)), roving: true, settled: settledKids }}
          render={renderThread}
        />
        {active.length === 0 && <p className="px-2 py-3 text-caption text-muted">No active threads.</p>}
      </>
    );
    // Settled sits at the foot, outside the Task list's scroller, so opening it never pushes the Tasks off screen.
    shelvesBody = (
      <div className="flex shrink-0 flex-col px-2">
        <CanSettleButton sessions={sessions} />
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

  return (
    // Isolated, what stands above the list is drawn on the sidebar's background, with letters as sharp as the list's.
    <nav aria-label="Threads" className="isolate flex h-full min-h-0 flex-col bg-rail text-body">
      {/* Flat on the rail, in the same 44px row and 36px box as the Thread header's bar (common BAR_ROW), so the two top rows line up. */}
      <header className={cn(BAR_ROW, '@container max-sm:h-auto max-sm:py-1')}>
        <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 pr-1 pl-1.5 @max-[19rem]:gap-0 @max-[19rem]:px-0 @max-[16rem]:[&_button.size-7]:w-6 max-sm:h-auto max-sm:flex-wrap max-sm:py-1 pointer-coarse:gap-x-3">
          <SidebarToggle
            id="sidebar-hide"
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
          </div>
        </div>
      </header>
      {SearchDialog && (
        <SearchDialog
          projects={projects}
          sessions={sessions}
          context={context}
          selectedId={selectedId}
          actions={actions}
          chosen={chosen}
          renderThread={renderThread}
        />
      )}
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
        {/* The sidebar's own background again: the browser scrolls only an opaque pane without drawing the page anew. All its
            rows are painted: one skipped while out of view comes in empty where the page's thread is slow (css.test.ts). */}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-rail px-2 pt-1 pb-3">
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
          <ConnectionWords connection={connection} />
        </output>
      )}
      {/* Connection problems appear above. The footer keeps Settings, Usage, the Threads at work and the installed version. */}
      <footer className="@container/foot flex shrink-0 flex-col gap-1 px-2 pb-2">
        <div className="fade-rule mx-1 mb-1" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1 @max-[18.5rem]/foot:gap-0.5 pointer-coarse:gap-2">
          <SettingsButton actions={actions} />
          <UsageButton side="top" onAddPrices={() => actions.onSettings('token-prices')} />
          <WorkingButton activity={activity} />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </nav>
  );
});
