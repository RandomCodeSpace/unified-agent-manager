// The "Since you left" line under the header: from the owner's last look to this opening; what happens while they watch
// is seen. Dismissed for this visit.

import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { SessionDetail } from '../../api';
import { SinceYouLeft, away } from '../Finish';

export function useSinceYouLeft(session: SessionDetail, since: string | undefined) {
  const api = useApi();
  const [opened] = useState(() => new Date().toISOString());
  const [sinceMark, setSinceMark] = useState(since);
  // The service counts every item since the mark, not only the page on screen; read again once the record is.
  // The service words it from the turn state too ("still working"), so it is read again when that changes.
  const [sinceSummary, setSinceSummary] = useState<{ text: string; ids: string[] } | null>(null);
  useEffect(() => {
    if (!sinceMark || session.history === 'loading') return;
    const controller = new AbortController();
    api.evidence(session.id, { since: sinceMark, until: opened }, controller.signal).then(
      (ev) => setSinceSummary(ev.since ?? null),
      () => {},
    );
    return () => controller.abort();
  }, [session.id, sinceMark, opened, session.history, session.state, api]);
  return { opened, sinceMark, setSinceMark, sinceSummary };
}

export function SinceLine({
  left: { opened, sinceMark, setSinceMark, sinceSummary },
  onJump,
}: Readonly<{
  left: ReturnType<typeof useSinceYouLeft>;
  /** Brings the first of these items into view. */
  onJump: (ids: string[]) => void;
}>) {
  if (!sinceMark || !sinceSummary) return null;
  return (
    // Level with the conversation below it.
    <div className="@container shrink-0">
      <div className="px-4 pt-2 @xl:px-6">
        <SinceYouLeft
          away={away(sinceMark, Date.parse(opened))}
          text={sinceSummary.text}
          onJump={() => onJump(sinceSummary.ids)}
          onDismiss={() => setSinceMark(undefined)}
        />
      </div>
    </div>
  );
}
