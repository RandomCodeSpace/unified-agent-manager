// What is in the work column of the thread on screen: each section that has something to show, the todos, the agents, the
// started threads, the commands, the spec, the changes, the owner's browser and computer, the checks and links.

import { readOnly, type Project, type SessionDetail } from '../../api';
import { turnBusy } from '../../lib/turnState';
import { SpecSection } from '../SpecKit';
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
  content: { todos, spec, links, counts },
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
      {counts.agents && <AgentsSection sessionId={session.id} fusion={fusion} />}
      {!!session.child_threads?.length && <ThreadsSection sessionId={session.id} threads={session.child_threads} />}
      {counts.commands && <CommandsSection sessionId={session.id} locked={readOnly(session)} />}
      {spec && <SpecSection feature={spec} onOpen={openChangedFile} />}
      {!noGit && <ChangesSection changes={changes} onOpen={actions.openChanges} />}
      {session.computer && <ComputerSection computer={session.computer} />}
      <LinksSection sessionId={session.id} links={links} actions={actions} />
    </>
  );
}
