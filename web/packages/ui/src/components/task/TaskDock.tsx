// The foot of the thread, over the end of the conversation: the counts of the work, the way to the next thread that
// waits, schedules, why a jump did not land, a request that is out of view, and the composer (`children`).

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
  children: ReactNode;
}>) {
  return (
    // The floating control plane: the dock overlaps the transcript's foot by 40px and fades it out beneath the composer.
    // A press here leaves the side panels open: the next message or command about them is typed here.
    <div onInput={onWork} className="transcript-dock -mt-10 w-full shrink-0 px-3 pt-10 pb-3 sm:px-4 md:px-6">
      {/* The count line sits just above the composer, in the overlap, so it moves neither; "Jump to bottom" is an arrow at its end. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex h-8 items-center gap-2 px-3 sm:px-4 md:px-6 pointer-coarse:-top-1 pointer-coarse:h-11 *:pointer-events-auto max-sm:has-data-next-thread:[&_[data-counts]]:hidden max-sm:has-data-status:[&_[data-next-thread]]:max-w-1/2">
        <CountLine
          line={line}
          session={session}
          counts={counts}
          showCounts={showCounts}
          hidden={countsHidden}
          error={history.locateError}
          jump={history.jump && !viewed}
          onJump={history.jumpToBottom}
          onOpen={onOpenSection}
        />
        {replied && !viewed && !session.interactions.some(awaitsUser) && (
          <NextThread after={session.id} scroller={scroller} onWork={onWork} />
        )}
        <Schedules snapshot={session.schedules} open={session.open} />
      </div>
      {history.locateError && (
        <div
          ref={history.locateNote}
          tabIndex={-1}
          role="alert"
          className="mb-2 flex items-start gap-2 rounded-md bg-raised py-1.5 pr-1.5 pl-3 text-caption text-warning shadow-raised outline-hidden"
        >
          <span className="min-w-0 flex-1 py-0.5">{history.locateError}</span>
          <Button size="icon-sm" aria-label="Dismiss" className="text-muted" onClick={() => history.setLocateError('')}>
            <X />
          </Button>
        </div>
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
