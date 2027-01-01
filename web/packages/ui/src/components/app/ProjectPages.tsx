// Add project and Edit project: two pages over the thread, which stays as it is behind them, and what the app does once
// a project is added, changed or removed.
import { Activity, Suspense, useCallback, useLayoutEffect, useState, type ReactNode } from 'react';
import { lazyAgain } from '../../lib/lazyAgain';
import { usePage, useStore } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import { tasksOf } from '../../lib/tasks';
import { ADD_PROJECT } from '../../lib/useHashRoute';
import { forgetProject, type ThreadMemory } from '../../lib/useThreadMemory';
import type { ViewOpeners } from '../../lib/useViewOpeners';
import type { ViewState } from '../../lib/useViewState';
import { ViewLoading } from '../Panes';
import type { WorkspaceActions } from '../sidebar/controls';
import { Contained } from '../VisualBoundary';

const AddProject = lazyAgain(() => import('../project/AddProject').then((m) => ({ default: m.AddProject })));
const EditProject = lazyAgain(() => import('../project/EditProject').then((m) => ({ default: m.EditProject })));

interface Ways {
  openers: ViewOpeners;
  memory: ThreadMemory;
  actions: WorkspaceActions;
  leading: ReactNode;
  onNotice: (notice: string) => void;
}

/** One page, with what the app holds of it and does with it. */
function Page({
  id,
  onTyped,
  openers: { closeView, showRoutines },
  memory,
  actions: { onHome, onFilter, sidebarOpen, onToggleSidebar },
  leading,
  onNotice,
}: Readonly<Ways & { id: string; onTyped: (id: string, typed: boolean) => void }>) {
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

/** The page that is open, and behind it each one with something written that is not saved: it comes back with that. */
export function ProjectPages({ view: { page, set }, ...ways }: Readonly<Ways & { view: ViewState }>) {
  const shown = usePane((pane) => pane.pageShown);
  // Also the routines of a Project that is gone.
  const lost = usePane((pane) => pane.pageLost);
  const { dropPage } = set;
  useLayoutEffect(() => {
    if (lost) dropPage(page);
  }, [lost, page, dropPage]);
  const [typed, setTyped] = useState<readonly string[]>([]);
  const onTyped = useCallback(
    (id: string, on: boolean) =>
      setTyped((all) => (all.includes(id) === on ? all : on ? [...all, id] : all.filter((one) => one !== id))),
    [],
  );
  // What was written for a project that is gone has no page any more.
  const held = usePage((s) => typed.some((id) => id === ADD_PROJECT || s.projects.some((p) => p.id === id)));
  const open = shown && page?.kind === 'project' ? page.project : null;
  return (
    <>
      {/* An update of the page waits for it, as in Settings. */}
      {held && <span hidden data-draft="" />}
      {(open && !typed.includes(open) ? [...typed, open] : typed).map((id) => (
        <Activity key={id} mode={id === open ? 'visible' : 'hidden'}>
          <div data-view="" className="absolute inset-0 flex flex-col bg-canvas">
            <Contained what="This view" of={id}>
              <Suspense fallback={<ViewLoading leading={ways.leading} />}>
                <Page id={id} onTyped={onTyped} {...ways} />
              </Suspense>
            </Contained>
          </div>
        </Activity>
      ))}
    </>
  );
}
