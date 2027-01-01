import { Heading } from '@nodaic/ui';
// The main pane in each of its forms (lib/shownPane.ts chooses): another account signed in, a new thread, a thread, one
// that could not load, and the skeleton. Home, which also says that a thread is gone, has a place of its own
// (components/Home.tsx).
import { memo, Suspense, useContext, type ReactNode, type RefObject } from 'react';
import { CoveredContext } from '../../lib/covered';
import { usePage } from '../../lib/page';
import { PaneContext, usePane } from '../../lib/shownPane';
import type { useNewTask } from '../../lib/useNewTask';
import type { PageCode } from '../../lib/usePageCode';
import { EarlyText, EmptyPane, LoadingPane, ViewLoading, WorkspacePane } from '../Panes';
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
}>;

/** Takes what is typed while the selected thread has no message box on screen yet. */
function Early({ focusTask }: Readonly<{ focusTask: RefObject<string | null> }>) {
  const id = usePane((pane) => pane.early);
  return id && <EarlyText key={id} id={id} focusTask={focusTask} />;
}

/** The place of the pane: Settings and Routines cover it, and it takes no input while it still shows the thread before. */
function Place({ beside, children }: Readonly<{ beside: number; children: ReactNode }>) {
  const stale = usePane((pane) => pane.stale);
  const own = usePane((pane) => pane.own);
  const covered = usePane((pane) => pane.covered);
  const listShown = usePane((pane) => pane.listShown);
  return (
    <WorkspacePane
      className="flex min-h-0 flex-1 flex-col"
      style={{ marginInlineStart: covered && listShown ? beside : undefined }}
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
  beside,
  focusTask,
  thread,
  ...props
}: Props &
  Readonly<{
    /** The width of the list beside the page, which Home takes too. */
    beside: number;
    focusTask: RefObject<string | null>;
  }>) {
  return (
    <>
      <Early focusTask={focusTask} />
      <Place beside={beside}>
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
}: Omit<Props, 'thread'>) {
  const { newTask, mismatched } = useContext(PaneContext);
  const kind = usePane((pane) => pane.kind);
  const home = usePane((pane) => pane.home);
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
  // The thread has its place above, and Home is the list of threads itself.
  if (kind === 'thread' || kind === 'home' || kind === 'gone' || home) return null;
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
  return <LoadingPane leading={leading} thread={chosen} />;
}
