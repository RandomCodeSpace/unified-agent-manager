import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

export type ThreadViews = typeof import('../components/behindHome');
let here: ThreadViews | null = null;
/** Whether it is here already. */
export const codeHere = () => !!here;
export const loadThreadViews = (): Promise<ThreadViews> => import('../components/behindHome').then((m) => (here = m));

/**
 * What Home does not show (components/behindHome.ts), above all the code of a Thread, open or new: the largest part of
 * the app, and off the first load. It comes in at once for a view or a dialog that waits for it (`wanted` names it), else
 * as soon as the page is up (`loaded`) and idle, so the first Thread opens as fast as the next. Once here it is rendered
 * directly: a lazy wrapper would hold the first Thread for React's fallback throttle (about 300 ms).
 *
 * A load that fails is tried again when another view waits, when the connection changes, and on `retry`. A dialog
 * (`dialog`: one waits) shows nothing before its code is here, so it has no place for Try again: a try for it asks twice.
 * `onLost` is told when a dialog's try failed, and when a retry failed with the service there: it may have a new
 * version, whose files have other names. `failed`: a view waits, its last try failed and none runs.
 */
export function useThreadViews(
  {
    wanted,
    dialog,
    loaded,
    connected,
    onLost,
  }: { wanted: string | null; dialog: boolean; loaded: boolean; connected: boolean; onLost: () => void },
  load = loadThreadViews,
) {
  const [views, setViews] = useState(here);
  const waits = !!wanted || dialog;
  // What a try is for. A press counts for the view and the connection it was made on.
  const cause = (waits || loaded) && `${wanted ?? ''} ${dialog} ${connected}`;
  const [press, setPress] = useState({ cause: '', n: 0 });
  const presses = press.cause === cause ? press.n : 0;
  const attempt = cause && `${cause} ${presses}`;
  const [tried, setTried] = useState({ attempt, failed: false });
  // The same view can wait another time: what an older try for it said is over.
  if (tried.attempt !== attempt) setTried({ attempt, failed: false });
  useEffect(() => {
    if (views || !attempt) return;
    let over = false;
    const run = () =>
      void (dialog ? load().catch(() => load()) : load()).then(setViews, () => {
        // A newer try speaks for itself.
        if (over) return;
        setTried({ attempt, failed: true });
        if (dialog || (presses && connected)) onLost();
      });
    if (waits) {
      run();
      return () => {
        over = true;
      };
    }
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1000));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(run);
    return () => {
      over = true;
      cancel(handle);
    };
  }, [views, attempt, waits, dialog, presses, connected, onLost, load]);
  const retry = useCallback(() => setPress((p) => ({ cause: cause || '', n: p.n + 1 })), [cause]);
  return { views, failed: !!wanted && tried.failed, retry };
}

/**
 * A dialog or a list whose code is still on its way was asked for where the page was then: a move to another `place` drops
 * it, and so does Esc, which does nothing else meanwhile. `here`: the code is there, and the dialog on screen closes by itself.
 */
export function useDropWaiting({
  waits,
  here,
  place,
  drop,
}: {
  waits: boolean;
  here: boolean;
  place: string;
  drop: () => void;
}) {
  const end = useEffectEvent(drop);
  // The code can come in the same picture as the move: what waited before it was asked for at the old place.
  const before = useRef({ waits, here, place });
  useEffect(() => {
    const was = before.current;
    before.current = { waits, here, place };
    if (was.place !== place && !was.here && (was.waits || !here)) end();
  }, [waits, here, place]);
  useEffect(() => {
    if (!waits || here) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      end();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [waits, here]);
}
