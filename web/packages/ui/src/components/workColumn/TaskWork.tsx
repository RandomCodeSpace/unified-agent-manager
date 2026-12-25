// The work column of the thread on screen, beside the conversation or in a sheet, with each section that has something
// to show: the todos, the agents, the spec, the changes, the owner's browser and computer, the checks and links.

import { readOnly, type Project, type SessionDetail } from '../../api';
import { cn } from '../../lib/cn';
import { turnBusy } from '../../lib/turnState';
import { SpecSection } from '../SpecKit';
import { WorkColumn } from '../WorkColumn';
import { useApp } from '../common';
import type { TaskPanels } from '../task/TaskSidePanels';
import { Sheet } from '../ui/dialog';
import { AgentsSection } from './agents';
import { BrowserSection, ServerBrowserSection } from './browser';
import { ChangesSection } from './changes';
import { ComputerSection } from './computer';
import { LinksSection, type WorkActions } from './links';
import { TodosSection } from './todos';
import type { WorkColumnPlace } from './useWorkColumn';
import type { WorkContent } from './useWorkContent';

export function TaskWork({
  session,
  noGit,
  content: { todos, spec, links, counts },
  actions,
  column: { columnMounted, columnShown, workSheet, leaveWorkSheet, dropWorkSheet },
  panels: { changes, openChangedFile },
}: Readonly<{
  session: SessionDetail;
  noGit: Project['no_git'];
  content: WorkContent;
  actions: WorkActions;
  column: WorkColumnPlace;
  panels: TaskPanels;
}>) {
  const { narrow } = useApp();
  const working = turnBusy(session.state);
  const fusion = !!session.turn_activity?.fusion || (session.model === 'auto' && !!session.turn_timings?.length);
  const sections = (
    <>
      <TodosSection
        sessionId={session.id}
        plan={working && !!session.turn_activity?.plan}
        working={working}
        {...todos}
      />
      {counts.agents && (
        <AgentsSection
          sessionId={session.id}
          threads={session.child_threads}
          fusion={fusion}
          locked={readOnly(session)}
        />
      )}
      {spec && <SpecSection feature={spec} onOpen={openChangedFile} />}
      {!noGit && <ChangesSection changes={changes} onOpen={actions.openChanges} />}
      {session.browser && <BrowserSection browser={session.browser} />}
      {session.server_browser && <ServerBrowserSection browser={session.server_browser} />}
      {session.computer && <ComputerSection computer={session.computer} />}
      <LinksSection sessionId={session.id} links={links} actions={actions} />
    </>
  );
  return (
    <>
      {columnMounted && <WorkColumn hidden={!columnShown}>{sections}</WorkColumn>}
      {workSheet && (
        <Sheet
          open={workSheet.open}
          onOpenChange={(o) => !o && leaveWorkSheet()}
          onClosed={dropWorkSheet}
          side="right"
          label="Work"
          className={cn('w-full max-w-none bg-canvas', !narrow && 'w-[min(var(--spacing-panel),100vw)]')}
        >
          <WorkColumn sheet onClose={leaveWorkSheet}>
            {sections}
          </WorkColumn>
        </Sheet>
      )}
    </>
  );
}
