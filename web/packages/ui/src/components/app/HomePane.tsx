// Home in the main pane (components/Home.tsx): the threads that need the owner or are ready, with the page's own actions.
import { memo, useContext } from 'react';
import { describeError } from '../../api';
import { useApi } from '../../ApiContext';
import { usePage } from '../../lib/page';
import type { useCatalog } from '../../lib/useMeta';
import { Home } from '../Home';
import type { WorkspaceActions } from '../sidebar/controls';
import { TaskList } from '../taskActions';

export const HomePane = memo(function HomePane({
  catalog: { meta, customModels },
  actions: { onFilter, onAddProject },
  onNewTask,
  onStartScratch,
  onRoutines,
  onSelect,
  onNotice,
}: Readonly<{
  catalog: ReturnType<typeof useCatalog>;
  actions: WorkspaceActions;
  onNewTask: () => void;
  onStartScratch: (projectId: string) => void;
  onRoutines: (projectId: string) => void;
  onSelect: (id: string) => void;
  onNotice: (notice: string) => void;
}>) {
  const api = useApi();
  const { projects, sessions, filter } = useContext(TaskList);
  const nextRuns = usePage((s) => s.nextRuns);
  return (
    <Home
      projects={projects}
      sessions={sessions}
      filter={filter}
      onShowAll={() => onFilter(null)}
      newTaskReady={meta !== null}
      onNewTask={onNewTask}
      onAddProject={onAddProject}
      onStartScratch={onStartScratch}
      nextRuns={nextRuns}
      onRoutines={onRoutines}
      onSelect={onSelect}
      onMarkRead={(ids) =>
        void api.markRead(ids).catch((e: unknown) => onNotice(`Could not mark as read: ${describeError(e)}`))
      }
      customModels={customModels}
    />
  );
});
