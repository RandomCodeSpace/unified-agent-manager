// What floats over the pane under its header: UAM was updated, and the offer of notifications; and the short messages.
import { useEffect, type RefObject } from 'react';
import { CornerNotice } from '@nodaic/ui';
import { usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import { bringBack, type PutAway } from '../../lib/undo';
import type { useRunTask } from '../../lib/useRunTask';
import type { PageCode } from '../../lib/usePageCode';
import type { useThreadTitle } from '../../lib/useThreadTitle';
import type { ThreadViews } from '../../lib/useThreadViews';
import { Button } from '../ui/button';

function Offer({ views, onError }: Readonly<{ views: ThreadViews; onError: (notice: string | null) => void }>) {
  const sessions = usePage((s) => s.sessions);
  const connected = usePage((s) => s.connection === 'connected');
  return <views.NotifyOffer sessions={sessions} connected={connected} onError={onError} />;
}

export function FloatingNotices({
  area,
  updated,
  titleToasts,
  lastPutAway,
  covered,
  tasks: { busyTasks, runTask },
  setNotice,
  code: { views, retryViews },
}: Readonly<{
  area: RefObject<HTMLElement | null>;
  /** A newer version of UAM waits for a Reload. */
  updated: boolean;
  titleToasts: ReturnType<typeof useThreadTitle>['titleToasts'];
  /** The thread that was just settled or archived. */
  lastPutAway: PutAway | null;
  /** The sidebar lies over the page. */
  covered: boolean;
  tasks: ReturnType<typeof useRunTask>;
  setNotice: (notice: string | null) => void;
  /** The messages are in the code that comes once the page is up. */
  code: PageCode;
}>) {
  const refreshing = usePane((pane) => pane.refreshing);
  // Undo has a short time: code that did not come is asked for again at once.
  const wanted = !!lastPutAway && !views;
  useEffect(() => {
    if (wanted) retryViews();
  }, [wanted, retryViews]);
  const undo = (last: PutAway) => {
    let missed: string | undefined;
    const back = async () => {
      const done = await bringBack(last);
      missed = done.missed;
      return done.back;
    };
    void runTask(last.was.id, back, 'bring the thread back').then(
      () => missed && setNotice(missed),
      () => {},
    );
  };
  return (
    <div className="pointer-events-none absolute top-14 left-1/2 z-30 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col items-center gap-2 *:pointer-events-auto">
      {updated && (
        // `static` keeps it in this stack: in the corner it would lie over the composer.
        <CornerNotice
          title="UAM was updated."
          className="static"
          actions={
            <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        />
      )}
      {views && (
        <>
          <Offer views={views} onError={setNotice} />
          <views.Toasts
            area={area}
            putAway={lastPutAway}
            busy={!!lastPutAway && !!busyTasks[lastPutAway.was.id]}
            onUndo={undo}
            titles={titleToasts.toasts}
            onTitlesTold={titleToasts.told}
            refreshing={refreshing}
            covered={covered}
          />
        </>
      )}
    </div>
  );
}
