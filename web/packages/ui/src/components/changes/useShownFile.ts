import { useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import type { ChangeFile, SessionSummary } from '../../api';
import { markPlace, type PanelPlace } from '../../lib/panelTabs';
import { restoreScroll } from '../../lib/restoreScroll';
import { turnFile } from '../../lib/review';

/** What Changes opens on: a turn's edited files (its first one opened), or one file and line to comment on (Lens). */
export interface ChangesTurn {
  files: string[];
  latest: boolean;
  at: number;
  /** A new-side line of the first file whose comment box opens. */
  line?: number;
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
  /** Where the reader left Changes; written as they read on. */
  memory: PanelPlace;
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
  const [opened, setOpened] = useState<{ id: string; path: string; picked?: boolean } | null>(() =>
    memory.file ? { id: session.id, path: memory.file } : null,
  );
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
  // An ask followed before this panel was drawn anew is not followed again.
  const [shown, setShown] = useState<{ at: number; path: string } | null>(() =>
    memory.turn ? { at: memory.turn, path: '' } : null,
  );
  // Leaving the file, or the comment box that opens, ends the ask: the box does not open again on the next visit.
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
  const keepPlace = (e: UIEvent<HTMLElement>) => {
    markPlace(memory, { top: e.currentTarget.scrollTop });
  };
  const filePath = openFile?.path;
  const followed = shown?.at;
  useEffect(() => {
    if (!loaded) return;
    if (memory.file !== filePath) markPlace(memory, { file: filePath, diff: undefined });
    markPlace(memory, { turn: followed });
  }, [memory, loaded, filePath, followed]);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && files.length) return restoreScroll(el, memory.top);
  }, [memory, files.length]);
  // Once per file: back from another tab the list is where the reader left it, also away from the open file.
  const sought = useRef(memory.file);
  useLayoutEffect(() => {
    if (!filePath || sought.current === filePath) return;
    sought.current = filePath;
    body.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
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
    used,
    body,
    keepPlace,
  };
}
