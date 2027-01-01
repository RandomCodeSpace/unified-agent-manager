// A thread that Task.tsx cannot draw: its name, its messages as plain text, and the message field with Stop. A value of
// it is wrong, so this takes as few of them as it can, and each part fails alone.
import { Conversation } from '@nodaic/chat';
import { useState, type ReactNode } from 'react';
import { taskName, type Interaction, type Project, type SessionDetail, type SessionSummary } from '../../api';
import type { Fault } from '../../lib/undrawn';
import { Composer } from '../Composer';
import { PlainConversation, UndrawnConversation } from '../Undrawn';
import { useTaskActions } from '../taskActions';
import { PageNotices } from '../app/PageNotices';
import { FieldBoundary } from './FieldBoundary';
import { PaneTitle } from './PaneTitle';
import { useAnswering } from './useAnswering';

interface Props {
  session: SessionDetail;
  project: Project | undefined;
  fault: Fault;
  leading: ReactNode;
  onSessionUpdate: (s: SessionSummary) => void;
  onInteractionUpdate: (sessionId: string, i: Interaction) => void;
}

const nothing = () => {};

function Field({ session, onSessionUpdate, onInteractionUpdate }: Readonly<Props>) {
  const { startRename } = useTaskActions();
  const { requests } = useAnswering({ session, autopilotOffered: false, clearSince: nothing, onInteractionUpdate });
  return (
    <Composer
      session={session}
      onRename={() => startRename(session.id, 'row')}
      onSessionUpdate={onSessionUpdate}
      requests={requests}
    />
  );
}

export function PlainTask(props: Readonly<Props>) {
  const { session, project, leading, fault } = props;
  const [end, setEnd] = useState(true);
  return (
    <div className="task-chat flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneTitle leading={leading} project={project}>
        {taskName(session) || 'New thread'}
      </PaneTitle>
      <Conversation
        place="own"
        size="large"
        width="full"
        label="Conversation"
        atEnd={end}
        onToEnd={() => setEnd(true)}
        onWheel={() => setEnd(false)}
        dock={
          <>
            <UndrawnConversation fault={fault} />
            <PageNotices />
            <FieldBoundary session={session}>
              <Field {...props} />
            </FieldBoundary>
          </>
        }
      >
        <PlainConversation items={session.items} />
      </Conversation>
    </div>
  );
}
