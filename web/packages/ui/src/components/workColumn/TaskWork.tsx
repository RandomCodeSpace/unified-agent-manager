// What is in the work column of the thread on screen: each section that has something to show, the todos, the agents, the
// started threads, the commands, the spec, the changes, the owner's browser and computer, the checks and links.

import type { Project, SessionDetail } from '../../api';
import { turnBusy } from '../../lib/turnState';
import { Schedules } from '../Schedules';
import { AsidesLine } from './AsidesLine';
import { SpecSection } from '../SpecKit';
import { NoWork } from '../task/ThreadPanel';
import type { ThreadPanelControl } from '../task/useThreadPanel';
import { AgentsSection } from './agents';
import { ChangesSection } from './changes';
import { CommandsSection } from './commands';
import { ComputerSection } from './computer';
import { LinksSection, type WorkActions } from './links';
import { ThreadsSection } from './threads';
import { TodosSection } from './todos';
import type { WorkContent } from './useWorkContent';

export function TaskWork({
  session,
  noGit,
  content: { any, todos, spec, links, agents, commands },
  actions,
  control: { changes, openChangedFile },
}: Readonly<{
  session: SessionDetail;
  noGit: Project['no_git'];
  content: WorkContent;
  actions: WorkActions;
  control: ThreadPanelControl;
}>) {
  const working = turnBusy(session.state);
  const fusion = !!session.turn_activity?.fusion || (session.model === 'auto' && !!session.turn_timings?.length);
  return (
    <>
      <TodosSection
        sessionId={session.id}
        plan={working && !!session.turn_activity?.plan}
        working={working}
        {...todos}
      />
      {agents && <AgentsSection sessionId={session.id} fusion={fusion} />}
      {!!session.child_threads?.length && <ThreadsSection sessionId={session.id} threads={session.child_threads} />}
      {commands && <CommandsSection sessionId={session.id} />}
      <Schedules snapshot={session.schedules} open={session.open} />
      {spec && <SpecSection feature={spec} onOpen={openChangedFile} />}
      {!noGit && <ChangesSection changes={changes} onOpen={actions.openChanges} />}
      {session.computer && <ComputerSection computer={session.computer} />}
      <LinksSection sessionId={session.id} links={links} actions={actions} />
      {!any && <NoWork />}
      <AsidesLine sessionId={session.id} />
    </>
  );
}
