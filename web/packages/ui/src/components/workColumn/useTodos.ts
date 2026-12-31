import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionDetail, type TodoHistory, type TurnTiming } from '../../api';
import { arrive } from '../../lib/arrive';
import { subagentName } from '../../lib/subagents';
import { sameData } from '../../lib/sameProps';
import { keptMap } from '../../lib/kept';

/** `next`, or the value kept from before while it says the `same`: what is built on every frame stays one reference. */
export function useSame<T>(next: T, same: (a: T, b: T) => boolean = sameData): T {
  const [kept, setKept] = useState(() => next);
  if (Object.is(kept, next) || same(kept, next)) return kept;
  setKept(() => next);
  return next;
}

/** The turns of a Thread by what the todo lists read of them: a turn's tokens and times of waiting change without them. */
const sameTurns = (a: readonly TurnTiming[] = [], b: readonly TurnTiming[] = []) =>
  a.length === b.length &&
  a.every((t, i) => {
    const u = b[i];
    return (
      t === u ||
      (t.id === u.id &&
        t.started_at === u.started_at &&
        t.ended_at === u.ended_at &&
        t.user_item_id === u.user_item_id &&
        sameData(t.todo, u.todo))
    );
  });

const sameNames = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) =>
  a.size === b.size && [...a].every(([id, name]) => b.get(id) === name);

/** The todo lists uam kept for a Thread (`todoHistory`): read when `want` changes to a non-empty key, and on `read()`; `reading` until those of `want` are here. */
export function useTodoRecords(sessionId: string, want: string) {
  const api = useApi();
  const [history, setHistory] = useState<{ id: string; want: string; data?: TodoHistory; error?: string } | null>(null);
  const reading = useRef<AbortController | null>(null);
  const read = useCallback(() => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    api.todoHistory(sessionId, controller.signal).then(
      (data) => arrive(() => controller.signal.aborted || setHistory({ id: sessionId, want, data })),
      (err: unknown) =>
        arrive(() => controller.signal.aborted || setHistory({ id: sessionId, want, error: describeError(err) })),
    );
  }, [api, sessionId, want]);
  useEffect(() => () => reading.current?.abort(), []);
  useEffect(() => {
    if (want) read();
  }, [want, read]);
  const kept = history?.id === sessionId ? history : null;
  return { kept, read, reading: !!want && kept?.want !== want };
}
export type TodoRecords = ReturnType<typeof useTodoRecords>['kept'];

/** What is unfolded under Earlier turns: the fold itself and in it one turn, by its prompt's timing. `asked`: the turn a link opens, until it is in view. */
export interface EarlierOpen {
  open: boolean;
  turn?: string;
  asked?: string;
}

/** Each Thread's. */
const earlierKept = keptMap<EarlierOpen>(100);

function useEarlierOpen(sessionId: string): [EarlierOpen, (next: EarlierOpen) => void] {
  const [open, setOpen] = useState(() => earlierKept.get(sessionId) ?? { open: false });
  const set = useCallback(
    (next: EarlierOpen) => {
      earlierKept.set(sessionId, { ...next, asked: undefined });
      setOpen(next);
    },
    [sessionId],
  );
  return [open, set];
}

/**
 * The Thread's current todo list for the column (the live one, else, a closed Thread's, the last one uam kept), with
 * the turn timings the lists read and the kept records, each kept while what it shows is unchanged.
 */
export function useCurrentTodos(session: Pick<SessionDetail, 'id' | 'turn_activity' | 'turn_timings' | 'subagents'>) {
  const live = session.turn_activity?.todos;
  const known = live?.known && live.counts.total ? live : undefined;
  const timings = useSame(session.turn_timings, sameTurns);
  const turns = (timings ?? []).filter((t) => t.todo?.total).length;
  const [earlierOpen, onEarlierOpen] = useEarlierOpen(session.id);
  const records = useTodoRecords(
    session.id,
    (!known || earlierOpen.open || earlierOpen.asked) && turns ? String(turns) : '',
  );
  const kept = records.kept?.data?.live;
  const { subagents } = session;
  const names = useSame(
    useMemo(() => new Map(subagents.map((a) => [a.id, subagentName(a)])), [subagents]),
    sameNames,
  );
  return {
    view: known ?? (kept?.known && kept.counts.total ? kept : undefined),
    timings,
    records: records.kept,
    readRecords: records.read,
    reading: records.reading,
    names,
    earlierOpen,
    onEarlierOpen,
  };
}
