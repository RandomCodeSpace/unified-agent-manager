// What every part of the page can read: the catalogs and settings, the threads, and what can be done with a thread.
import { useMemo, type ReactNode } from 'react';
import { lostConnection, usePage, useStore } from '../../lib/page';
import type { useCatalog } from '../../lib/useMeta';
import { AppProvider, type AppContextValue } from '../common/primitives';
import { ModelCallsContext } from '../ModelPhase';
import { TaskActionsContext, TaskList, type TaskActions, type TaskListValue } from '../taskActions';

export function PageContexts({
  catalog: { meta, metaError, refreshMeta, onCodeLost },
  narrow,
  openUsage,
  openAccount,
  openModels,
  filter,
  openTask,
  taskActions,
  children,
}: Readonly<
  {
    catalog: ReturnType<typeof useCatalog>;
    taskActions: TaskActions;
    children: ReactNode;
  } & Pick<AppContextValue, 'narrow' | 'openUsage' | 'openAccount' | 'openModels'> &
    Pick<TaskListValue, 'filter' | 'openTask'>
>) {
  const { dispatch } = useStore();
  const loaded = usePage((s) => s.loaded);
  const settings = usePage((s) => s.settings);
  const usage = usePage((s) => s.usage);
  const modelCalls = usePage((s) => s.modelCalls);
  const sessions = usePage((s) => s.sessions);
  const projects = usePage((s) => s.projects);
  const lost = usePage(lostConnection);
  const app = useMemo(
    () => ({ meta, metaError, loaded, dispatch, narrow, settings, refreshMeta, openUsage, openAccount, openModels }),
    [meta, metaError, loaded, dispatch, narrow, settings, refreshMeta, openUsage, openAccount, openModels],
  );
  const taskList = useMemo(() => ({ sessions, projects, filter, openTask }), [sessions, projects, filter, openTask]);
  return (
    <AppProvider value={app} usage={usage} connection={lost ?? 'connected'} onCodeLost={onCodeLost}>
      <ModelCallsContext value={modelCalls}>
        <TaskList value={taskList}>
          <TaskActionsContext value={taskActions}>{children}</TaskActionsContext>
        </TaskList>
      </ModelCallsContext>
    </AppProvider>
  );
}
