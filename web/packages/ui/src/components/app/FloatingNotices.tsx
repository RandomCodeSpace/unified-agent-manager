// The notices that float over the pane under its header: UAM was updated, the offer of notifications, a new title,
// Undo of a settle or an archive, and "Refreshing thread…".
import { cn } from '../../lib/cn';
import type { usePutAway } from '../../lib/usePutAway';
import type { useRunTask } from '../../lib/useRunTask';
import type { ThreadViews } from '../../lib/useThreadViews';
import type { TitleToast } from '../../lib/useTitleToast';
import type { State } from '../../state';
import { Dot } from '../common/status';
import { Button, corner } from '../ui/button';
import { UndoLine, bringBack } from '../UndoLine';

export function FloatingNotices({
  state,
  updated,
  titleToast,
  putAway: { lastPutAway, closeUndo },
  covered,
  tasks: { busyTasks, runTask },
  setNotice,
  refreshing,
  NotifyOffer,
}: Readonly<{
  state: State;
  /** A newer version of UAM waits for a Reload. */
  updated: boolean;
  titleToast: TitleToast | null;
  /** The thread that was just settled or archived. */
  putAway: Pick<ReturnType<typeof usePutAway>, 'lastPutAway' | 'closeUndo'>;
  /** The drawer or the sidebar lies over the Undo line. */
  covered: boolean;
  tasks: ReturnType<typeof useRunTask>;
  setNotice: (notice: string | null) => void;
  refreshing: boolean;
  /** Its code comes once the page is up. */
  NotifyOffer: ThreadViews['NotifyOffer'] | undefined;
}>) {
  return (
    <div className="pointer-events-none absolute top-14 left-1/2 z-30 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col items-center gap-2 *:pointer-events-auto">
      {updated && (
        <output
          className={cn(
            'flex items-center gap-3 bg-raised py-1 pr-1 pl-3 text-caption text-body shadow-float animate-fade-in',
            corner.md,
          )}
        >
          <Dot tone="accent" />
          UAM was updated.
          <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </output>
      )}
      {NotifyOffer && (
        <NotifyOffer sessions={state.sessions} connected={state.connection === 'connected'} onError={setNotice} />
      )}
      {/* One polite live region stays mounted; a Regenerate title toast changes its text in place. */}
      <p
        data-title-toast=""
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          titleToast
            ? 'flex min-w-0 items-center gap-2 rounded-full bg-raised px-3 py-1 text-caption text-body shadow-float animate-fade-in'
            : 'sr-only',
        )}
      >
        {titleToast && (
          <>
            <Dot tone={titleToast.kept ? 'muted' : 'success'} />
            <span className="truncate">
              {titleToast.kept ? 'Title kept' : 'Title updated'}
              {titleToast.title && `: ${titleToast.title}`}
            </span>
          </>
        )}
      </p>
      <UndoLine
        last={lastPutAway}
        covered={covered}
        busy={!!lastPutAway && !!busyTasks[lastPutAway.was.id]}
        onClose={closeUndo}
        onUndo={(last) => {
          let missed: string | undefined;
          const undo = async () => {
            const done = await bringBack(last);
            missed = done.missed;
            return done.back;
          };
          void runTask(last.was.id, undo, 'bring the thread back').then(
            () => missed && setNotice(missed),
            () => {},
          );
        }}
      />
      {refreshing && (
        <output className="flex items-center gap-2 rounded-full bg-raised px-3 py-1 text-caption text-muted shadow-float animate-fade-in">
          <Dot tone="accent" /> Refreshing thread…
        </output>
      )}
    </div>
  );
}
