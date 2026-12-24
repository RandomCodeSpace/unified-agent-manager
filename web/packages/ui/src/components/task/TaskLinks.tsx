// What a press opens anywhere in the thread (the conversation, the composer, the work column, a panel): a file path, a
// published page, a GitLab number, a subagent or its call, a command's output, an earlier turn's todos.

import { useMemo, type ReactNode, type RefObject } from 'react';
import type { Item, SessionDetail } from '../../api';
import { ArtifactsRevisionContext, PreviewContext, ScrollerContext, TempRootContext } from '../../lib/previewContext';
import type { AgentTranscript } from '../../state';
import { FileReferencesProvider } from '../FileReferences';
import { GitLabItemsContext, type GitLabItems } from '../GitLabStrip';
import { SubagentScope } from '../Subagents';
import { SessionContext, WorkdirContext, useApp } from '../common';
import type { WorkColumnPlace } from '../workColumn/useWorkColumn';
import type { WorkContent } from '../workColumn/useWorkContent';
import type { TaskPanels } from './TaskSidePanels';
import type { TaskHistory } from './useTaskHistory';

export function TaskLinks({
  session,
  agents,
  agentSteps,
  snapshotSeq,
  historyGeneration,
  active,
  scroller,
  gitlabItems,
  history,
  panels,
  column: { openColumn, leaveWorkSheet },
  todos,
  onSubagent,
  children,
}: Readonly<{
  session: SessionDetail;
  agents: Record<string, AgentTranscript>;
  agentSteps: Record<string, Item>;
  snapshotSeq: number;
  historyGeneration: number;
  active: boolean;
  scroller: RefObject<HTMLElement | null>;
  gitlabItems: GitLabItems | null;
  history: TaskHistory;
  panels: TaskPanels;
  column: WorkColumnPlace;
  todos: WorkContent['todos'];
  onSubagent: (agentId: string | null) => void;
  children: ReactNode;
}>) {
  const { meta } = useApp();
  const tempRoot = meta?.temp_root;
  const tempAlias = meta?.temp_root_aliases?.[0];
  const tempRoots = useMemo(
    () => ({ temp_root: tempRoot, temp_root_aliases: tempAlias ? [tempAlias] : undefined }),
    [tempRoot, tempAlias],
  );
  return (
    <FileReferencesProvider
      sessionId={session.id}
      workdir={session.workdir}
      generation={`${session.epoch}:${historyGeneration}`}
      active={active}
      items={session.items}
    >
      {/* The Thread's file context for every surface, not just the transcript: subagent results, the plan, questions, handoff facts and command output link files too. */}
      <SessionContext.Provider value={session.id}>
        <WorkdirContext.Provider value={session.workdir}>
          <PreviewContext.Provider value={panels.openFile}>
            <ScrollerContext.Provider value={scroller}>
              <ArtifactsRevisionContext.Provider value={session.artifacts_revision ?? 0}>
                <TempRootContext.Provider value={tempRoots}>
                  <SubagentScope
                    session={session}
                    agents={agents}
                    agentSteps={agentSteps}
                    snapshotSeq={Math.max(snapshotSeq, session.seq ?? -1)}
                    // Each leads out of the work column's sheet, also from a reader the sheet opened.
                    onLocate={(id) => {
                      leaveWorkSheet();
                      void history.locate(id);
                    }}
                    onJumpToReply={(key) => {
                      leaveWorkSheet();
                      void history.jumpToReply(key);
                    }}
                    onShow={(id) => {
                      leaveWorkSheet();
                      onSubagent(id);
                    }}
                    onOutput={(output) => {
                      leaveWorkSheet();
                      panels.showOutput(output);
                    }}
                    onTodos={(turn) => {
                      todos.onEarlierOpen({ ...todos.earlierOpen, asked: turn });
                      openColumn();
                    }}
                  >
                    <GitLabItemsContext.Provider value={gitlabItems}>{children}</GitLabItemsContext.Provider>
                  </SubagentScope>
                </TempRootContext.Provider>
              </ArtifactsRevisionContext.Provider>
            </ScrollerContext.Provider>
          </PreviewContext.Provider>
        </WorkdirContext.Provider>
      </SessionContext.Provider>
    </FileReferencesProvider>
  );
}
