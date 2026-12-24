// The end of a turn: the moment its steps fold in the conversation, a little before the thread's state says so.

import { useState } from 'react';
import type { Item, SessionDetail } from '../../api';
import { isRealUserTurn } from '../../lib/turnState';

export function useTurnOver(session: SessionDetail, working: boolean, liveItems: Item[]): boolean {
  // The turn's timing ends a moment before the state flips: once the timing this page saw running ends, the transcript
  // folds the turn then, not twice. Keyed, since at a turn's start the last timing is the previous turn's, already ended.
  const lastTiming = session.turn_timings?.at(-1);
  const [runningTiming, setRunningTiming] = useState<string>();
  if (!working && runningTiming) setRunningTiming(undefined);
  else if (working && lastTiming && !lastTiming.ended_at && lastTiming.id !== runningTiming)
    setRunningTiming(lastTiming.id);
  // A prompt begun since its end starts the next turn: the queue's next is sent with the state never seen turning.
  return (
    working &&
    !!lastTiming?.ended_at &&
    lastTiming.id === runningTiming &&
    !liveItems.some((item) => isRealUserTurn(item) && !(Date.parse(item.time) < Date.parse(lastTiming.ended_at!)))
  );
}
