import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type UIEvent } from 'react';
import type { ChangeFile, SessionSummary } from '../../api';
import { turnFile } from '../../lib/review';

/** What Changes opens on: a turn's edited files (its first one opened), or one file and line to comment on (Lens). */
export interface ChangesTurn {
  files: string[];
  latest: boolean;
  at: number;
  /** A new-side line of the first file whose comment box opens. */
  line?: number;
}

/** Where the list of Changes was left in a Thread: the next open from the header scrolls back to it. */
export interface ChangesPlace {
  scrollTop: number;
}

/** Scrolls `el` back to `top` while its content grows in over the next frames (diff slices, a late image), until it holds or the reader scrolls. */
export function restoreScroll(el: HTMLElement, top: number): () => void {
  let frame = 0,
    tries = 0,
    last = -1;
  const apply = () => {
    if (last >= 0 && el.scrollTop !== last) return;
    el.scrollTop = top;
    last = el.scrollTop;
    if (last < top && tries++ < 30) frame = requestAnimationFrame(apply);
  };
  apply();
  return () => cancelAnimationFrame(frame);
}

/** Which files the list shows and which one is open: the filter, the steps through the list, a turn's ask, and the list's place. */
export function useShownFile({
  session,
  loaded,
  files,
  turn,
  memory,
}: Readonly<{
  session: SessionSummary;
  /** Whether the list is there, so that a file missing from it has left it. */
  loaded: boolean;
  files: ChangeFile[];
  turn: ChangesTurn | null;
  memory?: RefObject<ChangesPlace | null>;
}>) {
  const committedCount = files.filter((f) => f.committed === 'committed').length;
  // Files whose whole change is committed go below the rest, which still need a look; the filter narrows to one group.
  const [filter, setFilter] = useState<'all' | 'open' | 'committed'>('all');
  const groups = useMemo(() => {
    if (!committedCount) return [{ key: 'all' as const, files }];
    const pending = files.filter((f) => f.committed !== 'committed'),
      done = files.filter((f) => f.committed === 'committed');
    return [
      ...(filter !== 'committed' && pending.length ? [{ key: 'open' as const, files: pending }] : []),
      ...(filter !== 'open' && done.length ? [{ key: 'committed' as const, files: done }] : []),
    ];
  }, [files, committedCount, filter]);
  const listed = useMemo(() => groups.flatMap((g) => g.files), [groups]);

  // The list stays on top (beside the diff when expanded) and one change is always open under it: the file chosen,
  // else the first listed. `picked`: the reader chose it, not a turn's ask.
  const [opened, setOpened] = useState<{ id: string; path: string; picked?: boolean } | null>(null);
  // The session whose list is shown alone: Back on a phone left the file chosen in it.
  const [alone, setAlone] = useState('');
  const chosen = opened?.id === session.id ? listed.findIndex((f) => f.path === opened.path) : -1;
  const at = chosen >= 0 ? chosen : listed.length && alone !== session.id ? 0 : -1;
  const openFile = at >= 0 ? listed[at] : null;
  // A file that left the list is let go: the first listed opens in its place.
  if (opened && (opened.id !== session.id || (loaded && chosen < 0))) setOpened(null);
  const show = (path: string) => {
    if (!listed.some((f) => f.path === path)) setFilter('all');
    setOpened({ id: session.id, path, picked: true });
    setAlone('');
    used();
  };
  // A turn's ask: its first listed file opens.
  const target = turn
    ? turnFile(
        files.map((f) => f.path),
        turn.files,
      )
    : null;
  const [shown, setShown] = useState<{ at: number; path: string } | null>(null);
  // Leaving the file ends the ask: its comment box does not open again on the next visit.
  const used = () => setShown((s) => s && { ...s, path: '' });
  if (turn && target && shown?.at !== turn.at) {
    setShown({ at: turn.at, path: target });
    setFilter('all');
    setOpened({ id: session.id, path: target });
  }
  const body = useRef<HTMLDivElement>(null);
  // From the file the reader chose back to the list, on its row; null when there is no such step.
  const toList =
    chosen >= 0 && opened?.picked && listed.length > 1
      ? () => {
          body.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
          setOpened(null);
          setAlone(session.id);
        }
      : null;
  const [left] = useState(() => (turn ? null : (memory?.current ?? null)));
  const scrolled = useRef(left?.scrollTop ?? 0);
  const keepPlace = (e: UIEvent<HTMLElement>) => {
    scrolled.current = e.currentTarget.scrollTop;
  };
  useEffect(
    () => () => {
      if (memory) memory.current = { scrollTop: scrolled.current };
    },
    [memory],
  );
  const filePath = openFile?.path;
  useLayoutEffect(() => {
    const el = body.current;
    if (el && files.length) return restoreScroll(el, scrolled.current);
  }, [files.length]);
  useLayoutEffect(() => {
    if (filePath) body.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [filePath]);
  // At an end of the list a step button reads disabled and keeps its tip and its focus.
  const step = (by: number) => {
    if (listed[at + by]) show(listed[at + by].path);
  };
  // The line whose comment box opens, while the ask holds.
  const draftLine =
    turn?.line !== undefined && shown?.at === turn.at && shown.path === openFile?.path ? turn.line : undefined;
  return {
    filter,
    setFilter,
    groups,
    listed,
    committedCount,
    at,
    openFile,
    show,
    toList,
    step,
    draftLine,
    body,
    keepPlace,
  };
}
