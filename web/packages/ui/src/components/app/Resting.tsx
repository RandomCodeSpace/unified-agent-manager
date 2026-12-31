// A part of the page that stays ready while another one has its place: the list of threads beside a thread while Home
// shows, and Home behind a thread.
import { memo, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Page, useStore } from '../../lib/page';
import { useVisit, Visit } from '../../lib/visit';
import { pageAtRest } from '../../state/pageStore';
import { Contained } from '../VisualBoundary';

/**
 * It is made when it is first needed. At rest it draws nothing, and the browser keeps its styles and its places without
 * any work for them: as it comes back, only what is new since then is drawn.
 */
export const Resting = memo(
  function Resting({
    rests,
    what,
    className,
    children,
  }: Readonly<{
    rests: boolean;
    /** Its name in the line that stands in its place when it could not be shown. */
    what: string;
    className: string;
    children: ReactNode;
  }>) {
    const store = useStore();
    /** It can stand in a part that rests itself: both count. */
    const around = useVisit();
    const [now, setNow] = useState({ rests: true, page: store, visit: 0 });
    if (now.rests !== rests)
      setNow({ rests, page: rests ? pageAtRest(store) : store, visit: now.visit + (rests ? 0 : 1) });
    if (!now.visit) return null;
    return (
      <div
        className={cn(className, rests && '[content-visibility:hidden]')}
        inert={rests}
        aria-hidden={rests || undefined}
      >
        <Page value={now.page}>
          <Visit value={around + now.visit}>
            {/* One that failed is tried again at the next visit. */}
            <Contained what={what} of={now.visit}>
              {children}
            </Contained>
          </Visit>
        </Page>
      </div>
    );
  },
  (was, is) => was.rests && is.rests,
);
