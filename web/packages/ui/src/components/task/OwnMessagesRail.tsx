import { useMemo } from 'react';
import type { SessionDetail } from '../../api';
import { othersMessages, ownMessages } from '../../lib/ownMessages';
import { isRealUserTurn } from '../../lib/turnState';
import { useSameList } from '../../lib/useSameList';
import { clockTime } from '../common';
import { useStableHandlers } from '../composer/stable';
import type { TaskHistory } from './useTaskHistory';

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

export function useOwnMessagesRail(session: SessionDetail, onGo: TaskHistory['jumpToMessage']) {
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
  const stable = useStableHandlers({ onGo });
  return useMemo(() => ({ messages, onGo: stable.onGo }), [messages, stable]);
}
