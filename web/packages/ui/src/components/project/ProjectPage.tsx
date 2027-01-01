// Add project or Edit project, with what the app holds of it and does with it.
import { useCallback, type ReactNode } from 'react';
import { usePage, useStore } from '../../lib/page';
import { tasksOf } from '../../lib/tasks';
import { ADD_PROJECT } from '../../lib/useHashRoute';
import { forgetProject, type ThreadMemory } from '../../lib/useThreadMemory';
import type { ViewOpeners } from '../../lib/useViewOpeners';
import type { WorkspaceActions } from '../sidebar/controls';
import { AddProject } from './AddProject';
import { EditProject } from './EditProject';

export interface ProjectWays {
  openers: ViewOpeners;
  memory: ThreadMemory;
  actions: WorkspaceActions;
  leading: ReactNode;
  onNotice: (notice: string) => void;
}

export function ProjectPage({
  id,
  onTyped,
  openers: { closeView, showRoutines },
  memory,
  actions: { onHome, onFilter, sidebarOpen, onToggleSidebar },
  leading,
  onNotice,
}: Readonly<ProjectWays & { id: string; onTyped: (id: string, typed: boolean) => void }>) {
  const { dispatch } = useStore();
  const project = usePage((s) => s.projects.find((p) => p.id === id));
  const sessions = usePage((s) => s.sessions);
  const typed = useCallback((on: boolean) => onTyped(id, on), [id, onTyped]);
  if (id === ADD_PROJECT)
    return (
      <AddProject
        leading={leading}
        onAdded={(p) => {
          onTyped(id, false);
          dispatch({ type: 'upsert_project', project: p });
          onHome();
        }}
        // The folder is a Project already.
        onExisting={(existing) => {
          onTyped(id, false);
          onFilter(existing);
          onHome();
        }}
        onClose={closeView}
        onTyped={typed}
      />
    );
  if (!project) return null;
  return (
    <EditProject
      project={project}
      threads={tasksOf(sessions, id)}
      leading={leading}
      onUpdated={(p) => dispatch({ type: 'upsert_project', project: p })}
      onRemoved={() => {
        closeView();
        forgetProject(memory, id);
        dispatch({ type: 'remove_project', id });
      }}
      onClose={closeView}
      onRoutines={() => showRoutines(id)}
      onShowThreads={() => {
        onFilter(id);
        if (!sidebarOpen) onToggleSidebar();
      }}
      onNotice={onNotice}
      onTyped={typed}
    />
  );
}
