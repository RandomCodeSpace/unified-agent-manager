// Add project and Edit project: two pages over the thread, which stays as it is behind them, and what the app does once
// a project is added, changed or removed.
import { Activity, Suspense, useCallback, useLayoutEffect, useState } from 'react';
import { lazyAgain } from '../../lib/lazyAgain';
import { usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import { ADD_PROJECT } from '../../lib/useHashRoute';
import type { ViewState } from '../../lib/useViewState';
import { ViewLoading } from '../Panes';
import type { ProjectWays } from '../project/ProjectPage';
import { Contained } from '../VisualBoundary';

const ProjectPage = lazyAgain(() => import('../project/ProjectPage').then((m) => ({ default: m.ProjectPage })));

/** The page that is open, and behind it each one with something written that is not saved: it comes back with that. */
export function ProjectPages({ view: { page, set }, ...ways }: Readonly<ProjectWays & { view: ViewState }>) {
  const shown = usePane((pane) => pane.under);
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
                <ProjectPage id={id} onTyped={onTyped} {...ways} />
              </Suspense>
            </Contained>
          </div>
        </Activity>
      ))}
    </>
  );
}
