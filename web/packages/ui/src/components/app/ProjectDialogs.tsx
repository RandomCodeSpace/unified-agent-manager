// Add project and Edit project: the two dialogs of a project, and what the page does once one is added, changed or removed.
import { Suspense, useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import type { Project } from '../../api';
import { tasksOf } from '../../lib/tasks';
import type { Action, State } from '../../state';
import { lazyAgain } from '../../lib/lazyAgain';

const AddProjectDialog = lazyAgain(() => import('../Projects').then((m) => ({ default: m.AddProjectDialog })));
const EditProjectDialog = lazyAgain(() => import('../Projects').then((m) => ({ default: m.EditProjectDialog })));

type ProjectDialog = { kind: 'add' } | { kind: 'edit'; project: Project } | null;

export function useProjectDialog(projects: Project[], setDrawerOpen: Dispatch<SetStateAction<boolean>>) {
  const [dialog, setDialog] = useState<ProjectDialog>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // The drawer closes first: a dialog's backdrop sits under the drawer's own layer.
  const openDialog = useCallback(
    (d: Exclude<ProjectDialog, null>) => {
      setDrawerOpen(false);
      setDialog(d);
      setDialogOpen(true);
    },
    [setDrawerOpen],
  );
  const editProject = useCallback(
    (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (project) openDialog({ kind: 'edit', project });
    },
    [projects, openDialog],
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

export function ProjectDialogs({
  dialog,
  state,
  dispatch,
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
  state: State;
  dispatch: Dispatch<Action>;
  onHome: () => void;
  /** Filters the sidebar and Home to a Project. */
  onFilter: (id: string) => void;
  onRoutines: (id: string) => void;
  onRemoved: (id: string) => void;
}>) {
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
          <EditProjectDialog
            {...shown}
            project={dialog.project}
            liveBadge={state.projects.find((p) => p.id === dialog.project.id)?.badge}
            tasks={tasksOf(state.sessions, dialog.project.id)}
            onRoutines={() => onRoutines(dialog.project.id)}
            onUpdated={(p) => dispatch({ type: 'upsert_project', project: p })}
            onRemoved={(id) => {
              onRemoved(id);
              dispatch({ type: 'remove_project', id });
            }}
          />
        </Suspense>
      )}
    </>
  );
}
