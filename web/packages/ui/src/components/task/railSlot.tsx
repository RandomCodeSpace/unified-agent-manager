import { memo, useMemo, type RefObject } from 'react';
import type { Item, SessionDetail } from '../../api';
import { drawnTurns, othersMessages, ownMessages } from '../../lib/ownMessages';
import { isRealUserTurn } from '../../lib/turnState';
import { useLateCode } from '../../lib/useLateCode';
import { useMedia } from '../common';
import { useStableHandlers } from '../composer/stable';
import { useSameList } from '../transcript/shared';

const loadRail = () => import('./MessageRail').then((m) => ({ MessageRail: memo(m.MessageRail) }));

/** From this many messages of the user on, the rail helps. */
const FROM = 8;
/** A mouse, and the 24px gutter that the transcript has from `md` on (`md:px-6`, index.css). */
const ROOM = '(pointer: fine) and (min-width: 960px)';

/**
 * The rail of the user's messages beside the conversation, when there is room for it and something to find. It is
 * given only what changes with a message: a streamed word draws nothing here.
 */
export function RailSlot({
  session,
  items,
  view,
  log,
  atEnd,
  onGo,
}: Readonly<{
  session: SessionDetail;
  /** The items the conversation draws. */
  items: readonly Item[];
  view: RefObject<HTMLElement | null>;
  log: RefObject<HTMLElement | null>;
  atEnd: boolean;
  onGo: (id: string) => Promise<boolean>;
}>) {
  const room = useMedia(ROOM);
  // Each step of a turn gives a new index and new timings: the lists stay the same until a message comes or goes.
  // A streamed word gives new items alone, so only the lists made of them are made again.
  const index = session.history_index ?? session.items;
  const loaded = useSameList(useMemo(() => index.filter(isRealUserTurn), [index]));
  const said = useSameList(useMemo(() => session.items.filter(isRealUserTurn), [session.items]));
  const others = useSameList(useMemo(() => othersMessages(session.turn_timings), [session.turn_timings]));
  const turns = useSameList(useMemo(() => drawnTurns(items), [items]));
  const messages = useMemo(
    () => ownMessages(session.outline, loaded, others, said),
    [session.outline, loaded, others, said],
  );
  // The message whose reply runs on above what is drawn.
  const from = items[0]?.time;
  const above = useMemo(
    () => (from ? messages.list.filter((m) => Date.parse(m.time) <= Date.parse(from)).length - 1 : -1),
    [messages, from],
  );
  const stable = useStableHandlers({ items: () => session.items, onGo });
  // Nobody asked for the rail: a thread whose rail does not come is only without it.
  const rail = useLateCode(room && messages.list.length >= FROM && loadRail);
  return (
    rail && (
      <rail.MessageRail
        messages={messages}
        turns={turns}
        above={above}
        view={view}
        log={log}
        atEnd={atEnd}
        items={stable.items}
        onGo={stable.onGo}
      />
    )
  );
}
