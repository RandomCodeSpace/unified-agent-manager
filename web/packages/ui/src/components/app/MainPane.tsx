import { Heading } from '@nodaic/ui';
// The main pane in each of its forms (lib/shownPane.ts chooses): another account signed in, a new thread, a thread, a
// thread that is gone or could not load, the skeleton, and Home.
import { memo, Suspense, useContext, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { CoveredContext } from '../../lib/covered';
import { usePage } from '../../lib/page';
import { PaneContext, usePane } from '../../lib/shownPane';
import type { useNewTask } from '../../lib/useNewTask';
import type { PageCode } from '../../lib/usePageCode';
import { EarlyText, EmptyPane, LoadingPane, PaneHeader, ViewLoading, WorkspacePane } from '../Panes';
import { Button } from '../ui/button';
import { Contained } from '../VisualBoundary';

type Props = Readonly<{
  code: PageCode;
  /** The header's first control (the drawer button on a phone). */
  leading: ReactNode;
  /** The first Send of a new thread. */
  onSend: ReturnType<typeof useNewTask>['createTask'];
  onNotice: (notice: string) => void;
  /** Opens Settings on a provider's account. */
  onAccount: (provider: string) => void;
  onHome: () => void;
  /** Opens the page of a new thread for another project. */
  onProject: (projectId: string) => void;
  onAddProject: () => void;
  onRoutine: (projectId: string) => void;
  /** The threads that stay ready, of which one or none shows. */
  thread: ReactNode;
  home: ReactNode;
}>;

/** Takes what is typed while the selected thread has no message box on screen yet. */
function Early({ focusTask }: Readonly<{ focusTask: RefObject<string | null> }>) {
  const id = usePane((pane) => pane.early);
  return id && <EarlyText key={id} id={id} focusTask={focusTask} />;
}

/** The place of the pane: it dims under Settings, and takes no input while it still shows the thread before. */
function Place({ children }: Readonly<{ children: ReactNode }>) {
  const stale = usePane((pane) => pane.stale);
  const own = usePane((pane) => pane.own);
  const covered = usePane((pane) => pane.covered);
  const hidden = usePane((pane) => pane.routinesShown || pane.projectShown);
  return (
    // Settings dims the workspace. Routines and the page of a project cover all of it, so it can skip its paint.
    <WorkspacePane
      className={cn('flex min-h-0 flex-1 flex-col', hidden && '[content-visibility:hidden]')}
      stale={stale}
      own={own}
      covered={covered}
    >
      <CoveredContext.Provider value={covered}>{children}</CoveredContext.Provider>
    </WorkspacePane>
  );
}

/** What fails alone in the pane: a new thread, or another view. A thread has a frame of its own (ThreadPanes.tsx). */
function Shown({ children }: Readonly<{ children: ReactNode }>) {
  const { newTask, mismatched } = useContext(PaneContext);
  const kind = usePane((pane) => pane.kind);
  return (
    <Contained what="This view" of={newTask?.projectId ?? mismatched ?? kind}>
      {children}
    </Contained>
  );
}

export const MainPane = memo(function MainPane({
  focusTask,
  thread,
  ...props
}: Props & Readonly<{ focusTask: RefObject<string | null> }>) {
  return (
    <>
      <Early focusTask={focusTask} />
      <Place>
        {thread}
        <Shown>
          <Suspense fallback={<ViewLoading leading={props.leading} />}>
            <PaneContent {...props} />
          </Suspense>
        </Shown>
      </Place>
    </>
  );
});

function PaneContent({
  code: { views, retryViews },
  leading,
  onSend,
  onNotice,
  onAccount,
  onHome,
  onProject,
  onAddProject,
  onRoutine,
  home,
}: Omit<Props, 'thread'>) {
  const { newTask, mismatched } = useContext(PaneContext);
  const kind = usePane((pane) => pane.kind);
  const draftProject = usePane((pane) => pane.draftProject);
  const chosen = usePage((s) => !!s.selectedId);
  const connected = usePage((s) => s.connection === 'connected');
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
        project={draftProject}
        defaults={newTask.defaults}
        onSend={onSend}
        onNotice={onNotice}
        onLeave={onHome}
        onProject={onProject}
        onAddProject={onAddProject}
        onRoutine={onRoutine}
        leading={leading}
      />
    );
  // Its place is above.
  if (kind === 'thread') return null;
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
        {!connected && <p className="text-ui text-muted">It is tried again when the connection is back.</p>}
        <Button variant="secondary" onClick={retryViews}>
          Try again
        </Button>
      </EmptyPane>
    );
  if (kind === 'loading') return <LoadingPane leading={leading} thread={chosen} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {leading && <PaneHeader leading={leading} />}
      {home}
    </div>
  );
}
