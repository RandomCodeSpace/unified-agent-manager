import { MessagesSquare } from 'lucide-react';
import { useContext, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { filteredProject, groupTasks, sidebarTasks, threadTree, type ThreadActivity } from '../../lib/tasks';
import type { Connection } from '../../state';
import { unclearBadges } from '../common/status';
import { TaskList } from '../taskActions';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Popover } from '../ui/popover';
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
import { TaskRowContent, threadRowClass } from './rowContent';
import { SidebarToggle } from './toggle';
import { WorkingButton } from './working';
import { ThreadLists } from './tree';

/** This list keeps the settled Threads as rows, and a settled child stands alone. */
const NO_SETTLED: ReadonlyMap<string, number> = new Map();

type RailSelection = Readonly<{ selectedId: string | null; activity: ThreadActivity }>;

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
        {/* As wide as the popover, so the edge of a card shows. */}
        <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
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
                    settled: NO_SETTLED,
                  }
            }
            render={(s, line) => (
              <button
                type="button"
                aria-current={s.id === selectedId || undefined}
                className={cn(
                  threadRowClass(line),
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
                  line={line}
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
          open={false}
          onToggle={actions.onToggleSidebar}
          side="right"
          onSuggestSettle={actions.onSuggestSettle}
        />
        <NewTaskButton actions={actions} side="right" />
        <SearchButton actions={actions} project={filteredProject(projects, actions.filter)} rail />
        {anyProject && <NeedsYouButton count={count} actions={actions} rail />}
        {anyProject && <RailThreads selectedId={selectedId} activity={activity} />}
        <CanSettleButton sessions={sessions} rail />
      </div>
      <div className="mt-auto flex shrink-0 flex-col items-center gap-[inherit]">
        <ConnectionMark connection={connection} side="right" />
        <WorkingButton activity={activity} rail />
        <UsageButton variant="rail" onAddPrices={() => actions.onSettings('token-prices')} />
        <SettingsButton actions={actions} side="right" />
      </div>
    </nav>
  );
}
