// The work column of the thread on screen, beside the conversation, a tab beside open panels or in a sheet, with each
// section that has something to show: the todos, the agents, the started threads, the commands, the spec, the changes,
// the owner's browser and computer, the checks and links.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { readOnly, type Project, type SessionDetail } from '../../api';
import { cn } from '../../lib/cn';
import { inPanels } from '../../lib/overlays';
import { WORK } from '../../lib/panelTabs';
import { turnBusy } from '../../lib/turnState';
import { SpecSection } from '../SpecKit';
import { WorkColumn } from '../WorkColumn';
import { useApp } from '../common';
import { TabStrip } from '../task/TabStrip';
import { panelId, type TaskPanels } from '../task/TaskSidePanels';
import { Sheet } from '../ui/dialog';
import { focusBack, focusLost } from '../ui/side-panel';
import { AgentsSection } from './agents';
import { ChangesSection } from './changes';
import { CommandsSection } from './commands';
import { ComputerSection } from './computer';
import { LinksSection, type WorkActions } from './links';
import { ThreadsSection } from './threads';
import { TodosSection } from './todos';
import type { WorkColumnPlace } from './useWorkColumn';
import type { WorkContent } from './useWorkContent';

/** The row of tabs goes with the last panel. The column stays, so the focus goes to its first control. */
const leaveRow = () =>
  requestAnimationFrame(() => focusBack(document.querySelector('aside[data-work-column] :is(button, a)')));

export function TaskWork({
  session,
  noGit,
  content: { todos, spec, links, counts, tab: work },
  actions,
  column: { columnMounted, columnShown, tabbed, workSheet, leaveWorkSheet, dropWorkSheet },
  panels: { id, panels, changes, openChangedFile, showPanel, closePanel, close, focusTab },
}: Readonly<{
  session: SessionDetail;
  noGit: Project['no_git'];
  content: WorkContent;
  actions: WorkActions;
  column: WorkColumnPlace;
  panels: TaskPanels;
}>) {
  const { narrow } = useApp();
  const tab = useRef<HTMLButtonElement>(null);
  const inFront = tabbed && columnShown;
  // The tab takes the focus from the row that it was in before, as the tab of a panel does.
  useEffect(() => {
    if (!inFront || panels.focus !== 'tab') return;
    const here = document.activeElement;
    if (focusLost(here) || inPanels(here)) tab.current?.focus({ preventScroll: true });
  }, [inFront, panels]);
  // Kept while nothing in it changed: a streamed step of the conversation does not draw the row again.
  const tabs = useMemo(() => {
    if (!tabbed) return null;
    const rowId = `${id}-work`;
    const panel = panelId(id, WORK);
    return {
      row: inFront && (
        <TabStrip
          id={rowId}
          panelId={panel}
          tabs={panels.tabs}
          work={work}
          front={WORK}
          frontRef={tab}
          changes={changes}
          onShow={showPanel}
          onClose={(key) => {
            closePanel(key);
            leaveRow();
          }}
        />
      ),
      many: panels.tabs.length > 1,
      panel,
      tab: `${rowId}0`,
    };
  }, [tabbed, inFront, id, panels.tabs, work, changes, showPanel, closePanel]);
  const closeAll = useCallback(() => {
    close();
    leaveRow();
  }, [close]);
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
      {counts.agents && <AgentsSection sessionId={session.id} fusion={fusion} />}
      {!!session.child_threads?.length && <ThreadsSection sessionId={session.id} threads={session.child_threads} />}
      {counts.commands && <CommandsSection sessionId={session.id} locked={readOnly(session)} />}
      {spec && <SpecSection feature={spec} onOpen={openChangedFile} />}
      {!noGit && <ChangesSection changes={changes} onOpen={actions.openChanges} />}
      {session.computer && <ComputerSection computer={session.computer} />}
      <LinksSection sessionId={session.id} links={links} actions={actions} />
    </>
  );
  return (
    <>
      {columnMounted && (
        <WorkColumn hidden={!columnShown} tabs={tabs} onClose={closeAll} onFocusGone={focusTab}>
          {sections}
        </WorkColumn>
      )}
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
