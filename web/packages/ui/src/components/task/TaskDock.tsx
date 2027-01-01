// The foot of the thread, below the conversation: why the work stopped or waits, the way to the next thread that
// waits, why a jump did not land, the requests while a subagent is on screen, and the composer (`children`).

import type { ReactNode, RefObject } from 'react';
import type { Interaction, SessionDetail, Subagent } from '../../api';
import type { Fault } from '../../lib/undrawn';
import { awaitsUser } from '../../lib/transcript';
import { NoticeLine, PageNotices } from '../app/PageNotices';
import { NextThread } from '../NextThread';
import { StatusLine, type Line } from '../StatusLine';
import { UndrawnConversation } from '../Undrawn';
import { WaitingLine } from '../WaitingLine';
import { FieldBoundary } from './FieldBoundary';
import type { TaskHistory } from './useTaskHistory';

const NO_WAITING: Interaction[] = [];

export function TaskDock({
  session,
  viewed,
  line,
  lineHidden,
  history,
  scroller,
  replied,
  onWork,
  onThread,
  fault,
  children,
}: Readonly<{
  session: SessionDetail;
  /** The subagent shown in the Thread's place. */
  viewed: Subagent | undefined;
  line: Line | null;
  lineHidden: boolean;
  history: TaskHistory;
  scroller: RefObject<HTMLElement | null>;
  /** The owner answered here and did not work on since. */
  replied: boolean;
  onWork: () => void;
  onThread: () => void;
  /** Why the conversation shows only its plain text. */
  fault: Fault | null;
  children: ReactNode;
}>) {
  const asks = !viewed && session.interactions.some(awaitsUser);
  return (
    // A press here leaves the side panels open: the next message or command about them is typed here.
    <div onInput={onWork} className="[@container_(height<20rem)]:-mb-2">
      {/* Without a status line, the way to the next thread stands over the foot of the conversation, which does not move. */}
      <div className="relative flex min-h-3 items-center gap-2 [@container_(height<20rem)]:min-h-0 not-has-data-status-line:[&>[data-next-thread]]:absolute max-sm:flex-wrap max-sm:has-data-status-line:[&_[data-next-thread]]:max-w-1/2">
        <StatusLine line={line} session={session} hidden={lineHidden} />
        {replied && !viewed && !asks && <NextThread after={session.id} scroller={scroller} onWork={onWork} />}
      </div>
      {history.locateError && (
        <div className="pb-1.5">
          <NoticeLine
            at={history.locateNote}
            line={{
              tone: 'warning',
              role: 'alert',
              text: history.locateError,
              onClose: () => history.setLocateError(''),
            }}
          />
        </div>
      )}
      {/* While a subagent fills the pane, the message field does not have the requests; Show goes back to them. */}
      <WaitingLine
        waiting={viewed ? session.interactions.filter(awaitsUser) : NO_WAITING}
        subagents={session.subagents}
        onShow={() => {
          if (viewed) onThread();
          history.scrollToBottom();
        }}
      />
      {fault && <UndrawnConversation fault={fault} />}
      <PageNotices asks={asks} />
      <FieldBoundary session={session}>{children}</FieldBoundary>
    </div>
  );
}
