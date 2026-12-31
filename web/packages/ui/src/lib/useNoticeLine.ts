// The red line above the pane that says what failed ("Could not …"), until it is dismissed or another view opens.
import { useState } from 'react';
import { usePage } from './page';

export function useNoticeLine() {
  const [notice, setNotice] = useState<string | null>(null);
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
    setNotice((n) => (n === firstSendNotice.text ? firstSendNotice.rest : n));
  }
  return { notice, setNotice, setFirstSendNotice };
}
