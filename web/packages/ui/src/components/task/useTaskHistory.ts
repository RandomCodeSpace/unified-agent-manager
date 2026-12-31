import { flash } from '@nodaic/ui';
import {
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
  type TouchEvent,
  type WheelEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { isBehind } from '../../lib/behind';
import { useApi } from '../../ApiContext';
import { describeError, isStatus, type HistoryPage, type Item, type SessionDetail } from '../../api';
import { historyPage } from '../../lib/historyArchive';
import { ACTIVE_ITEMS, boundItems } from '../../lib/historyWindow';
import { editing } from '../../lib/overlays';
import { useStore } from '../../lib/page';
import { mainCall, parentMap } from '../../lib/subagents';
import { transcriptWindowStart, windowInteractions } from '../../lib/transcript';
import { isRealUserTurn } from '../../lib/turnState';
import { findTurn, foundIn, onTurnTarget, takeTurnTarget, turnPage, turnTarget } from '../../lib/turnTarget';
import { type Action, type HistoryRequest } from '../../state';
import { historyRow, placeOf, showPlace, type Place } from '../HistoryAnchor';
import type { LiveDock } from '../transcript/liveLine';
import { keptMap } from '../../lib/kept';

/** Distance from the bottom, in px, under which the view counts as "at the bottom". */
const BOTTOM_SLACK = 32;
/** 2-phase mount: short/legacy threads render in one pass; compact-v1 and long threads paint the bottom viewport first, then fill the rest. The compact count stays under the service's first page (internal/web firstPageItems, 24). */
const INITIAL_MOUNT_ITEMS = 16;
const INITIAL_MOUNT_LEGACY_ITEMS = 60;
const INITIAL_MOUNT_TURNS = 1;
const INITIAL_MOUNT_CHARS = 1200;
/** The most items one older page holds (internal/web historyPageItems). */
const PAGE_ITEMS = 50;

function initialTailStart(items: Item[], floor: number, compactWindow: boolean): number {
  const minItems = compactWindow ? INITIAL_MOUNT_ITEMS : INITIAL_MOUNT_LEGACY_ITEMS;
  if (items.length - floor <= minItems) return floor;
  let turns = 0;
  let chars = 0;
  for (let i = items.length - 1; i > floor; i--) {
    chars += items[i].text?.length ?? 0;
    if (isRealUserTurn(items[i])) {
      turns++;
      if (turns >= INITIAL_MOUNT_TURNS && (chars >= INITIAL_MOUNT_CHARS || items.length - i >= 16)) return i;
    }
  }
  return floor;
}

/** iOS WebKit: a scroll-position write under a finger or during momentum fights the scroller and jumps. */
const TOUCH_WEBKIT = typeof CSS !== 'undefined' && CSS.supports('-webkit-touch-callout', 'none');
/** The gap left above a row the view lands on. */
const LAND_MARGIN = 16;

/** Opens what a button folds. */
function unfold(toggle?: HTMLElement | null) {
  if (toggle?.getAttribute('aria-expanded') === 'false') flushSync(() => toggle.click());
}

/** The place each Thread was left at. One left at its end has none: it opens at its end. */
const places = keptMap<Place>(100);

/** A pinned view's scroll to its foot, only when the foot moved: setting the same offset still costs a scroll pass. */
function follow(el: HTMLElement) {
  if (el.scrollHeight - el.clientHeight - el.scrollTop >= 1) el.scrollTop = el.scrollHeight;
}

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
  compactWindow,
  working,
  active,
  snapshotSeq,
  historyGeneration,
  historyRequest,
  dispatch,
  onHistoryReset,
  scrollerRef,
  liveDock,
  onClearSince,
}: {
  session: SessionDetail;
  compactWindow: boolean;
  working: boolean;
  active: boolean;
  snapshotSeq: number;
  historyGeneration: number;
  historyRequest: HistoryRequest | null;
  dispatch: (a: Action) => void;
  onHistoryReset: (id: string) => void;
  scrollerRef: RefObject<HTMLElement | null>;
  liveDock: LiveDock;
  onClearSince: () => void;
}) {
  const api = useApi();
  const store = useStore();
  /** The reader is away from the bottom. */
  const [jump, setJump] = useState(false);
  /** `jump` as last set: a scroll that does not change it must not schedule a render, which would restart a history page's render under way. */
  const jumpShown = useRef(false);
  const latestSession = useRef(session);
  useLayoutEffect(() => {
    latestSession.current = session;
  }, [session]);
  const [windowReset, setWindowReset] = useState(0);
  const [locateError, setLocateError] = useState('');
  // Said where the reader is (above the composer) and focused, so it is heard too.
  const locateNote = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (locateError) locateNote.current?.focus({ preventScroll: true });
  }, [locateError]);

  // The place to come back to, until the view is there. `seeking` hides the conversation while the pages that hold it are read.
  // A turn to open at goes before it.
  const target = useSyncExternalStore(onTurnTarget, () => turnTarget(session.id));
  const returning = useRef(target ? undefined : places.get(session.id));
  const [seeking, setSeeking] = useState(false);
  const sought =
    target && findTurn(session.items, target, { older: !!session.history_before, newer: !!session.history_after });
  /** Which way to read on for it; a read of its own that failed ends the search. */
  const towards = historyRequest?.error && target?.pages ? undefined : sought?.read;
  /** Whether the reader has moved this view: a scroll of its own (rows taking their height) is not a new place. */
  const moved = useRef(false);
  const atBottom = useRef(!places.has(session.id));
  const log = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  const lastScrollHeight = useRef(0);
  const touching = useRef(false);
  const lastScrollAt = useRef(0);
  const touchY = useRef(0);
  // A landed page moves the view the other way (its rows are anchored), which is not the reader
  // turning back: scrolling loads nothing in the opposite direction until the reader moves that way.
  const landed = useRef<'older' | 'newer' | null>(null);
  const toward = (direction: 'older' | 'newer' | null) => {
    moved.current = true;
    if (landed.current !== direction) landed.current = null;
  };

  // Anchor by ID so incoming output cannot move the beginning while someone reads.
  const [firstVisible, setFirstVisible] = useState<string | undefined>(
    () => session.items[transcriptWindowStart(session.items)]?.id,
  );
  let visibleStart = firstVisible === undefined ? -1 : session.items.findIndex((it) => it.id === firstVisible);
  if (visibleStart < 0) {
    visibleStart = transcriptWindowStart(session.items);
    const next = session.items[visibleStart]?.id;
    if (next !== firstVisible) setFirstVisible(next);
  }
  if (compactWindow) visibleStart = 0;
  const [hydrated, setHydrated] = useState(
    () =>
      places.has(session.id) ||
      initialTailStart(session.items, compactWindow ? 0 : visibleStart, compactWindow) <=
        (compactWindow ? 0 : visibleStart),
  );
  useEffect(() => {
    if (hydrated) return;
    const frame = requestAnimationFrame(() => startTransition(() => setHydrated(true)));
    return () => cancelAnimationFrame(frame);
  }, [hydrated]);
  const renderStart =
    hydrated || session.history_after ? visibleStart : initialTailStart(session.items, visibleStart, compactWindow);
  const visibleItems = useMemo(() => session.items.slice(renderStart), [session.items, renderStart]);
  // The index changes with items, not with the text streamed into them.
  const knownIds = useMemo(() => session.history_index?.map((item) => item.id), [session.history_index]);
  const visibleInteractions = useMemo(
    () =>
      windowInteractions(
        session.items,
        session.interactions,
        renderStart,
        !!session.history_before,
        !!session.history_after,
      ),
    [session.items, session.interactions, session.history_before, session.history_after, renderStart],
  );

  const historyAbort = useRef<AbortController | null>(null);
  const historyLive = useRef(active);
  // Resume with the committed window and cursors, never the handler that saw a busy read.
  const waiting = useRef<((resume?: typeof bring) => void) | null>(null);
  const [, wake] = useState(0);
  /** The jumps to a message or an item so far: a newer one ends the one under way. */
  const jumps = useRef(0);
  const historyRetryAt = useRef(0);
  /** The page before the last one that landed, read as it landed: scrolling on finds it here instead of waiting for the network. */
  const readAhead = useRef<{ before: string; page: Promise<HistoryPage | null>; controller: AbortController } | null>(
    null,
  );
  /** The cursor whose page went to the reducer: until that renders, a handler from an earlier render still offers it. */
  const handed = useRef<string | null>(null);
  useLayoutEffect(() => {
    handed.current = null;
  }, [session.history_before, session.history_after, historyRequest]);
  useLayoutEffect(() => {
    historyLive.current = active;
    return () => {
      historyLive.current = false;
      waiting.current?.();
      waiting.current = null;
      historyAbort.current?.abort();
      historyAbort.current = null;
      readAhead.current?.controller.abort();
      readAhead.current = null;
    };
  }, [active, session.id, snapshotSeq, historyGeneration]);

  /** Starts reading the older page at `before` (a running turn's frames would leave it stale before it is needed). */
  function readOlder(before: string) {
    if (working || readAhead.current?.before === before) return;
    readAhead.current?.controller.abort();
    const controller = new AbortController();
    const page = historyPage(session.id, '', before, 'older', session.epoch, () =>
      api.history(session.id, before, controller.signal, 'older'),
    ).catch(() => null);
    readAhead.current = { before, page, controller };
  }

  /** The page read ahead for `before`, unless a frame changed the transcript's items after it was read (the reducer drops frames for items it does not hold); archive items never change. */
  async function takeReadAhead(before: string, direction: 'older' | 'newer'): Promise<HistoryPage | null> {
    const ahead = readAhead.current;
    readAhead.current = null;
    if (!ahead || direction !== 'older' || ahead.before !== before) {
      ahead?.controller.abort();
      return null;
    }
    const page = await ahead.page;
    return page && (page.archive || page.seq >= store.now().itemSeq) ? page : null;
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

  /** Resolves once no finger is down and the view has stopped moving, so a scroll write or page cannot make iOS WebKit jump. */
  const waitScrollSettled = (signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (signal?.aborted || (!touching.current && performance.now() - lastScrollAt.current > 150)) resolve();
        else window.setTimeout(check, 50);
      };
      check();
    });

  async function loadEarlier(
    before = session.history_before,
    synchronous = false,
    direction: 'older' | 'newer' = 'older',
  ) {
    if (
      !historyLive.current ||
      historyAbort.current ||
      before === handed.current ||
      historyRequest?.loading ||
      Date.now() < historyRetryAt.current
    )
      return null;
    const widen = direction === 'older' && visibleStart > 0 && before === session.history_before;
    // With nothing earlier, the view stays pinned: a conversation emptied for a moment (a rewind's reread) puts it
    // at its top, with nothing to read there, and it must still follow what comes next.
    if (widen || before) atBottom.current = false;
    // Rendering older history may yield between rows (a transition). HistoryAnchor reads the
    // actual visible position immediately before commit and restores it afterward. A parent
    // locate needs its target in the DOM at once, so it commits synchronously.
    const commit: (update: () => void) => void = synchronous ? flushSync : startTransition;
    if (!hydrated && direction === 'older') commit(() => setHydrated(true));
    if (widen && !synchronous) {
      const start = transcriptWindowStart(session.items, visibleStart);
      commit(() => setFirstVisible(session.items[start]?.id));
      return null;
    }
    if (!before) return null;
    const controller = new AbortController();
    historyAbort.current = controller;
    // A page read ahead lands in the same transition, so neither interrupts a render under way.
    const loading = () => dispatch({ type: 'history_loading', sessionId: session.id, before, direction });
    if (synchronous) loading();
    else startTransition(loading);
    const retry = direction === 'newer' ? 'Scroll down to retry.' : 'Scroll up to retry.';
    const timeout = window.setTimeout(() => {
      controller.abort();
      dispatch({
        type: 'history_failed',
        sessionId: session.id,
        before,
        error: `History took too long to load. ${retry}`,
      });
    }, 10000);
    try {
      const page =
        (await takeReadAhead(before, direction)) ??
        (await historyPage(session.id, '', before, direction, session.epoch, () =>
          api.history(session.id, before, controller.signal, direction),
        ));
      if (controller.signal.aborted) return null;
      if (session.epoch && page.epoch && session.epoch !== page.epoch) {
        onHistoryReset(session.id);
        return null;
      }
      if (TOUCH_WEBKIT && !synchronous) {
        window.clearTimeout(timeout);
        await waitScrollSettled(controller.signal);
        if (controller.signal.aborted) return null;
      }
      handed.current = before;
      commit(() => {
        dispatch({ type: 'history_loaded', sessionId: session.id, before, page });
        if (!compactWindow && page.items.length) setFirstVisible(page.items[0].id);
      });
      landed.current = direction;
      if (direction === 'older' && page.before) readOlder(page.before);
      return page;
    } catch (error) {
      if (controller.signal.aborted) return null;
      historyRetryAt.current = Date.now() + 1000;
      dispatch({
        type: 'history_failed',
        sessionId: session.id,
        before,
        error: `${describeError(error)}. ${retry}`,
      });
      if (isStatus(error, 409)) onHistoryReset(session.id);
      return null;
    } finally {
      window.clearTimeout(timeout);
      if (historyAbort.current === controller) historyAbort.current = null;
      // A page that landed at once rendered before this: nothing else would let the one that waits go on.
      if (waiting.current) wake((n) => n + 1);
    }
  }

  const scrollToBottom = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    returning.current = undefined;
    takeTurnTarget(session.id);
    // A read under way ends here, and with it a jump that waits for it: the next scroll up reads the page again.
    if (historyAbort.current) {
      waiting.current?.();
      waiting.current = null;
      historyAbort.current.abort();
      historyAbort.current = null;
      dispatch({ type: 'history_cancelled', sessionId: session.id });
    }
    if (session.history_after)
      flushSync(() => {
        dispatch({ type: 'history_latest', sessionId: session.id });
        setWindowReset((value) => value + 1);
      });
    el.scrollTop = el.scrollHeight;
    lastScrollTop.current = el.scrollTop;
    atBottom.current = true;
    jumpShown.current = false;
    setJump(false);
  }, [dispatch, session.id, session.history_after, scrollerRef]);

  // Follow new content only while the reader is at the bottom; otherwise offer a way back. A frame that left the
  // height alone (a streamed word that fit the line) moves nothing.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (atBottom.current && !session.history_after) follow(el);
    else if (session.history_after || el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK) {
      jumpShown.current = true;
      setJump(true);
    }
  }, [
    session.id,
    session.items,
    session.recent_items,
    session.history_after,
    session.interactions,
    renderStart,
    scrollerRef,
  ]);

  /** A part that closes can bring the end into view, and no scroll says so. */
  const endCame = useEffectEvent((el: HTMLElement) => {
    if (!jumpShown.current || returning.current || session.history_after || !el.clientHeight) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight >= BOTTOM_SLACK) return;
    atBottom.current = true;
    jumpShown.current = false;
    setJump(false);
  });

  // Rows also grow after their own commits (a body arriving, a row expanding); a pinned view follows them.
  useEffect(() => {
    const el = scrollerRef.current,
      content = log.current;
    if (!el || !content) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) follow(el);
      else endCame(el);
    });
    observer.observe(content);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollerRef]);

  // The latest page can be too short to fill the pane (one reply larger than the page before a short item): then
  // nothing scrolls and no scroll reads earlier. Read the page before, one at a time, until the pane can scroll.
  // The view is at its foot and stays pinned there. A pane with no height is not laid out and reads nothing; a
  // failed read waits for the reader to scroll, as its message says. Folded steps draw no row and may never fill
  // the pane, so reading also stops once one more page could push the latest items out of the window.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el || !hydrated || !atBottom.current || !session.history_before || session.history_after || historyRequest)
      return;
    if (!el.clientHeight || el.scrollHeight > el.clientHeight) return;
    if (boundItems(session.items, 'newer', ACTIVE_ITEMS - PAGE_ITEMS).droppedBefore.length) return;
    void loadEarlier();
    atBottom.current = true;
  });

  useLayoutEffect(() => {
    if (!waiting.current || historyRequest?.loading || historyAbort.current || handed.current) return;
    waiting.current(historyRequest?.error ? undefined : bring);
    waiting.current = null;
  });

  /**
   * Page the transcript until item `id` is in the window, synchronously so it is in the DOM at once; false when the history held does not reach it.
   * `null` brings the first item: every older page, then the window widened to its start. It stops at the page under
   * way, undefined, once it is no longer `wanted`.
   */
  async function bring(id: string | null, wanted = () => true): Promise<boolean | undefined> {
    if (historyRequest?.loading || historyAbort.current || handed.current) {
      const resume = await new Promise<typeof bring | undefined>((resolve) => {
        waiting.current?.();
        waiting.current = resolve;
      });
      return resume?.(id, wanted);
    }
    let current = latestSession.current;
    const at = (c: SessionDetail) =>
      id === null ? (c.history_before ? -1 : 0) : c.items.findIndex((item) => item.id === id);
    let index = at(current);
    const direction = id !== null && liesAfter(current, id) ? 'newer' : 'older';
    const visited = new Set<string>();
    while (index < 0 && visited.size < 200) {
      const cursor = direction === 'older' ? current.history_before : current.history_after;
      if (!cursor || visited.has(cursor)) break;
      visited.add(cursor);
      const page = await loadEarlier(cursor, true, direction);
      if (!page) return undefined;
      if (!wanted()) return undefined;
      current = latestSession.current;
      index = at(current);
    }
    if (index < 0) return false;
    if (!hydrated) flushSync(() => setHydrated(true));
    if (!compactWindow && index < visibleStart) {
      atBottom.current = false;
      flushSync(() => setFirstVisible(current.items[transcriptWindowStart(current.items, index + 1)]?.id));
    }
    return true;
  }

  // Back in a Thread left above its end: the view returns to that place in one write, after layout. The cached copy shows
  // it first where it holds it; the fresh one drops all but the newest page, so the pages up to the place are read again.
  const returnToPlace = useEffectEvent(async (current: () => boolean) => {
    const place = returning.current;
    const el = scrollerRef.current,
      content = log.current;
    if (!place || !el || !content || session.history === 'loading') return;
    let row = historyRow(content, place.id);
    if (!row) {
      setSeeking(true);
      if (!active) return;
      const found = await bring(place.id);
      if (!current()) return;
      row = found ? historyRow(content, place.id) : null;
    }
    // Not when a press moved the view meanwhile.
    if (returning.current === place) {
      if (row) showPlace(el, content, row, place.offset);
      else scrollToBottom();
      if (active) returning.current = undefined;
    }
    setSeeking(false);
  });
  useLayoutEffect(() => {
    let current = true;
    void returnToPlace(() => current);
    return () => {
      current = false;
    };
  }, [active, snapshotSeq, historyGeneration, session.history]);
  useLayoutEffect(() => {
    const el = scrollerRef.current,
      id = session.id;
    return () => {
      const place = returning.current ?? (el && !atBottom.current ? placeOf(el) : undefined);
      // A thread that stayed ready goes back to it too: the conversation can have another width by then.
      returning.current = place;
      if (place) places.set(id, place);
      else places.delete(id);
    };
  }, [session.id, scrollerRef]);

  /** On iOS WebKit, resolves once no finger is down and the view has stopped moving: a scroll write then cannot make it jump. */
  async function settle() {
    if (TOUCH_WEBKIT) await waitScrollSettled();
  }

  /** Whether `el` is a step of the running turn, whose steps open over the message field and not in the conversation. */
  const overField = (el: HTMLElement) => !!liveDock.get().sheet?.contains(el);

  /** Scroll the conversation only (scrollIntoView also scrolls clipped ancestors, sliding the app) so `el` starts just under its top and stays there while the turns around it are drawn, and flash it. */
  function land(el: HTMLElement, margin = LAND_MARGIN) {
    // A step of the running turn: its list has a scroll place of its own, and the conversation stays where it is.
    if (overField(el)) {
      const list = el.closest<HTMLElement>('[role="group"]');
      if (list) list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - LAND_MARGIN;
      flash(el);
      return;
    }
    returning.current = undefined;
    atBottom.current = false;
    if (scrollerRef.current && log.current) showPlace(scrollerRef.current, log.current, el, margin);
    // On an own message the light lies on its card, not on the complete row.
    flash(el.querySelector('article[data-from=user]') ?? el);
  }

  /** Opens the steps that the first turn in `el` folds; false when it folds none. A running turn has its line over the message field. */
  function unfoldTurn(el?: Element | null): boolean {
    const steps = el?.matches('[data-turn-steps]') ? el : el?.querySelector('[data-turn-steps]');
    if (steps?.hasAttribute('data-docked')) {
      flushSync(() => liveDock.openSteps(true));
      return true;
    }
    const line = steps?.querySelector<HTMLElement>('button[aria-expanded]');
    unfold(line);
    return !!line;
  }

  /**
   * Scroll the transcript to the row of the subagent a `task` call spawned (else the chip or turn line holding it), flash it and focus it.
   * Any other item lands the same way: its own row or message (a reply the references ledger names), else the turn's activity holding it, opened.
   * For a search (`body`) a row that shows only its first line opens too: the words can be in all of its text.
   */
  async function locate(toolCallId: string, body = false) {
    setLocateError('');
    // One another subagent spawned is listed in its top-level ancestor's reply: bring that call in.
    const subagents = latestSession.current.subagents;
    const spawned = parentMap(subagents).get(toolCallId);
    const call = (spawned && mainCall(spawned, subagents)) ?? toolCallId;
    const mine = ++jumps.current;
    const wanted = () => jumps.current === mine;
    const brought = await bring(call, wanted);
    if (brought === undefined) return;
    if (!brought) {
      setLocateError(
        spawned
          ? 'Where this subagent was spawned is not in the retained history. Open it from the Subagents list on the status strip.'
          : 'That item is not in the retained history.',
      );
      return;
    }
    const followed = atBottom.current;
    atBottom.current = false;
    // The steps of the running turn open over the message field, not in the conversation.
    const everywhere = <E extends Element>(selector: string) =>
      [log.current, liveDock.get().sheet].flatMap((root) => [...(root?.querySelectorAll<E>(selector) ?? [])]);
    const own = () => {
      const row = everywhere<HTMLElement>(
        `#${CSS.escape(`item-${toolCallId}`)}, [data-history-anchor="${CSS.escape(toolCallId)}"]`,
      )[0];
      return row && isBehind(row) ? null : row;
    };
    // Its row, else what folds the call: the reply's subagent chip, else the turn's activity, opened.
    let fold: HTMLElement | undefined;
    if (!own()) {
      const folds = () =>
        ['subagent', 'history']
          .flatMap((kind) => everywhere<HTMLElement>(`[data-${kind}-items]`))
          .filter((node) =>
            (JSON.parse(node.dataset.subagentItems ?? node.dataset.historyItems ?? '[]') as string[]).includes(
              toolCallId,
            ),
          );
      fold = folds()[0];
      if (fold?.matches('button')) unfold(fold);
      else if (fold && !unfoldTurn(fold)) unfold(fold.querySelector('button'));
      // The details of a block hold each of its turns, a long turn shows its last steps first, and a run of calls of one
      // kind is one step.
      while (!own() && !fold?.dataset.subagentItems) {
        fold = folds().at(-1);
        const next = fold?.matches('li')
          ? fold.querySelector<HTMLElement>('button[aria-expanded="false"]')
          : fold?.hasAttribute('data-docked')
            ? liveDock.get().sheet?.querySelector<HTMLElement>('[data-steps-more]')
            : fold?.closest('[data-turn-inner], [data-reply]')?.querySelector<HTMLElement>('[data-steps-more]');
        if (!next) break;
        flushSync(() => next.click());
      }
    }
    if (!own() && !fold) return;
    if (body) {
      const lines = own()?.querySelectorAll<HTMLElement>(
        ':is([data-arrival], [data-news]) button[aria-expanded="false"]:not([aria-haspopup])',
      );
      flushSync(() => lines?.forEach((line) => line.click()));
    }
    await settle();
    const el = own() ?? (fold?.isConnected ? fold : null);
    if (!el || !wanted()) return;
    // A quarter of the view down, so the rows above it (the one that spawned it) stay in sight.
    land(el, Math.max(LAND_MARGIN, Math.round((scrollerRef.current?.clientHeight ?? 0) / 4)));
    if (overField(el)) atBottom.current = followed;
    // A message or activity row takes focus outside the tab order so a keyboard can read on from there.
    const target = el.querySelector<HTMLElement>('[data-subagent-toggle]') ?? el;
    if (!target.matches('button')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }

  /** Scroll to the reply a user message started ("start": the one before any) and flash its first entry. */
  async function jumpToReply(key: string) {
    setLocateError('');
    const first = (latestSession.current.history_index ?? latestSession.current.items)[0]?.id;
    const id = key === 'start' ? first : key;
    const found = id ? await bring(id) : false;
    if (found === undefined) return;
    if (!id || !found) {
      setLocateError('That reply is not in the retained history.');
      return;
    }
    const root = log.current;
    const find = (name: string, value = key) =>
      root?.querySelector<HTMLElement>(`[data-${name}="${CSS.escape(value)}"]`) ?? null;
    const turn = find('turn-part');
    // Nothing of the turn stands in the conversation: what its block folds opens.
    const unfolded = !!turn && !turn.childElementCount && unfoldTurn(turn.closest('[data-reply]'));
    const row = unfolded
      ? (find('turn-inner') ?? turn!.closest<HTMLElement>('[data-reply]')!)
      : ((turn?.firstElementChild as HTMLElement | null) ?? find('reply') ?? find('history-anchor', id));
    if (!row) return;
    atBottom.current = false;
    await settle();
    land(row);
  }

  /** Scroll to the user's message `id`, reading the pages up to it, and flash it; false when it is not there. */
  async function jumpToMessage(id: string): Promise<boolean> {
    setLocateError('');
    takeTurnTarget(session.id);
    const mine = ++jumps.current;
    // A search hit that is picked meanwhile goes before it.
    const wanted = () => jumps.current === mine && !turnTarget(session.id);
    const found = await bring(id, wanted);
    if (found === false) setLocateError('That message is not in the retained history.');
    if (!found) return false;
    await settle();
    if (!wanted()) return false;
    const row = log.current && historyRow(log.current, id);
    if (!row) return false;
    land(row);
    return true;
  }

  /**
   * Goes to the turn a search hit names. While its message is not in the window it reads one page towards it, and the
   * render with that page goes on; so does the one with a newer snapshot, which drops the pages read. A search that read
   * pages in vain ends at the place nearest to the turn; without any, the view stays where it is.
   */
  const goToTurn = useEffectEvent(async (current: () => boolean) => {
    returning.current = undefined;
    if (towards) {
      // A read under way goes first: the render with its page goes on.
      if (historyAbort.current) return;
      // The wait after a failed read is not for a new search.
      if (!target?.pages) historyRetryAt.current = 0;
      const read = loadEarlier(towards === 'older' ? session.history_before : session.history_after, true, towards);
      if (!historyAbort.current) return;
      turnPage(session.id, towards);
      const page = await read;
      if (page || !current() || historyAbort.current) return;
    }
    takeTurnTarget(session.id);
    // What the search found can be only in the turn's details: it goes there.
    const hit = sought?.id && target ? foundIn(session.items, sought.id, target.found) : undefined;
    const row = hit && log.current && historyRow(log.current, hit.id);
    if (hit && (!row || (row.closest('[data-reply]') && !row.closest('[data-turn-part]')))) await locate(hit.id, true);
    else if (sought?.id) await jumpToReply(sought.id);
    else if (sought?.near) await locate(sought.near);
  });
  const ready = active && hydrated && session.history !== 'loading' && !historyRequest?.loading;
  useEffect(() => {
    if (!target || !ready) return;
    let current = true;
    void settle().then(() => (current ? goToTurn(() => current) : undefined));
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

  /**
   * "Jump to where you stopped": scroll to the first of `ids` on screen, its own row or the folded
   * run that holds it, once no finger is down and the view has stopped moving (iOS WebKit jumps
   * on a scroll write mid-scroll). The strip has done its job then.
   */
  async function jumpTo(ids: readonly string[]) {
    onClearSince();
    if (!hydrated) flushSync(() => setHydrated(true));
    const root = log.current;
    if (!root) return;
    const target = ids.map((id) => historyRow(root, id)).find(Boolean);
    if (!target) return;
    await settle();
    land(target, 0);
  }

  // A single upward-demand read can start three viewports ahead. This gives
  // slow responses time to arrive without fetching anything on initial open.
  const nearEdge = (el: HTMLElement, direction: 'older' | 'newer') => {
    const content = el.querySelector('[data-history-window]');
    const edge = el.getBoundingClientRect();
    const rect = content?.getBoundingClientRect();
    const above = rect ? edge.top - rect.top : el.scrollTop;
    const below = rect ? rect.bottom - edge.bottom : el.scrollHeight - el.scrollTop - el.clientHeight;
    const [distance, other] = direction === 'older' ? [above, below] : [below, above];
    // A page read at one end drops rows at the other. In a window shorter than both reaches (folded
    // Compact turns), that is the end in view: read only at the end the reader is closer to. Both
    // ends in view (nothing to scroll yet) count as equally near, so the wheel still reads earlier.
    return distance < Math.min(1600, Math.max(200, el.clientHeight * 3)) && Math.max(0, distance) <= Math.max(0, other);
  };
  const nearEarlier = (el: HTMLElement) => nearEdge(el, 'older');
  const loadNewer = () =>
    session.history_after ? loadEarlier(session.history_after, false, 'newer') : Promise.resolve(null);

  function onScroll() {
    const el = scrollerRef.current;
    if (!el) return;
    // Content that got shorter lowers the bottom and the position with it (an ended turn's outcome joining its head, its
    // earlier replies becoming notes, the working foot folding away): that is not the reader scrolling up.
    const shorter = el.scrollHeight < lastScrollHeight.current;
    lastScrollHeight.current = el.scrollHeight;
    const upwards = el.scrollTop < lastScrollTop.current && !shorter;
    lastScrollTop.current = el.scrollTop;
    lastScrollAt.current = performance.now();
    // Only the reader scrolling up unpins the view; content growing under a pinned view does not.
    atBottom.current =
      !session.history_after &&
      (el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK || (atBottom.current && !upwards));
    if (jumpShown.current === atBottom.current) {
      jumpShown.current = !atBottom.current;
      setJump(!atBottom.current);
    }
    // The reader scrolled the cached copy before the fresh one is here: that is the place now.
    if (returning.current && moved.current && !seeking) returning.current = atBottom.current ? undefined : placeOf(el);
    if (upwards && landed.current !== 'newer' && nearEarlier(el)) void loadEarlier();
    else if (!upwards && landed.current !== 'older' && nearEdge(el, 'newer')) void loadNewer();
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.defaultPrevented) return;
    // Space pages like PageDown, Shift+Space like PageUp, unless it types a space.
    const space = e.key === ' ' && !editing();
    // Home reaches the first turn in one press, as End reaches the last: every older page, then the top. The jump is
    // instant: a smooth scroll ends short of the top when replies above, never drawn yet, take their height on the way.
    if (e.key === 'Home' && !editing() && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      toward('older');
      const el = e.currentTarget;
      void bring(null).then((found) => {
        if (!found) return;
        atBottom.current = false;
        el.scrollTop = 0;
      });
      return;
    }
    if (['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (space && e.shiftKey)) {
      toward('older');
      if (nearEarlier(e.currentTarget)) void loadEarlier();
    }
    if (['ArrowDown', 'PageDown', 'End'].includes(e.key) || (space && !e.shiftKey)) {
      toward('newer');
      if (nearEdge(e.currentTarget, 'newer')) void loadNewer();
    }
  }

  function onWheelCapture(e: WheelEvent<HTMLElement>) {
    if (e.ctrlKey) return;
    if (e.deltaY < 0) {
      toward('older');
      if (nearEarlier(e.currentTarget)) void loadEarlier();
    }
    if (e.deltaY > 0) {
      toward('newer');
      if (nearEdge(e.currentTarget, 'newer')) void loadNewer();
    }
  }

  function onTouchStart(e: TouchEvent<HTMLElement>) {
    touching.current = true;
    touchY.current = e.touches[0]?.clientY ?? 0;
  }

  function onTouchEnd(e: TouchEvent<HTMLElement>) {
    touching.current = e.touches.length > 0;
  }

  function onTouchMove(e: TouchEvent<HTMLElement>) {
    const y = e.touches[0]?.clientY ?? 0;
    if (y > touchY.current) {
      toward('older');
      if (nearEarlier(e.currentTarget)) void loadEarlier();
    }
    if (y < touchY.current) {
      toward('newer');
      if (nearEdge(e.currentTarget, 'newer')) void loadNewer();
    }
    touchY.current = y;
  }

  return {
    jump,
    seeking: seeking || !!towards,
    windowReset,
    locateError,
    setLocateError,
    locateNote,
    log,
    toward,
    visibleStart,
    visibleItems,
    knownIds,
    visibleInteractions,
    scrollToBottom,
    locate,
    jumpToReply,
    jumpToMessage,
    jumpTo,
    scrollHandlers: {
      onScroll,
      onKeyDown,
      onWheelCapture,
      onTouchStart,
      onTouchEnd,
      onTouchCancel: onTouchEnd,
      onTouchMove,
    },
  };
}
export type TaskHistory = ReturnType<typeof useTaskHistory>;
