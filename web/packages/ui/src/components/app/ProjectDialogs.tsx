// Add project and Edit project: the two dialogs of a project, and what the page does once one is added, changed or removed.
import { memo, Suspense, useCallback, useMemo, useState } from 'react';
import type { Project } from '../../api';
import { lazyAgain } from '../../lib/lazyAgain';
import { usePage, useStore } from '../../lib/page';
import { tasksOf } from '../../lib/tasks';

const AddProjectDialog = lazyAgain(() => import('../Projects').then((m) => ({ default: m.AddProjectDialog })));
const EditProjectDialog = lazyAgain(() => import('../Projects').then((m) => ({ default: m.EditProjectDialog })));

type ProjectDialog = { kind: 'add' } | { kind: 'edit'; project: Project } | null;

export function useProjectDialog(closeSidebar: () => void) {
  const store = useStore();
  const [dialog, setDialog] = useState<ProjectDialog>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // The drawer closes first: a dialog's backdrop sits under the drawer's own layer.
  const openDialog = useCallback(
    (d: Exclude<ProjectDialog, null>) => {
      closeSidebar();
      setDialog(d);
      setDialogOpen(true);
    },
    [closeSidebar],
  );
  const editProject = useCallback(
    (projectId: string) => {
      const project = store.now().projects.find((p) => p.id === projectId);
      if (project) openDialog({ kind: 'edit', project });
    },
    [store, openDialog],
  );
  const projectActions = useMemo(
    () => ({
      onAddProject: () => openDialog({ kind: 'add' }),
      onEditProject: (project: Project) => openDialog({ kind: 'edit', project }),
    }),
    [openDialog],
  );
  return {
    editProject,
    projectActions,
    projectDialog: { dialog, open: dialogOpen, onClose: () => setDialogOpen(false), onClosed: () => setDialog(null) },
  };
}

/** Edit project, as the project and its threads are now. */
function EditProject({
  project,
  onRemoved,
  ...shown
}: Readonly<{
  project: Project;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onRoutines: () => void;
  onRemoved: (id: string) => void;
}>) {
  const { dispatch } = useStore();
  const liveBadge = usePage((s) => s.projects.find((p) => p.id === project.id)?.badge);
  const sessions = usePage((s) => s.sessions);
  return (
    <EditProjectDialog
      {...shown}
      project={project}
      liveBadge={liveBadge}
      tasks={tasksOf(sessions, project.id)}
      onUpdated={(p) => dispatch({ type: 'upsert_project', project: p })}
      onRemoved={(id) => {
        onRemoved(id);
        dispatch({ type: 'remove_project', id });
      }}
    />
  );
}

export const ProjectDialogs = memo(function ProjectDialogs({
  dialog,
  onHome,
  onFilter,
  onRoutines,
  onRemoved,
  ...shown
}: Readonly<{
  dialog: ProjectDialog;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onHome: () => void;
  /** Filters the sidebar and Home to a Project. */
  onFilter: (id: string) => void;
  onRoutines: (id: string) => void;
  onRemoved: (id: string) => void;
}>) {
  const { dispatch } = useStore();
  return (
    <>
      {dialog?.kind === 'add' && (
        <Suspense fallback={null}>
          <AddProjectDialog
            {...shown}
            onAdded={(p) => {
              dispatch({ type: 'upsert_project', project: p });
              onHome();
            }}
            // The folder is a Project already.
            onExisting={(id) => {
              onFilter(id);
              onHome();
            }}
          />
        </Suspense>
      )}
      {dialog?.kind === 'edit' && (
        <Suspense fallback={null}>
          <EditProject
            {...shown}
            project={dialog.project}
            onRoutines={() => onRoutines(dialog.project.id)}
            onRemoved={onRemoved}
          />
        </Suspense>
      )}
    </>
  );
});
