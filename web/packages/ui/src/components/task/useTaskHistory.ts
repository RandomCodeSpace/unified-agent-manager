// The history of a Thread: the pages of it that the conversation reads as the reader comes near an end, and the ways to a
// place in it that can be on a page which is not loaded.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { useApi } from '../../ApiContext';
import { describeError, isStatus, type HistoryPage, type SessionDetail } from '../../api';
import { historyPage } from '../../lib/historyArchive';
import { useStore } from '../../lib/page';
import { keptMap } from '../../lib/kept';
import { mainCall, parentMap } from '../../lib/subagents';
import { windowInteractions } from '../../lib/transcript';
import { findTurn, foundIn, onTurnTarget, takeTurnTarget, turnPage, turnTarget } from '../../lib/turnTarget';
import { type Action, type HistoryRequest } from '../../state';
import type { TranscriptControl } from '../Transcript';
import { useEnds, type Direction } from '../transcript/useEnds';

/**
 * The item each Thread was left at, when that is not its end. Nodaic keeps the exact place, but it cannot go back to one
 * on a page that is not loaded.
 */
const places = keptMap<string>(100);

interface AheadPage {
  page: Promise<HistoryPage | null>;
  controller: AbortController;
}
/** How many pages are read ahead of a reader who goes on, and half of them as a thread opens. Much work can fold into one line, so one page can be very low. */
const AHEAD = 4;
/** How many pages one request of the list brings at most, while none of them has a message of the owner. */
const FOLDED = 8;

/**
 * Whether item `id` comes after the loaded ones: the outline of the whole conversation says when it was. The index holds
 * only the newest items, so it can lack both; it answers for an item that the outline does not list.
 */
function liesAfter({ items, history_index: known = items, outline }: SessionDetail, id: string): boolean {
  const last = items.at(-1);
  if (!last) return false;
  const later = Date.parse(outline?.find((item) => item.id === id)?.time ?? '') - Date.parse(last.time);
  if (later) return later > 0;
  return known.findIndex((item) => item.id === id) > known.findIndex((item) => item.id === last.id);
}

export function useTaskHistory({
  session,
  active,
  snapshotSeq,
  historyGeneration,
  historyRequest,
  dispatch,
  onHistoryReset,
  onClearSince,
}: {
  session: SessionDetail;
  active: boolean;
  snapshotSeq: number;
  historyGeneration: number;
  historyRequest: HistoryRequest | null;
  dispatch: (a: Action) => void;
  onHistoryReset: (id: string) => void;
  onClearSince: () => void;
}) {
  const api = useApi();
  const conversation = useRef<TranscriptControl>(null);
  const [atEnd, setAtEnd] = useState(true);
  const latestSession = useRef(session);
  const store = useStore();
  useLayoutEffect(() => {
    latestSession.current = session;
  }, [session]);
  const [locateError, setLocateError] = useState('');
  // Said where the reader is (above the composer) and focused, so it is heard too.
  const locateNote = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (locateError) locateNote.current?.focus({ preventScroll: true });
  }, [locateError]);

  // A turn to open at goes before the place of the last visit.
  const target = useSyncExternalStore(onTurnTarget, () => turnTarget(session.id));
  /** The place of the last visit while its page is read. */
  const [seeking, setSeeking] = useState(() => {
    const place = target ? undefined : places.get(session.id);
    return place && !session.items.some((item) => item.id === place) ? place : undefined;
  });
  if (target && seeking) setSeeking(undefined);
  const sought =
    target && findTurn(session.items, target, { older: !!session.history_before, newer: !!session.history_after });
  /** Which way to read on for it; a read of its own that failed ends the search. */
  const towards = historyRequest?.error && target?.pages ? undefined : sought?.read;

  const visibleInteractions = useMemo(
    () => windowInteractions(session.items, session.interactions, 0, !!session.history_before, !!session.history_after),
    [session.items, session.interactions, session.history_before, session.history_after],
  );

  const historyAbort = useRef<AbortController | null>(null);
  const historyLive = useRef(active);
  // Resume with the committed window and cursors, never the handler that saw a busy read.
  const waiting = useRef<((resume?: typeof bring) => void) | null>(null);
  const [, wake] = useState(0);
  /** The jumps to a message or an item so far: a newer one ends the one under way. */
  const jumps = useRef(0);
  /** Pages that are here or on their way before the reader needs them, by direction and cursor. They are not in the conversation. */
  const ahead = useRef(new Map<string, AheadPage>());
  /** The page that was given to the conversation and is not drawn yet: until then its cursor is still the one of the session. */
  const given = useRef<string>(undefined);
  useLayoutEffect(() => {
    given.current = undefined;
  }, [session]);
  /** The end that the list asked for and that is not here yet, and one whose read was broken off. */
  const asked = useRef<Direction>(undefined);
  const broken = useRef<Direction>(undefined);
  useLayoutEffect(() => {
    historyLive.current = active;
    const reads = ahead.current;
    return () => {
      historyLive.current = false;
      broken.current = asked.current;
      waiting.current?.();
      waiting.current = null;
      // Without a word about its end, the conversation would wait for this read for good.
      if (historyAbort.current) dispatch({ type: 'history_cancelled', sessionId: session.id });
      historyAbort.current?.abort();
      historyAbort.current = null;
      for (const { controller } of reads.values()) controller.abort();
      reads.clear();
    };
  }, [active, session.id, snapshotSeq, historyGeneration, dispatch]);

  /** Reads the page at `cursor` and the next ones of this direction, `count` in all, as far as they are not here. */
  async function readOn(cursor: string | undefined, direction: Direction, count: number) {
    const reads = ahead.current;
    for (let n = 0; cursor && n < count && historyLive.current; n++) {
      const key = `${direction} ${cursor}`;
      let read = reads.get(key);
      if (!read) {
        const at = cursor;
        const controller = new AbortController();
        const page = historyPage(session.id, '', at, direction, session.epoch, () =>
          api.history(session.id, at, controller.signal, direction),
        ).catch(() => null);
        read = { page, controller };
        reads.set(key, read);
      }
      const page: HistoryPage | null = await read.page;
      if (reads.get(key) !== read) return;
      if (!page) reads.delete(key);
      cursor = (direction === 'older' ? page?.before : page?.after) || undefined;
    }
  }

  /** The page that was read ahead, unless an item that is not on the page changed after it was read; archive items never change. */
  async function aheadPage(key: string): Promise<HistoryPage | null> {
    const page = await ahead.current.get(key)?.page;
    return page && (page.archive || page.seq >= store.now().missedSeq) ? page : null;
  }

  useEffect(() => {
    if (!historyRequest?.loading) return;
    // A page commit may start the next read before passive cleanup runs.
    // Cancel only the controller owned by this request, never that next read.
    const controller = historyAbort.current;
    return () => {
      controller?.abort();
      if (historyAbort.current === controller) historyAbort.current = null;
    };
  }, [historyRequest?.loading, historyRequest?.before, historyRequest?.direction]);

  /** Reads the page at `cursor`; null when there is none, or it did not come. A jump needs it on the page at once (`now`). */
  async function load(cursor: string | undefined, direction: Direction, now = false): Promise<HistoryPage | null> {
    const key = `${direction} ${cursor}`;
    if (!cursor || !historyLive.current || historyAbort.current || historyRequest?.loading || given.current === key)
      return null;
    const commit = (action: Action) => (now ? flushSync(() => dispatch(action)) : dispatch(action));
    const at = { sessionId: session.id, before: cursor };
    const controller = new AbortController();
    historyAbort.current = controller;
    dispatch({ type: 'history_loading', ...at, direction });
    const reads = ahead.current;
    const timeout = window.setTimeout(() => {
      controller.abort();
      reads.get(key)?.controller.abort();
      reads.delete(key);
      dispatch({ type: 'history_failed', ...at, error: 'History took too long to load.' });
    }, 10000);
    try {
      const here = await aheadPage(key);
      // Given up while it waited for that: no other read.
      if (!here && controller.signal.aborted) return null;
      const page =
        here ??
        (await historyPage(session.id, '', cursor, direction, session.epoch, () =>
          api.history(session.id, cursor, controller.signal, direction),
        ));
      // A page that was given up stays for the next time.
      if (controller.signal.aborted) return null;
      reads.delete(key);
      if (session.epoch && page.epoch && session.epoch !== page.epoch) {
        onHistoryReset(session.id);
        return null;
      }
      given.current = key;
      commit({ type: 'history_loaded', ...at, page });
      void readOn(direction === 'older' ? page.before : page.after, direction, AHEAD);
      return page;
    } catch (error) {
      if (controller.signal.aborted) return null;
      dispatch({ type: 'history_failed', ...at, error: `${describeError(error)}.` });
      if (isStatus(error, 409)) onHistoryReset(session.id);
      return null;
    } finally {
      window.clearTimeout(timeout);
      if (historyAbort.current === controller) historyAbort.current = null;
      // A page that landed at once rendered before this: nothing else would let the one that waits go on.
      if (waiting.current) wake((n) => n + 1);
    }
  }
  const cursorOf = (direction: Direction) => (direction === 'older' ? session.history_before : session.history_after);
  /**
   * What the list asks for at an end. All work between two messages is one line, so a page without a message shows nothing
   * new: the list would think that its request is still open, and a scroll would do nothing for a second. So the next page
   * comes along.
   */
  async function readEnd(direction: Direction) {
    let cursor = cursorOf(direction);
    asked.current = direction;
    for (let n = 0; n < FOLDED; n++) {
      const page = await load(cursor, direction);
      if (!page || page.items.some((item) => item.kind === 'user')) break;
      cursor = direction === 'older' ? page.before : page.after;
    }
    if (asked.current === direction) asked.current = undefined;
  }
  // The list does not ask again for a page that it waits for.
  const goOn = useEffectEvent((direction: Direction) => void readEnd(direction));
  useEffect(() => {
    if (!active || !broken.current) return;
    goOn(broken.current);
    broken.current = undefined;
  }, [active, session.id, snapshotSeq, historyGeneration]);
  // The first older pages are here before the reader goes up. The thread itself goes first.
  const readFirst = useEffectEvent(() => {
    // A read under way, or one whose page is not drawn yet, goes on with the next pages itself.
    if (!historyAbort.current && !given.current) void readOn(session.history_before, 'older', AHEAD / 2);
  });
  // Once for each opening: each page that is shown reads the next ones itself.
  const opened = active && session.history !== 'loading' && !!session.history_before;
  useEffect(() => {
    if (!opened) return;
    const timer = window.setTimeout(readFirst, 300);
    return () => window.clearTimeout(timer);
  }, [opened, session.id, snapshotSeq, historyGeneration]);

  // The next scroll up must be able to read this page again.
  const cancelRead = useCallback(() => {
    if (historyAbort.current) {
      waiting.current?.();
      waiting.current = null;
      historyAbort.current.abort();
      historyAbort.current = null;
      dispatch({ type: 'history_cancelled', sessionId: session.id });
    }
  }, [dispatch, session.id]);

  const scrollToBottom = useCallback(() => {
    setSeeking(undefined);
    takeTurnTarget(session.id);
    cancelRead();
    if (session.history_after) flushSync(() => dispatch({ type: 'history_latest', sessionId: session.id }));
    conversation.current?.toEnd();
  }, [cancelRead, dispatch, session.id, session.history_after]);

  useLayoutEffect(() => {
    if (!waiting.current || historyRequest?.loading || historyAbort.current) return;
    waiting.current(historyRequest?.error ? undefined : bring);
    waiting.current = null;
  });

  /**
   * Reads pages until item `id` is loaded, and has them on the page at once; false when the history held does not reach it.
   * `null` brings the first item: every older page. It stops at the page under way, undefined, once it is no longer
   * `wanted`.
   */
  async function bring(id: string | null, wanted = () => true): Promise<boolean | undefined> {
    if (historyRequest?.loading || historyAbort.current) {
      const resume = await new Promise<typeof bring | undefined>((resolve) => {
        waiting.current?.();
        waiting.current = resolve;
      });
      return resume?.(id, wanted);
    }
    let current = latestSession.current;
    const has = (c: SessionDetail) => (id === null ? !c.history_before : c.items.some((item) => item.id === id));
    const direction = id !== null && liesAfter(current, id) ? 'newer' : 'older';
    const visited = new Set<string>();
    while (!has(current) && visited.size < 200) {
      const cursor = direction === 'older' ? current.history_before : current.history_after;
      if (!cursor || visited.has(cursor)) return false;
      visited.add(cursor);
      if (!(await load(cursor, direction, true)) || !wanted()) return undefined;
      current = latestSession.current;
    }
    return has(current);
  }

  // Back in a Thread that was left above its end, at a place that is not loaded any more.
  const readPlace = useEffectEvent((place: string) => bring(place));
  const goBack = useEffectEvent((found?: boolean) => {
    if (!found) conversation.current?.toEnd();
    setSeeking(undefined);
  });
  useEffect(() => {
    if (!seeking || !active || session.history === 'loading') return;
    let current = true;
    void readPlace(seeking).then((found) => current && goBack(found));
    return () => {
      current = false;
    };
  }, [seeking, active, snapshotSeq, historyGeneration, session.history]);
  const keepPlace = useEffectEvent(() => {
    const place = seeking ?? conversation.current?.place();
    if (place) places.set(session.id, place);
    else places.delete(session.id);
  });
  useLayoutEffect(() => () => keepPlace(), [session.id]);
  /**
   * Goes to the call that started a subagent, or to any other item: it stands in the conversation, or in the steps of its
   * turn. For a search (`body`) its content opens too: the words can be in all of its text.
   */
  async function locate(toolCallId: string, body = false) {
    setLocateError('');
    // One another subagent spawned is listed in its top-level ancestor's reply: bring that call in.
    const subagents = latestSession.current.subagents;
    const spawned = parentMap(subagents).get(toolCallId);
    const call = (spawned && mainCall(spawned, subagents)) ?? toolCallId;
    const mine = ++jumps.current;
    const brought = await bring(call, () => jumps.current === mine);
    if (brought === undefined) return;
    if (!brought) {
      setLocateError(
        spawned
          ? 'Where this subagent was spawned is not in the retained history. Open it from Agents in Work.'
          : 'That item is not in the retained history.',
      );
      return;
    }
    setSeeking(undefined);
    // In the middle, so the rows above it (the one that spawned it) stay in sight.
    const how = { to: 'middle', open: body } as const;
    if (!conversation.current?.show(toolCallId, how)) conversation.current?.show(call, how);
  }

  /** Goes to the reply that a message of the owner started ("start": the one before any). */
  async function jumpToReply(key: string) {
    setLocateError('');
    const first = (latestSession.current.history_index ?? latestSession.current.items)[0]?.id;
    const id = key === 'start' ? first : key;
    const found = id ? await bring(id) : false;
    if (found === undefined) return;
    if (found) conversation.current?.showReply(key);
    else setLocateError('That reply is not in the retained history.');
  }

  /** Goes to the owner's message `id`, reading the pages up to it; false when it is not there. */
  async function jumpToMessage(id: string, { signal }: { signal: AbortSignal }): Promise<boolean> {
    setLocateError('');
    takeTurnTarget(session.id);
    const mine = ++jumps.current;
    // A search hit that is picked meanwhile goes before it.
    const wanted = () => !signal.aborted && jumps.current === mine && !turnTarget(session.id);
    const found = await bring(id, wanted);
    if (found === false) setLocateError('That message is not in the retained history.');
    return !!found && wanted();
  }

  /**
   * Goes to the turn a search hit names. While its message is not in the window it reads one page towards it, and the
   * render with that page goes on; so does the one with a newer snapshot, which drops the pages read. A search that read
   * pages in vain ends at the place nearest to the turn; without any, the view stays where it is.
   */
  const goToTurn = useEffectEvent(async (current: () => boolean) => {
    if (towards) {
      // A read under way goes first: the render with its page goes on.
      if (historyAbort.current) return;
      const read = load(cursorOf(towards), towards, true);
      if (!historyAbort.current) return;
      turnPage(session.id, towards);
      const page = await read;
      if (page || !current() || historyAbort.current) return;
    }
    takeTurnTarget(session.id);
    // A step or incoming message has its own place, which can be well past the start of a reply.
    const hit = sought?.id && target ? foundIn(session.items, sought.id, target.found) : undefined;
    if (hit && conversation.current?.searchAtItem(hit.id)) await locate(hit.id, true);
    else if (sought?.id) await jumpToReply(sought.id);
    else if (sought?.near) await locate(sought.near);
  });
  const ready = active && session.history !== 'loading' && !historyRequest?.loading;
  useEffect(() => {
    if (!target || !ready) return;
    let current = true;
    void Promise.resolve().then(() => (current ? goToTurn(() => current) : undefined));
    return () => {
      current = false;
    };
  }, [target, ready, session.items]);
  // A turn not reached when the reader leaves is not gone to at a later visit. A development render that only mounts the
  // Thread twice does not leave it.
  const here = useRef(false);
  useEffect(() => {
    const id = session.id;
    here.current = true;
    return () => {
      here.current = false;
      window.setTimeout(() => here.current || takeTurnTarget(id));
    };
  }, [session.id]);

  /** "Jump to where you stopped": goes to the first of `ids` that the conversation has. The strip has done its job then. */
  function jumpTo(ids: readonly string[]) {
    onClearSince();
    ids.some((id) => conversation.current?.show(id));
  }

  const { older, newer } = useEnds({
    before: session.history_before,
    after: session.history_after,
    request: historyRequest,
    active,
    read: (direction) => void readEnd(direction),
    toStart: () => void bring(null),
  });

  return {
    conversation,
    /** The reader is away from the newest message. */
    jump: !atEnd || !!session.history_after,
    onAtEndChange: (now: boolean) => {
      // When the last page is here, going back to the end does not ask for it.
      if (now && !atEnd && !session.history_after && !seeking && !towards) cancelRead();
      setAtEnd(now);
    },
    seeking: !!seeking || !!towards,
    older,
    newer,
    locateError,
    setLocateError,
    locateNote,
    visibleInteractions,
    scrollToBottom,
    locate,
    jumpToReply,
    jumpToMessage,
    jumpTo,
  };
}
export type TaskHistory = ReturnType<typeof useTaskHistory>;
