// The thread in the main pane: what the page gives its conversation, header, side panels and terminal button (Task.tsx).
import { usePanelStand } from '@nodaic/ui';
import { memo, useEffect, type ReactNode, type RefObject } from 'react';
import { readOnly, taskName, type SessionDetail } from '../../api';
import { threadOpened } from '../../lib/arrive';
import { lostConnection, usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import type { useExpandedChanges } from '../../lib/useChangesSheet';
import { useChosenFocus } from '../../lib/useChosenFocus';
import type { useLiveThreads } from '../../lib/useLiveThreads';
import type { ThreadViews } from '../../lib/useThreadViews';
import { agentOf, type ViewState } from '../../lib/useViewState';
import { useApp } from '../common/primitives';
import type { useTerminalDock } from '../Panes';

/** Shows nothing: after the thread it is beside, the message box is there to take the focus. */
function Opened(chosen: Parameters<typeof useChosenFocus>[0]) {
  const { id, here } = chosen;
  useChosenFocus(chosen);
  useEffect(() => {
    if (here) threadOpened();
  }, [id, here]);
  return null;
}

/** The Thread on screen. One that is being left is drawn no more: the next picture has the chosen one. */
const Drawn = memo(
  function Drawn({ children }: Readonly<{ session: SessionDetail; leaving: boolean; children: ReactNode }>) {
    return children;
  },
  (before, now) => now.leaving && before.session === now.session,
);

export const ThreadPane = memo(function ThreadPane({
  views,
  live: { resetHistory, onSessionUpdate, onInteractionUpdate },
  onAuthLost,
  changes: { expanded, expand, cover },
  changesRequest,
  terminal: { terminalProject, toggleTerminal },
  leading,
  agentView,
  onSubagent,
  focusTask,
}: Readonly<{
  /** The code of a Thread, once it is here. */
  views: ThreadViews | null;
  live: ReturnType<typeof useLiveThreads>;
  onAuthLost: () => void;
  /** Whether Changes covers the page. */
  changes: ReturnType<typeof useExpandedChanges>;
  changesRequest: { id: string; at: number } | null;
  terminal: ReturnType<typeof useTerminalDock>;
  leading: ReactNode;
  agentView: ViewState['agentView'];
  onSubagent: (agent: string | null) => void;
  /** The Thread whose message box takes the focus once it is on screen. */
  focusTask: RefObject<string | null>;
}>) {
  const { narrow } = useApp();
  // Side panels fit beside the conversation.
  const sheetInline = usePanelStand() === 'beside';
  const shown = usePane((pane) => pane.shown);
  const stale = usePane((pane) => pane.stale);
  const here = usePage((s) => !!shown && shown === s.detail);
  const selected = usePage((s) => shown?.id === s.selectedId);
  const since = usePage((s) => (selected ? s.since : undefined));
  const connected = usePage((s) => s.connection === 'connected');
  const connectionLost = !!usePage(lostConnection);
  const generation = usePage((s) => s.detailGeneration);
  const versions = usePage((s) => s.bodyVersions);
  const snapshotSeq = usePage((s) => s.snapshotSeq);
  const historyRequest = usePage((s) => s.historyRequest);
  const itemSeq = usePage((s) => s.itemSeq);
  const project = usePage((s) => s.projects.find((p) => p.id === shown?.project_id));
  const spawner = usePage((s) =>
    shown?.spawned_by ? s.sessions.find((one) => one.id === shown.spawned_by) : undefined,
  );
  const spawnerBadge = usePage((s) => spawner && s.projects.find((p) => p.id === spawner.project_id)?.badge);
  const rerunOf = usePage((s) =>
    taskName(s.sessions.find((one) => one.id === shown?.rerun_of) ?? { name: '', title: '' }),
  );
  const forkSourceLive = usePage((s) => s.sessions.some((one) => one.id === shown?.fork_of));
  if (!shown || !views) return null;
  const { DetailsProvider, Task } = views;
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
        <Drawn session={shown} leaving={!selected}>
          <Task
            session={shown}
            project={project}
            snapshotSeq={snapshotSeq}
            historyGeneration={generation}
            active={!stale}
            connected={connected}
            historyRequest={historyRequest}
            itemSeq={itemSeq}
            onHistoryReset={resetHistory}
            expanded={expanded}
            onExpand={narrow ? undefined : expand}
            onCover={cover}
            sidePanelInline={sheetInline}
            changesRequest={changesRequest}
            terminalOpen={!!terminalProject}
            onTerminal={toggleTerminal}
            onSessionUpdate={onSessionUpdate}
            onInteractionUpdate={onInteractionUpdate}
            leading={leading}
            spawnerName={spawner && taskName(spawner)}
            spawnerBadge={spawnerBadge}
            since={since}
            rerunOf={rerunOf}
            forkSourceLive={forkSourceLive}
            subagent={selected ? agentOf({ agentView }, shown.id) : null}
            onSubagent={onSubagent}
          />
        </Drawn>
      </DetailsProvider>
      <Opened focusTask={focusTask} id={shown.id} selected={selected} here={here} locked={here && readOnly(shown)} />
    </>
  );
});
