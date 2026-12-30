import { Heading } from '@nodaic/ui';
// The main pane in each of its forms (lib/shownPane.ts chooses): another account signed in, a new thread, a thread, a
// thread that is gone or could not load, the skeleton, and Home.
import { Suspense, type RefObject } from 'react';
import { readOnly, type Meta } from '../../api';
import { cn } from '../../lib/cn';
import { CoveredContext } from '../../lib/covered';
import type { ShownPane } from '../../lib/shownPane';
import type { useNewTask } from '../../lib/useNewTask';
import type { PageCode } from '../../lib/usePageCode';
import type { ViewState } from '../../lib/useViewState';
import type { State } from '../../state';
import { EarlyText, EmptyPane, LoadingPane, PaneHeader, ViewLoading, WorkspacePane } from '../Panes';
import { Button } from '../ui/button';
import { Contained } from '../VisualBoundary';

type Props = Readonly<{
  pane: ShownPane;
  state: State;
  newTask: ViewState['newTask'];
  code: PageCode;
  /** The header's first control (the drawer button on a phone). */
  leading: React.ReactNode;
  /** The provider that is signed in as another account. */
  mismatched: Meta['providers'][number] | null;
  /** The first Send of a new thread. */
  onSend: ReturnType<typeof useNewTask>['createTask'];
  onNotice: (notice: string) => void;
  /** Opens Settings on a provider's account. */
  onAccount: (provider: string) => void;
  onHome: () => void;
  thread: React.ReactNode;
  home: React.ReactNode;
}>;

/** The pane in its place: it dims under Settings, takes no input while it still shows the thread before, and fails alone. */
export function MainPane({ focusTask, ...props }: Props & Readonly<{ focusTask: RefObject<string | null> }>) {
  const { pane, newTask, mismatched, leading } = props;
  const { selected, shown, stale, asks, own, covered, threadOpen, routinesShown } = pane;
  return (
    <>
      {selected && !covered && !newTask && !mismatched && !asks && !(threadOpen && own) && !readOnly(selected) && (
        <EarlyText key={selected.id} id={selected.id} focusTask={focusTask} />
      )}
      {/* Settings dims the workspace. Only Routines fully covers it and can skip its paint. */}
      <WorkspacePane
        className={cn('flex min-h-0 flex-1 flex-col', routinesShown && '[content-visibility:hidden]')}
        stale={stale}
        own={own}
        covered={covered}
      >
        <CoveredContext.Provider value={covered}>
          <Contained what="This view" of={shown?.id ?? newTask?.projectId ?? mismatched}>
            <Suspense fallback={<ViewLoading leading={leading} />}>
              <PaneContent {...props} />
            </Suspense>
          </Contained>
        </CoveredContext.Provider>
      </WorkspacePane>
    </>
  );
}

function PaneContent({
  pane: { kind, draftProject },
  state,
  newTask,
  code: { views, retryViews },
  leading,
  mismatched,
  onSend,
  onNotice,
  onAccount,
  onHome,
  thread,
  home,
}: Props) {
  const NewTaskPane = views?.NewTaskPane;
  if (kind === 'blocked' && mismatched)
    // Every view but Settings lands here until the account is fixed there; the next meta read lifts it.
    return (
      <EmptyPane leading={leading}>
        <Heading level={1} size="l">
          Copilot is signed in to another account
        </Heading>
        <p className="text-ui text-muted [overflow-wrap:anywhere]">{mismatched.reason}</p>
        <Button variant="primary" onClick={() => onAccount(mismatched.name)}>
          Open Settings
        </Button>
      </EmptyPane>
    );
  if (kind === 'new' && newTask && draftProject && NewTaskPane)
    return (
      <NewTaskPane
        key={newTask.projectId}
        project={draftProject}
        defaults={newTask.defaults}
        onSend={onSend}
        onNotice={onNotice}
        onLeave={onHome}
        leading={leading}
      />
    );
  if (kind === 'thread') return thread;
  if (kind === 'gone')
    return (
      <EmptyPane leading={leading}>
        <Heading level={1} size="l">
          This thread no longer exists.
        </Heading>
        <p className="text-ui text-muted">It was deleted, or its project was removed.</p>
        <Button variant="secondary" onClick={onHome}>
          Back to projects
        </Button>
      </EmptyPane>
    );
  if (kind === 'failed')
    return (
      <EmptyPane leading={leading}>
        <Heading level={1} size="l">
          The page could not load this thread.
        </Heading>
        {state.connection !== 'connected' && (
          <p className="text-ui text-muted">It is tried again when the connection is back.</p>
        )}
        <Button variant="secondary" onClick={retryViews}>
          Try again
        </Button>
      </EmptyPane>
    );
  if (kind === 'loading') return <LoadingPane leading={leading} thread={!!state.selectedId} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {leading && <PaneHeader leading={leading} />}
      {home}
    </div>
  );
}
