// The thread in the main pane: what the page gives its conversation, header, side panels and terminal button (Task.tsx).
import { usePanelStand } from '@nodaic/ui';
import { taskName } from '../../api';
import type { ShownPane } from '../../lib/shownPane';
import type { useExpandedChanges } from '../../lib/useChangesSheet';
import type { useLiveThreads } from '../../lib/useLiveThreads';
import type { ThreadViews } from '../../lib/useThreadViews';
import type { State } from '../../state';
import { useApp } from '../common/primitives';
import type { useTerminalDock } from '../Panes';

export function ThreadPane({
  pane: { shown, stale },
  state,
  views,
  live: { opened, resetHistory, onSessionUpdate, onInteractionUpdate },
  onAuthLost,
  changes: { expanded, expand, cover },
  changesRequest,
  terminal: { terminalProject, toggleTerminal },
  leading,
  shownAgent,
  onSubagent,
}: Readonly<{
  pane: ShownPane;
  state: State;
  /** The code of a Thread, once it is here. */
  views: ThreadViews | null;
  live: ReturnType<typeof useLiveThreads>;
  onAuthLost: () => void;
  /** Whether Changes covers the page. */
  changes: ReturnType<typeof useExpandedChanges>;
  changesRequest: { id: string; at: number } | null;
  terminal: ReturnType<typeof useTerminalDock>;
  leading: React.ReactNode;
  shownAgent: string | null;
  onSubagent: (agent: string | null) => void;
}>) {
  const { narrow } = useApp();
  // Side panels fit beside the conversation.
  const sheetInline = usePanelStand() === 'beside';
  if (!shown || !views) return null;
  const { DetailsProvider, Task } = views;
  const project = state.projects.find((p) => p.id === shown.project_id);
  const spawner = shown.spawned_by ? state.sessions.find((s) => s.id === shown.spawned_by) : undefined;
  return (
    <DetailsProvider
      key={shown.id}
      session={shown}
      active={!stale && state.connection === 'connected'}
      connectionLost={state.connection === 'reconnecting' || state.connection === 'offline'}
      generation={state.detailGeneration}
      versions={state.bodyVersions}
      onAuthLost={onAuthLost}
    >
      <Task
        key={shown.id}
        session={shown}
        project={project}
        agents={state.agents}
        agentSteps={state.agentSteps}
        snapshotSeq={state.snapshotSeq}
        historyGeneration={state.detailGeneration}
        active={!stale}
        connected={state.connection === 'connected'}
        historyRequest={state.historyRequest}
        itemSeq={state.itemSeq}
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
        spawnerBadge={spawner && state.projects.find((p) => p.id === spawner.project_id)?.badge}
        since={opened.id === shown.id ? opened.mark : undefined}
        rerunOf={taskName(state.sessions.find((s) => s.id === shown.rerun_of) ?? { name: '', title: '' })}
        forkSourceLive={state.sessions.some((s) => s.id === shown.fork_of)}
        subagent={shown.id === state.selectedId ? shownAgent : null}
        onSubagent={onSubagent}
        leaving={shown.id !== state.selectedId}
      />
    </DetailsProvider>
  );
}
