// The list of all threads beside the rail. Its button (rail.tsx) is on the first load, and this comes with the windows.
import { Popover } from '@nodaic/ui';
import { useContext, useMemo, useState, type ReactElement } from 'react';
import { usePage } from '../../lib/page';
import { PaneContext } from '../../lib/shownPane';
import { groupTasks, sidebarTasks, threadActivity, threadTree } from '../../lib/tasks';
import { TaskList } from '../taskActions';
import { SearchInput } from '../ui/input';
import { NO_DOING, ThreadRows, useThreadSections } from './threadRows';

/** Use the same rows as the sidebar. Only build the list while the popover is open. */
export function RailList({
  open,
  onOpenChange: setOpen,
  button,
}: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; button: ReactElement }>) {
  const { projects, sessions, openTask } = useContext(TaskList);
  // In Routines, Usage and on the page of a project the rail marks no thread.
  const { openPage } = useContext(PaneContext);
  const marks = !openPage || openPage === 'settings';
  const selectedId = usePage((s) => (marks ? s.selectedId : null)) ?? undefined;
  const [query, setQuery] = useState('');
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
  return (
    <Popover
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
    </Popover>
  );
}
