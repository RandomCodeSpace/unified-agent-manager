// What a press opens anywhere in the thread (the conversation, the composer, the work column, a panel): a file path, a
// published page, a GitLab number, a subagent or its call, a command's output, a page of the work column.

import { ViewerPlace } from '@nodaic/ui';
import { useMemo, type ReactNode, type RefObject } from 'react';
import type { SessionDetail } from '../../api';
import { usePage } from '../../lib/page';
import { ArtifactsRevisionContext, PreviewContext, ScrollerContext, TempRootContext } from '../../lib/previewContext';
import { FileReferencesProvider } from '../FileReferences';
import { GitLabItemsContext, type GitLabItems } from '../GitLabStrip';
import { SubagentScope } from '../Subagents';
import { SessionContext, TextRules, WorkdirContext, useApp } from '../common';
import type { WorkColumnPlace } from '../workColumn/useWorkColumn';
import type { ThreadPanelControl } from './useThreadPanel';
import type { TaskHistory } from './useTaskHistory';

export function TaskLinks({
  session,
  snapshotSeq,
  historyGeneration,
  active,
  scroller,
  gitlabItems,
  history,
  control,
  column: { openPage, leaveWork },
  shown,
  onSubagent,
  children,
}: Readonly<{
  session: SessionDetail;
  snapshotSeq: number;
  historyGeneration: number;
  active: boolean;
  scroller: RefObject<HTMLElement | null>;
  gitlabItems: GitLabItems | null;
  history: TaskHistory;
  control: ThreadPanelControl;
  column: WorkColumnPlace;
  /** The subagent in the place of the conversation, while the work is beside it. */
  shown: string | undefined;
  onSubagent: (agentId: string | null) => void;
  children: ReactNode;
}>) {
  const { meta } = useApp();
  const agents = usePage((s) => s.agents);
  const agentSteps = usePage((s) => s.agentSteps);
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
          <PreviewContext.Provider value={control.openFile}>
            <ScrollerContext.Provider value={scroller}>
              <ArtifactsRevisionContext.Provider value={session.artifacts_revision ?? 0}>
                <TempRootContext.Provider value={tempRoots}>
                  <SubagentScope
                    session={session}
                    agents={agents}
                    agentSteps={agentSteps}
                    snapshotSeq={Math.max(snapshotSeq, session.seq ?? -1)}
                    shown={shown}
                    // Each leads out of the work over the page.
                    onLocate={(id) => {
                      leaveWork();
                      void history.locate(id);
                    }}
                    onJumpToReply={(key) => {
                      leaveWork();
                      void history.jumpToReply(key);
                    }}
                    onShow={(id) => {
                      leaveWork();
                      onSubagent(id);
                    }}
                    onOutput={control.openOutput}
                    onOpen={openPage}
                  >
                    <GitLabItemsContext.Provider value={gitlabItems}>
                      <ViewerPlace>
                        <TextRules>{children}</TextRules>
                      </ViewerPlace>
                    </GitLabItemsContext.Provider>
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
