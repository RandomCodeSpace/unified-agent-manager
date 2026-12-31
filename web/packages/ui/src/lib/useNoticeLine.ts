// The red line that says what failed ("Could not …"), and the quiet one that says what a person can miss, until it is
// dismissed, another view opens or a next request starts (components/app/PageNotices.tsx shows them).
import { useCallback, useState, type SetStateAction } from 'react';
import { usePage } from './page';

/** Also on Home when the thread that was open is not there any more. */
export const LINK_GONE = 'The thread of this link was deleted, or it is on another computer.';

export function useNoticeLine() {
  const [notice, setRed] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const setNotice = useCallback((next: SetStateAction<string | null>) => {
    setRed(next);
    setSaid(null);
  }, []);
  // The notice that a new Thread's first message was not sent: a later message that Thread takes clears it, and only it.
  // `rest` is what the notice said besides, such as the fall back to Safe, which stays.
  const [firstSendNotice, setFirstSendNotice] = useState<{ task: string; text: string; rest: string | null } | null>(
    null,
  );
  const taken = usePage((s) => {
    const status = firstSendNotice && s.detail?.id === firstSendNotice.task && s.detail.last_submission?.status;
    return status === 'accepted' || status === 'queued';
  });
  if (firstSendNotice && taken) {
    setFirstSendNotice(null);
    setRed((n) => (n === firstSendNotice.text ? firstSendNotice.rest : n));
  }
  const onGone = useCallback(() => setSaid(LINK_GONE), []);
  return { notice, setNotice, said, setSaid, onGone, setFirstSendNotice };
}
