// The short messages at the top of the page: the way back after a Settle or an Archive, how Regenerate title ended, and
// that the thread on screen is read again. Their code comes once the page is up (behindHome.ts).
import { toast, Toaster } from '@nodaic/ui';
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import { taskName } from '../api';
import type { PutAway } from '../lib/undo';
import type { TitleToast } from '../lib/useTitleToast';

/** A shorter wait says nothing. */
const LATE_MS = 300;
/** How long Undo stays. */
const UNDO_MS = 5000;

export function Toasts({
  area,
  putAway,
  busy,
  onUndo,
  titles,
  onTitlesTold,
  refreshing,
  covered,
}: Readonly<{
  area: RefObject<HTMLElement | null>;
  /** The thread that was just settled or archived, while it stays so. */
  putAway: PutAway | null;
  /** Something runs on it. */
  busy: boolean;
  onUndo: (last: PutAway) => void;
  titles: readonly TitleToast[];
  /** They are on the screen now. */
  onTitlesTold: (shown: readonly TitleToast[]) => void;
  /** The thread shows its last copy while the present one comes. */
  refreshing: boolean;
  /** The sidebar lies over the page: nobody has seen a message that comes now, so all wait. */
  covered: boolean;
}>) {
  // Undo that was pressed, and what closes its message.
  const pressed = useRef<PutAway | null>(null);
  const close = useRef(() => {});
  const offer = useEffectEvent((last: PutAway) => {
    pressed.current = null;
    close.current = toast({
      title: last.kind === 'settle' ? 'Settled' : 'Archived',
      // Only spoken: a short message covers less of the conversation.
      description: <span className="sr-only">{taskName(last.was) || 'New thread'}</span>,
      action: {
        label: 'Undo',
        onClick: () => {
          pressed.current = last;
          onUndo(last);
        },
      },
      timeout: UNDO_MS,
    });
  });
  useEffect(() => {
    if (!putAway) return;
    offer(putAway);
    return () => close.current();
  }, [putAway]);
  // The thread is still away after Undo: it failed, so the message comes again. Other work on the thread, such as a new
  // name, does not bring a message back whose time is over.
  useEffect(() => {
    if (!busy && putAway && pressed.current === putAway) offer(putAway);
  }, [putAway, busy]);

  const told = useEffectEvent(onTitlesTold);
  useEffect(() => {
    if (!titles.length) return;
    for (const { kept, title } of titles)
      toast({
        title: kept ? 'Title kept' : 'Title updated',
        description: title,
        tone: kept ? 'neutral' : 'success',
      });
    told(titles);
  }, [titles]);

  useEffect(() => {
    if (!refreshing) return;
    let close = () => {};
    const timer = window.setTimeout(() => {
      close = toast({ title: 'Refreshing thread…', tone: 'info', timeout: 0 });
    }, LATE_MS);
    return () => {
      window.clearTimeout(timer);
      close();
    };
  }, [refreshing]);

  // Under the header of the page, whose title and buttons stay free.
  return <Toaster place="top" area={area} paused={covered} className="my-12" />;
}
