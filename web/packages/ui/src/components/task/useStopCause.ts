// Why the last turn failed or was cut off, for its end line and its card, and the conversation without the error notice
// that says the same.

import { useMemo } from 'react';
import type { Item, SessionDetail, Settings } from '../../api';
import { failureNoticeItem, failureWords } from '../../lib/failureWords';
import { interruptedCall } from '../../lib/transcript';

export function useStopCause(
  session: SessionDetail,
  liveItems: Item[],
  visibleItems: Item[],
  customModels: Settings['custom_models'],
) {
  // A restart cut the turn while a tool call ran: its card offers Run again.
  const cutCall = session.state === 'interrupted' ? interruptedCall(liveItems, session.interrupted_at) : null;
  // The cause in plain words (lib/failure), and any duplicate error notice from this turn folded into its disclosure.
  const why = failureWords(session, liveItems, customModels);
  const failureNotice = !session.history_after ? failureNoticeItem(session, visibleItems) : null;
  const transcriptItems = useMemo(
    () => (failureNotice ? visibleItems.filter((i) => i.id !== failureNotice.id) : visibleItems),
    [visibleItems, failureNotice],
  );
  const failureDetail = session.state === 'failed' ? (failureNotice?.text ?? session.state_detail?.trim() ?? '') : '';
  return { cutCall, why, failureDetail, transcriptItems };
}
