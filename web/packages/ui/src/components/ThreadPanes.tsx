// The threads in the main pane: the one on screen and those that were there before it, each with what the page gives its
// conversation, header and panel (Task.tsx).
import { usePanelStand } from '@nodaic/ui';
import {
  Activity,
  Suspense,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { readOnly, taskName } from '../api';
import { threadOpened } from '../lib/arrive';
import { movable, type Movable } from '../lib/movable';
import { Page, lostConnection, usePage, useStore } from '../lib/page';
import { MAX_TASKS, type RecentTasks } from '../lib/recentTasks';
import { PaneContext, usePane } from '../lib/shownPane';
import { useChosenFocus } from '../lib/useChosenFocus';
import type { useLiveThreads } from '../lib/useLiveThreads';
import { agentOf, type ViewState } from '../lib/useViewState';
import { useVisit, Visit } from '../lib/visit';
import { pageOfThread } from '../state/pageStore';
import { DetailsProvider } from './Details';
import { Task } from './Task';
import { ViewLoading } from './Panes';
import { Contained, VisualBoundary } from './VisualBoundary';
import { lazyAgain } from '../lib/lazyAgain';

const PlainTask = lazyAgain(() => import('./task/PlainTask').then((m) => ({ default: m.PlainTask })));

/** Shows nothing: after the thread it is beside, the message box is there to take the focus. */
function Opened(chosen: Parameters<typeof useChosenFocus>[0]) {
  const { id, here } = chosen;
  useChosenFocus(chosen);
  useEffect(() => {
    if (here) threadOpened();
  }, [id, here]);
  return null;
}

/** One that failed is tried again at the next visit. A visit draws nothing else. */
const EachVisit = (props: Omit<ComponentProps<typeof VisualBoundary>, 'resetKey'>) => (
  <VisualBoundary resetKey={useVisit()} {...props} />
);

const ThreadPane = memo(function ThreadPane({
  live: { resetHistory, onSessionUpdate, onInteractionUpdate },
  onAuthLost,
  changesRequest,
  leading,
  agentView,
  onSubagent,
  focusTask,
  choice,
  beside,
}: Readonly<{
  live: ReturnType<typeof useLiveThreads>;
  onAuthLost: () => void;
  changesRequest: { id: string; at: number } | null;
  leading: ReactNode;
  agentView: ViewState['agentView'];
  onSubagent: (agent: string | null) => void;
  /** The Thread whose message box takes the focus once it is on screen. */
  focusTask: RefObject<string | null>;
  /** Counts the choices of a thread. The page of a thread that is behind another one stands still, and does not tell it. */
  choice: number;
  /** The panel fits beside the conversation. A thread that comes back into a window of another width has it at once. */
  beside: boolean;
}>) {
  const shown = usePane((pane) => pane.shown);
  const stale = usePane((pane) => pane.stale);
  const here = usePage((s) => !!shown && shown === s.detail);
  const connected = usePage((s) => s.connection === 'connected');
  const connectionLost = !!usePage(lostConnection);
  const generation = usePage((s) => s.detailGeneration);
  const versions = usePage((s) => s.bodyVersions);
  const snapshotSeq = usePage((s) => s.snapshotSeq);
  const historyRequest = usePage((s) => s.historyRequest);
  const project = usePage((s) => s.projects.find((p) => p.id === shown?.project_id));
  const spawner = usePage((s) =>
    shown?.spawned_by ? s.sessions.find((one) => one.id === shown.spawned_by) : undefined,
  );
  const spawnerBadge = usePage((s) => spawner && s.projects.find((p) => p.id === spawner.project_id)?.badge);
  const rerunOf = usePage((s) =>
    taskName(s.sessions.find((one) => one.id === shown?.rerun_of) ?? { name: '', title: '' }),
  );
  const forkSourceLive = usePage((s) => s.sessions.some((one) => one.id === shown?.fork_of));
  if (!shown) return null;
  return (
    <>
      <DetailsProvider
        key={shown.id}
        session={shown}
        active={!stale && connected}
        connectionLost={connectionLost}
        generation={generation}
        versions={versions}
        onAuthLost={onAuthLost}
      >
        <EachVisit
          fallback={(fault) => (
            <PlainTask
              session={shown}
              project={project}
              fault={fault}
              leading={leading}
              onSessionUpdate={onSessionUpdate}
              onInteractionUpdate={onInteractionUpdate}
            />
          )}
        >
          <Task
            session={shown}
            project={project}
            snapshotSeq={snapshotSeq}
            historyGeneration={generation}
            active={!stale}
            connected={connected}
            historyRequest={historyRequest}
            onHistoryReset={resetHistory}
            sidePanelInline={beside}
            changesRequest={changesRequest}
            onSessionUpdate={onSessionUpdate}
            onInteractionUpdate={onInteractionUpdate}
            leading={leading}
            spawnerName={spawner && taskName(spawner)}
            spawnerBadge={spawnerBadge}
            rerunOf={rerunOf}
            forkSourceLive={forkSourceLive}
            subagent={agentOf({ agentView }, shown.id)}
            onSubagent={onSubagent}
          />
        </EachVisit>
      </DetailsProvider>
      <Opened focusTask={focusTask} id={shown.id} here={here} locked={here && readOnly(shown)} choice={choice} />
    </>
  );
});

/** Puts the thread in its place before the effects of its parts run. */
function Comes({ slot, box }: Readonly<{ slot: HTMLElement; box: Movable }>) {
  useLayoutEffect(() => box.place(slot), [slot, box]);
  return null;
}

/** Takes the thread out of the page once its parts are done, which can still read their places. */
function Goes({ box }: Readonly<{ box: Movable }>) {
  useLayoutEffect(() => () => box.host.remove(), [box]);
  return null;
}

/** One thread that stays ready. Behind another it is not in the page, does nothing and keeps what it last drew. */
const Kept = memo(
  function Kept({
    id,
    shown,
    late,
    slot,
    loading,
    children,
  }: Readonly<{
    id: string;
    shown: boolean;
    /** Another one was chosen and is on its way: the next picture has that one, and this one is drawn no more. */
    leaving: boolean;
    /** Its detail takes long: it shows the present page, in which it can do nothing. */
    late: boolean;
    slot: HTMLElement;
    /** While code of a part is on its way. */
    loading: ReactNode;
    children: ReactNode;
  }>) {
    const store = useStore();
    const [page] = useState(() => pageOfThread(store, id));
    const [box] = useState(movable);
    const [visit, setVisit] = useState({ shown, n: 0 });
    if (visit.shown !== shown) setVisit({ shown, n: visit.n + (shown ? 1 : 0) });
    return (
      <Activity mode={shown ? 'visible' : 'hidden'}>
        <Comes slot={slot} box={box} />
        {createPortal(
          <Page value={late ? store : page}>
            <Visit value={visit.n}>
              {/* One that failed is tried again at the next visit, and takes no other with it. */}
              <Contained what="This view" of={visit.n}>
                <Suspense fallback={loading}>{children}</Suspense>
              </Contained>
            </Visit>
          </Page>,
          box.host,
        )}
        <Goes box={box} />
      </Activity>
    );
  },
  (was, is) => was.shown === is.shown && (!is.shown || is.leaving),
);

/**
 * The thread on screen, and the ones that were there before it: going back to one shows it as it was, with its place, and
 * only what is new since is drawn.
 */
export const ThreadPanes = memo(function ThreadPanes({
  memory,
  ...props
}: Omit<Parameters<typeof ThreadPane>[0], 'choice' | 'beside'> & Readonly<{ memory: RecentTasks }>) {
  const beside = usePanelStand() === 'beside';
  const id = usePane((pane) => (pane.kind === 'thread' ? pane.shown?.id : undefined));
  const chosen = usePage((s) => s.selectedId);
  const choice = usePage((s) => s.chosen);
  const { lateLoad } = useContext(PaneContext);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  /** The newest last. */
  const [kept, setKept] = useState<readonly string[]>([]);
  // One that the page forgot, as it was deleted for example, goes.
  if (id && kept.at(-1) !== id) setKept([...kept.filter((one) => one !== id && memory.has(one)), id].slice(-MAX_TASKS));
  return (
    <>
      <div ref={setSlot} className="contents" />
      {slot &&
        // In an order that a visit does not change.
        [...kept].sort().map((one) => (
          <Kept
            key={one}
            id={one}
            shown={one === id}
            leaving={one !== chosen}
            late={lateLoad && one === chosen}
            slot={slot}
            loading={<ViewLoading leading={props.leading} />}
          >
            <ThreadPane {...props} choice={choice} beside={beside} />
          </Kept>
        ))}
    </>
  );
});
