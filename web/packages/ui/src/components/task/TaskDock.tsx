// The foot of the thread, below the conversation: the counts of the work while no turn runs, the way to the next thread that
// waits, schedules, why a jump did not land, a request that is out of view, and the composer (`children`).

import { Note } from '@nodaic/ui';
import { X } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import type { Interaction, SessionDetail, Subagent } from '../../api';
import { awaitsUser } from '../../lib/transcript';
import { NextThread } from '../NextThread';
import { Schedules } from '../Schedules';
import { CountLine, type Line, type WorkCounts, type WorkSection } from '../StatusLine';
import { WaitingLine } from '../WaitingLine';
import { Button } from '../ui/button';
import { useDocked, type LiveDock } from '../transcript/liveLine';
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
  carded,
  replied,
  onWork,
  onThread,
  liveDock,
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
  /** Whether a request is a card in the conversation. */
  carded: (i: Interaction) => boolean;
  /** The owner answered here and did not work on since. */
  replied: boolean;
  onWork: () => void;
  onThread: () => void;
  /** The live line, which the message field shows: while it is there, it has the counts too. */
  liveDock: LiveDock;
  children: ReactNode;
}>) {
  const live = !!useDocked(liveDock).now;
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
          error={history.locateError}
          onOpen={onOpenSection}
        />
        {replied && !viewed && !session.interactions.some(awaitsUser) && (
          <NextThread after={session.id} scroller={scroller} onWork={onWork} />
        )}
        <Schedules snapshot={session.schedules} open={session.open} />
      </div>
      {history.locateError && (
        <Note ref={history.locateNote} tabIndex={-1} role="alert" tone="warning" className="mb-2">
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">{history.locateError}</span>
            <Button size="icon-sm" aria-label="Dismiss" tone="neutral" onClick={() => history.setLocateError('')}>
              <X />
            </Button>
          </div>
        </Note>
      )}
      {/* A request out of view (a subagent fills the pane, or the conversation is scrolled away) still shows here; Show brings it back. */}
      <WaitingLine
        waiting={
          viewed
            ? session.interactions.filter(awaitsUser)
            : history.jump
              ? session.interactions.filter(carded)
              : NO_WAITING
        }
        subagents={session.subagents}
        onShow={() => {
          if (viewed) onThread();
          history.scrollToBottom();
        }}
      />
      {children}
    </div>
  );
}
