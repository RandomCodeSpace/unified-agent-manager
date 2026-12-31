import { memo, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MessageRail } from '@nodaic/chat';
import type { SessionDetail } from '../../api';
import { messageStart, othersMessages, ownMessages } from '../../lib/ownMessages';
import { isRealUserTurn } from '../../lib/turnState';
import { useSameList } from '../../lib/useSameList';
import { clockTime } from '../common';
import { useStableHandlers } from '../composer/stable';
import type { TaskHistory } from './useTaskHistory';

const Rail = memo(MessageRail);

/**
 * Beside this list, the rail shows only from 56rem on. Its marks stand in the side of the text, so that 36rem are enough
 * for a pointer, as in the other `Conversation` of Nodaic: from there on, its place counts as wide.
 */
const PLACE = 'pointer-fine:left-auto pointer-fine:w-[max(100%,min(56rem,(100%-36rem)*9999))]';

/** "16:42", "yesterday 16:42", "28 Sep 16:42", in the browser's locale. */
function sentAt(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return clockTime(at);
  if (days === 1) return `yesterday ${clockTime(at)}`;
  const date = at.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
  return `${date} ${clockTime(at)}`;
}

/** How often the mark follows a scroll, in milliseconds. */
const FOLLOWS = 100;

/** The owner's message that the reader is at. It is read while the conversation scrolls. */
function useMessageInView(view: RefObject<HTMLElement | null>, read: () => string | undefined) {
  const [id, setId] = useState<string>();
  const look = useEffectEvent(() => setId((last) => read() ?? last));
  useEffect(() => {
    const box = view.current;
    if (!box) return;
    let timer = 0;
    const scrolled = () => {
      timer ||= window.setTimeout(() => {
        timer = 0;
        look();
      }, FOLLOWS);
    };
    scrolled();
    box.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      window.clearTimeout(timer);
      box.removeEventListener('scroll', scrolled);
    };
  }, [view]);
  return id;
}

/**
 * The rail of the user's messages beside the conversation. It is given only what changes with a message: a streamed
 * word draws nothing here.
 */
export function OwnMessagesRail({
  session,
  view,
  history: { conversation, jump, jumpToMessage },
}: Readonly<{
  session: SessionDetail;
  /** The box that scrolls. */
  view: RefObject<HTMLElement | null>;
  history: TaskHistory;
}>) {
  // Each step of a turn gives a new index and new timings: the lists stay the same until a message comes or goes.
  // A streamed word gives new items alone, so only the lists made of them are made again.
  const index = session.history_index ?? session.items;
  const loaded = useSameList(useMemo(() => index.filter(isRealUserTurn), [index]));
  const said = useSameList(useMemo(() => session.items.filter(isRealUserTurn), [session.items]));
  const others = useSameList(useMemo(() => othersMessages(session.turn_timings), [session.turn_timings]));
  const own = useMemo(
    () => ownMessages(session.outline, loaded, others, said),
    [session.outline, loaded, others, said],
  );
  const messages = useMemo(
    () => own.map(({ id, text, time }) => ({ id, text: text || 'A message without text', time: sentAt(time) })),
    [own],
  );
  const list = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    list.current = view.current?.firstElementChild as HTMLElement | null;
  }, [view]);
  const inView = useMessageInView(view, () => conversation.current?.message());
  // A message that UAM or another agent sent has no mark: the one before it has.
  const at = session.items.find((item) => item.id === inView)?.time;
  const present = at ? own.findLast((one) => Date.parse(one.time) <= Date.parse(at)) : undefined;
  const stable = useStableHandlers({
    onGo: jumpToMessage,
    // Asked for one message as its card opens: the reply tells two like questions apart.
    preview: (id: string) => messageStart(session.items, id),
  });
  return (
    <Rail
      className={PLACE}
      messages={messages}
      view={view}
      list={list}
      atEnd={!jump}
      present={jump ? present?.id : own.at(-1)?.id}
      onGo={stable.onGo}
      preview={stable.preview}
    />
  );
}
