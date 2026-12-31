import { MessagesSquare } from 'lucide-react';
import { cloneElement, memo, useContext, useMemo, useState, type PointerEvent } from 'react';
import { usePage } from '../../lib/page';
import { PaneContext } from '../../lib/shownPane';
import { filteredProject, groupTasks, sidebarTasks, threadActivity, threadTree } from '../../lib/tasks';
import { TaskList } from '../taskActions';
import { Button } from '../ui/button';
import { SearchInput } from '../ui/input';
import { useWindows } from '../ui/late';
import { UsageButton } from '../UsageButton';
import { ConnectionMark } from './connection';
import {
  CanSettleButton,
  NeedsYouButton,
  NewTaskButton,
  SearchButton,
  SettingsButton,
  type WorkspaceActions,
} from './controls';
import { NO_DOING, ThreadRows, useThreadSections } from './threadRows';
import { SidebarToggle } from './toggle';
import { WorkingButton } from './working';

/** Use the same rows as the sidebar. Only build the list while the popover is open. */
function RailThreads() {
  const { projects, sessions, openTask } = useContext(TaskList);
  // In Routines the rail marks no thread.
  const { routinesFor } = useContext(PaneContext);
  const selectedId = usePage((s) => (routinesFor ? null : s.selectedId)) ?? undefined;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // The popover opens under the pointer, so its code has to be there when the pointer comes.
  const [near, setNear] = useState(false);
  const windows = useWindows(near || open, () => {
    setNear(false);
    setOpen(false);
  });
  const { projectOf, working } = useMemo(() => threadActivity(projects, sessions), [projects, sessions]);
  const doing = usePage((s) => (open ? s.doing : NO_DOING));
  const customModels = usePage((s) => s.settings.custom_models);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  // This list keeps the settled Threads as rows, and a settled child stands alone.
  const cards = useMemo(() => (query ? undefined : { closed: (id: string) => !!closed[id] }), [query, closed]);
  const tree = useMemo(() => {
    if (!open) return { pinned: [], others: [] };
    const { active, settled, archived } = groupTasks(sidebarTasks(projects, sessions, null, query));
    const running = new Set(working);
    active.sort((a, b) => Number(running.has(b)) - Number(running.has(a)));
    return threadTree(
      [...active, ...settled, ...archived],
      query ? sessions.filter((s) => projectOf.has(s.project_id)) : undefined,
    );
  }, [open, projects, sessions, query, working, projectOf]);
  const sections = useThreadSections({ sections: tree, projectOf, doing, customModels, current: selectedId, cards });
  const button = (
    <Button size="icon" aria-label="All threads" tone="neutral">
      <MessagesSquare />
    </Button>
  );
  if (!windows)
    return cloneElement(button, {
      'aria-haspopup': 'dialog',
      'aria-expanded': false,
      onPointerEnter: (e: PointerEvent) => e.pointerType === 'mouse' && setNear(true),
      onClick: () => setOpen(true),
    });
  return (
    <windows.Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      openOnHover
      openDelay={180}
      closeDelay={220}
      side="right"
      title="All threads"
      className="w-88"
      trigger={button}
    >
      <div className="flex flex-col gap-2">
        <SearchInput
          label="Filter threads"
          placeholder="Filter by thread or project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="shrink-0"
        />
        <ThreadRows
          label="All threads"
          fits
          className="-mx-2 max-h-[min(60dvh,36rem)]"
          sections={sections}
          projectOf={projectOf}
          customModels={customModels}
          current={selectedId}
          empty={query ? 'No matching threads.' : 'No threads yet.'}
          onFold={(id, next) => setClosed((old) => ({ ...old, [id]: !next }))}
          onOpen={(id) => {
            setOpen(false);
            setQuery('');
            openTask(id);
          }}
        />
      </div>
    </windows.Popover>
  );
}

/** Desktop navigation when the sidebar is collapsed. */
export const SidebarRail = memo(function SidebarRail({ actions }: Readonly<{ actions: WorkspaceActions }>) {
  const chosen = usePage((s) => filteredProject(s.projects, actions.filter));
  const anyProject = usePage((s) => s.projects.length > 0);
  const { connection } = useContext(PaneContext);
  // With the edge of the frame around it, the logo and Settings stay at the height that they have in the open sidebar.
  return (
    <nav
      aria-label="Sidebar"
      className="flex h-full w-rail-collapsed flex-col items-center gap-3 overflow-y-auto bg-rail pb-0.5 text-body pointer-coarse:gap-4"
    >
      <div className="flex shrink-0 flex-col items-center gap-[inherit]">
        <SidebarToggle
          id="sidebar-show"
          open={false}
          onToggle={actions.onToggleSidebar}
          side="right"
          onSuggestSettle={actions.onSuggestSettle}
        />
        <NewTaskButton actions={actions} side="right" />
        <SearchButton actions={actions} project={chosen} rail />
        {anyProject && <NeedsYouButton actions={actions} />}
        {anyProject && <RailThreads />}
        <CanSettleButton rail />
      </div>
      <div className="mt-auto flex shrink-0 flex-col items-center gap-[inherit]">
        <ConnectionMark connection={connection} side="right" />
        <WorkingButton />
        <UsageButton
          variant="rail"
          onAddPrices={() => actions.onSettings({ page: 'models', setting: 'token-prices' })}
        />
        <SettingsButton actions={actions} side="right" />
      </div>
    </nav>
  );
});
