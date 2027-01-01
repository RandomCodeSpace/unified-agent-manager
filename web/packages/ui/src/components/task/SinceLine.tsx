// The "Since you left" line under the header: from the owner's last look to this opening; what happens while they watch
// is seen. Dismissed for this visit.

import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { SessionDetail } from '../../api';
import { usePage, useStore } from '../../lib/page';
import { SinceYouLeft, away } from '../Finish';

interface Props {
  session: SessionDetail;
  /** Brings the first of these items into view. */
  onJump: (ids: string[]) => void;
}

export function SinceLine(props: Readonly<Props>) {
  const since = usePage((s) => s.since);
  // A visit of its own: the next one counts from another time.
  return since && <Since key={since} since={since} {...props} />;
}

function Since({ since, session, onJump }: Readonly<Props & { since: string }>) {
  const api = useApi();
  const { dispatch } = useStore();
  const [opened] = useState(() => new Date().toISOString());
  // The service counts every item since the mark, not only the page on screen; read again once the record is.
  // The service words it from the turn state too ("still working"), so it is read again when that changes.
  const [summary, setSummary] = useState<{ text: string; ids: string[] } | null>(null);
  useEffect(() => {
    if (session.history === 'loading') return;
    const controller = new AbortController();
    api.evidence(session.id, { since, until: opened }, controller.signal).then(
      (ev) => setSummary(ev.since ?? null),
      () => {},
    );
    return () => controller.abort();
  }, [session.id, since, opened, session.history, session.state, api]);
  if (!summary) return null;
  return (
    // Level with the conversation below it.
    <div className="@container shrink-0">
      <div className="px-4 pt-2 @xl:px-6">
        <SinceYouLeft
          away={away(since, Date.parse(opened))}
          text={summary.text}
          onJump={() => onJump(summary.ids)}
          onDismiss={() => dispatch({ type: 'since_read' })}
        />
      </div>
    </div>
  );
}
