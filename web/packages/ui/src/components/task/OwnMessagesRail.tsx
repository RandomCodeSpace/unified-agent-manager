import { memo, useMemo } from 'react';
import { MessageRail } from '@nodaic/chat';
import type { Item, SessionDetail } from '../../api';
import { messageStart, othersMessages, ownMessages } from '../../lib/ownMessages';
import { isRealUserTurn } from '../../lib/turnState';
import { clockTime } from '../common';
import { useStableHandlers } from '../composer/stable';
import { useSameList } from '../transcript/shared';

const Rail = memo(MessageRail);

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

/**
 * The rail of the user's messages beside the conversation. It is given only what changes with a message: a streamed
 * word draws nothing here.
 */
export function OwnMessagesRail({
  session,
  first,
  onGo,
}: Readonly<{
  session: SessionDetail;
  /** The first item the conversation draws. */
  first: Item | undefined;
  onGo: (id: string) => Promise<boolean>;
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
    () => own.map((m) => ({ id: rowId(m.id), text: m.text || 'A message without text', time: sentAt(m.time) })),
    [own],
  );
  // The message whose reply runs on above what is drawn.
  const above = first && own.filter((m) => Date.parse(m.time) <= Date.parse(first.time)).at(-1);
  const stable = useStableHandlers({
    onGo: (row: string) => onGo(row.slice(ROW.length)),
    // Asked for one message as its card opens: the reply tells two like questions apart.
    preview: (row: string) => messageStart(session.items, row.slice(ROW.length)),
  });
  return <Rail messages={messages} present={above && rowId(above.id)} onGo={stable.onGo} preview={stable.preview} />;
}

const ROW = 'item-';
const rowId = (id: string) => ROW + id;
