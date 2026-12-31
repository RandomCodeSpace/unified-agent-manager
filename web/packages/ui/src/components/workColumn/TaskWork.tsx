// What is in the work column of the thread on screen: each section that has something to show, the todos, the agents, the
// started threads, the commands, the spec, the changes, the owner's browser and computer, the checks and links.

import { Meter, Row } from '@nodaic/ui';
import { ArrowLeft } from 'lucide-react';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { readOnly, type Project, type SessionDetail } from '../../api';
import { turnBusy } from '../../lib/turnState';
import { Schedules } from '../Schedules';
import { UsageTab } from '../TaskUsage';
import { contextLabel } from '../ComposerUsage';
import { Button } from '../ui/button';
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
  content: { todos, spec, links, counts, usage },
  actions,
  control: { changes, openChangedFile },
}: Readonly<{
  session: SessionDetail;
  noGit: Project['no_git'];
  content: WorkContent;
  actions: WorkActions;
  control: ThreadPanelControl;
}>) {
  const [reading, setReading] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  function show(open: boolean) {
    flushSync(() => setReading(open));
    (open ? back : opener).current?.focus();
  }
  if (usage && reading)
    return (
      <section data-work-reader="" aria-label="Context and usage" className="flex min-w-0 flex-col gap-4 pb-4">
        <Button ref={back} size="sm" className="self-start" onClick={() => show(false)}>
          <ArrowLeft /> Back to Work
        </Button>
        {session.context && session.context.limit > 0 && (
          <div>
            <p className="mb-1 text-caption">Context · {contextLabel(session)}</p>
            <Meter label="Context" tone="neutral" value={session.context.used} max={session.context.limit} />
          </div>
        )}
        <UsageTab session={session} />
      </section>
    );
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
      <Schedules snapshot={session.schedules} open={session.open} />
      {spec && <SpecSection feature={spec} onOpen={openChangedFile} />}
      {!noGit && <ChangesSection changes={changes} onOpen={actions.openChanges} />}
      {session.computer && <ComputerSection computer={session.computer} />}
      <LinksSection sessionId={session.id} links={links} actions={actions} />
      {usage && (
        <Row
          ref={opener}
          size="small"
          look="strong"
          className="-mx-2.5"
          expanded={false}
          onExpandedChange={() => show(true)}
        >
          Context and usage
        </Row>
      )}
    </>
  );
}
