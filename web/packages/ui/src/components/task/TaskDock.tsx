// The foot of the thread, below the conversation: the counts of the work while no turn runs, the way to the next thread that
// waits, why a jump did not land, the requests while a subagent is on screen, and the composer (`children`).

import type { ReactNode, RefObject } from 'react';
import type { Interaction, SessionDetail, Subagent } from '../../api';
import type { Fault } from '../../lib/undrawn';
import { cn } from '../../lib/cn';
import { awaitsUser } from '../../lib/transcript';
import { NoticeLine, PageNotices } from '../app/PageNotices';
import { NextThread } from '../NextThread';
import { CountLine, type Line, type WorkCounts, type WorkSection } from '../StatusLine';
import { UndrawnConversation } from '../Undrawn';
import { WaitingLine } from '../WaitingLine';
import { useDocked, type LiveDock } from '../transcript/liveLine';
import { FieldBoundary } from './FieldBoundary';
import type { TaskHistory } from './useTaskHistory';

const NO_WAITING: Interaction[] = [];

export function TaskDock({
  session,
  viewed,
  line,
  counts,
  showCounts,
  countsHidden,
  onOpenSection,
  history,
  scroller,
  replied,
  onWork,
  onThread,
  liveDock,
  fault,
  children,
}: Readonly<{
  session: SessionDetail;
  /** The subagent shown in the Thread's place. */
  viewed: Subagent | undefined;
  line: Line | null;
  counts: WorkCounts;
  showCounts: boolean;
  countsHidden: boolean;
  onOpenSection: (section: WorkSection) => void;
  history: TaskHistory;
  scroller: RefObject<HTMLElement | null>;
  /** The owner answered here and did not work on since. */
  replied: boolean;
  onWork: () => void;
  onThread: () => void;
  /** The live line, which the message field shows: while it is there, it has the counts too. */
  liveDock: LiveDock;
  /** Why the conversation shows only its plain text. */
  fault: Fault | null;
  children: ReactNode;
}>) {
  const live = !!useDocked(liveDock).now;
  const asks = !viewed && session.interactions.some(awaitsUser);
  return (
    // A press here leaves the side panels open: the next message or command about them is typed here.
    <div onInput={onWork}>
      {/* Without a line of counts, the way to the next thread stands over the foot of the conversation, which does not move. */}
      <div className="relative flex min-h-3 items-center gap-2 not-has-data-count-line:[&>[data-next-thread]]:absolute max-sm:flex-wrap max-sm:has-data-next-thread:[&_[data-counts]]:hidden max-sm:has-data-status:[&_[data-next-thread]]:max-w-1/2">
        <CountLine
          line={line}
          session={session}
          counts={counts}
          showCounts={showCounts && !live}
          hidden={countsHidden}
          onOpen={onOpenSection}
        />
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
      {/* A low pane, such as a phone held sideways, has no room for both: the lines are back after the answer. */}
      <div className={cn(asks && '[@container_(height<20rem)]:hidden')}>
        <PageNotices />
      </div>
      <FieldBoundary session={session}>{children}</FieldBoundary>
    </div>
  );
}
