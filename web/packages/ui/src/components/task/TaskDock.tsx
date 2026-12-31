// The foot of the thread, below the conversation: what the turn does now, the counts of the work, the way to the next thread that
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
  livePlace,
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
  /** Where the live line stands: the start of the row over the message field (LivePlace). */
  livePlace: HTMLElement;
  children: ReactNode;
}>) {
  return (
    // A press here leaves the side panels open: the next message or command about them is typed here.
    <div onInput={onWork}>
      {/* The row keeps its height when it is empty, so that the conversation does not move as its lines come and go. */}
      <div className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11 max-sm:flex-wrap max-sm:has-data-next-thread:[&_[data-counts]]:hidden max-sm:has-data-status:[&_[data-next-thread]]:max-w-1/2">
        <div ref={(el) => el?.append(livePlace)} className="contents" />
        <CountLine
          line={line}
          session={session}
          counts={counts}
          showCounts={showCounts}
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
