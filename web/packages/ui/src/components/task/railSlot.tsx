import { Suspense, lazy, memo, useMemo, type RefObject } from 'react';
import type { Item, SessionDetail } from '../../api';
import { ownMessages } from '../../lib/ownMessages';
import { isRealUserTurn } from '../../lib/turnState';
import { useMedia } from '../common';
import { useStableHandlers } from '../composer/stable';
import { useSameList } from '../transcript/shared';

const MessageRail = lazy(() => import('./MessageRail').then((m) => ({ default: memo(m.MessageRail) })));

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
  // The index changes with the items, not with the text streamed into them.
  const loaded = session.history_index ?? session.items;
  const said = useSameList(session.items.filter(isRealUserTurn));
  const rows = useSameList(items.filter(isRealUserTurn));
  const messages = useMemo(
    () => ownMessages(session.outline, loaded, session.turn_timings, said),
    [session.outline, loaded, session.turn_timings, said],
  );
  const stable = useStableHandlers({ items: () => session.items, onGo });
  if (!room || messages.list.length < FROM) return null;
  return (
    <Suspense fallback={null}>
      <MessageRail
        messages={messages}
        rows={rows}
        view={view}
        log={log}
        atEnd={atEnd}
        items={stable.items}
        onGo={stable.onGo}
      />
    </Suspense>
  );
}
