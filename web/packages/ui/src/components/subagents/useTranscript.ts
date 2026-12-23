import { useApi } from '../../ApiContext';
import { flushSync } from 'react-dom';
import { historyRow, placeOf, showPlace, type Place } from '../HistoryAnchor';
import { windowInteractions } from '../../lib/transcript';
import { useDetailAgent, useItemBody } from '../Details';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type WheelEvent } from 'react';
import { describeError, type Interaction, type Item, type Subagent } from '../../api';
import { historyPage } from '../../lib/historyArchive';
import { ms } from '../../lib/subagents';
import type { AgentTranscript } from '../../state';
import { useFileHintItems } from '../FileReferences';
import { useApp } from '../common';
import { sameText, type Seek } from '../Subagents';
import { keptMap } from '../../lib/kept';

/** Distance from the bottom, in px, under which the view counts as "at the bottom". */
const BOTTOM_SLACK = 32;
const NO_ITEMS: Item[] = [];

/** The place each subagent's transcript was left at, by Thread and subagent. One left where it opens has none. */
const places = keptMap<Place>(100);

/** Whether the view is within reach (two screens, 200px to 1000px) of the window's `direction` edge. */
function nearEdge(el: HTMLElement, direction: 'older' | 'newer'): boolean {
  const rect = el.querySelector('[data-history-window]')?.getBoundingClientRect();
  const edge = el.getBoundingClientRect();
  let distance: number;
  if (direction === 'older') distance = rect ? edge.top - rect.top : el.scrollTop;
  else distance = rect ? rect.bottom - edge.bottom : el.scrollHeight - el.scrollTop - el.clientHeight;
  return distance < Math.min(1000, Math.max(200, el.clientHeight * 2));
}

/**
 * What a subagent's transcript does (transcript.tsx draws it): it reads the transcript and its older and newer pages,
 * follows a running one's end, goes to a run, and comes back to the place it was left at.
 */
export function useTranscript({
  sessionId,
  subagent,
  interactions,
  transcript: legacyTranscript,
  snapshotSeq,
  result: legacyResult,
  parent,
  seek,
}: Readonly<{
  sessionId: string;
  subagent: Subagent;
  interactions: Interaction[];
  transcript: AgentTranscript | undefined;
  snapshotSeq: number;
  result?: string;
  parent?: Item;
  seek?: Seek | null;
}>) {
  // Always on screen: it mounts with the view and leaves with it.
  const open = true;
  const api = useApi();
  const { dispatch } = useApp();
  const scroller = useRef<HTMLDivElement>(null);
  const live = subagent.status === 'running';
  // The place to come back to, until the view is there.
  const placeKey = `${sessionId} ${subagent.id}`;
  const [returning, setReturning] = useState(() => places.get(placeKey));
  // A running one follows its output; a finished one opens at the top of what is held.
  const atBottom = useRef(live && !returning);
  const [attempt, setAttempt] = useState(0);
  const detail = useDetailAgent(subagent.id, open);
  const transcript = detail.compact ? detail.agent : legacyTranscript;
  const finished = subagent.status === 'completed' || subagent.status === 'idle';
  // One another subagent spawned has its call in that subagent's transcript.
  const parentItem: Item = parent ?? {
    id: subagent.parent_tool_call_id ?? '',
    agent_id: subagent.parent_agent_id,
    kind: 'tool',
    time: '',
    compact: { has_text: false, has_reasoning: false },
  };
  // A background launch's call only acknowledges the launch, so its body is not read.
  const readsParent = open && !!subagent.parent_tool_call_id && finished && !subagent.background;
  const {
    item: parentFullItem,
    body: parentBody,
    attach: parentAttach,
    retry: parentRetry,
  } = useItemBody(parentItem, readsParent);
  const pageRead = useRef<{ token: number; controller: AbortController } | null>(null);
  const pageToken = useRef(0);
  const retryAfter = useRef(0);
  const [windowReset, setWindowReset] = useState(0);
  useEffect(
    () => () => {
      pageRead.current?.controller.abort();
      pageRead.current = null;
    },
    [sessionId, subagent.id, open, detail.agent?.seq],
  );

  useEffect(() => {
    if (detail.compact || !open) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    dispatch({ type: 'agent_loading', sessionId, agentId: subagent.id });
    api
      .subagent(sessionId, subagent.id, controller.signal)
      .then((d) => !cancelled && dispatch({ type: 'agent_loaded', sessionId, agentId: subagent.id, ...d }))
      .catch(
        (e: unknown) =>
          !cancelled && dispatch({ type: 'agent_failed', sessionId, agentId: subagent.id, error: describeError(e) }),
      );
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
      dispatch({ type: 'agent_unloaded', sessionId, agentId: subagent.id });
    };
  }, [sessionId, subagent.id, snapshotSeq, attempt, dispatch, detail.compact, open, api]);

  // Follow new output only while the reader is at the bottom.
  const items: Item[] = transcript?.items ?? NO_ITEMS;
  // The result: the `task` call's output; for a background launch, its own last message (once the window reaches its end).
  let result = detail.compact ? parentFullItem?.tool?.output : legacyResult;
  if (subagent.background)
    result =
      finished && !detail.agent?.after
        ? [...items].reverse().find((item) => item.kind === 'assistant' && item.text?.trim())?.text
        : undefined;
  // Read as a conversation: what it was asked (its first message, once the window reaches the start),
  // its work, then the result. Its last message is the result when it says the same (always, for a
  // background launch), so it is drawn once, under Result.
  const atStart = !detail.agent?.before;
  const prompt = atStart && items[0]?.kind === 'user' ? items[0] : undefined;
  const last =
    finished && !detail.agent?.after
      ? [...items].reverse().find((item) => item.kind === 'assistant' && item.text?.trim())
      : undefined;
  const lastIsResult = !!last && !!result && (subagent.background || sameText(result, last.text ?? ''));
  const work = useMemo(() => items.filter((item) => !(lastIsResult && item === last)), [items, lastIsResult, last]);
  useFileHintItems(subagent.id, items, open);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom.current && !detail.agent?.after) el.scrollTop = el.scrollHeight;
  }, [items, detail.agent?.after]);

  function loadOlder(direction: 'older' | 'newer' = 'older') {
    const agent = detail.agent,
      store = detail.store;
    const before = direction === 'older' ? agent?.before : agent?.after;
    if (
      Date.now() < retryAfter.current ||
      !detail.compact ||
      !open ||
      !agent ||
      !before ||
      agent.loading ||
      agent.page ||
      pageRead.current ||
      !store
    )
      return;
    const controller = new AbortController(),
      token = ++pageToken.current;
    pageRead.current = { token, controller };
    store.action({ type: 'page_start', agentId: subagent.id, before, token, direction });
    const timer = window.setTimeout(() => {
      if (pageRead.current?.token !== token) return;
      retryAfter.current = Date.now() + 1000;
      store.action({
        type: 'page_failed',
        agentId: subagent.id,
        token,
        error: 'Loading earlier messages timed out. Scroll up to retry.',
      });
      controller.abort();
    }, 10000);
    void historyPage(sessionId, subagent.id, before, direction, store.value.epoch, () =>
      api.subagentHistory(sessionId, subagent.id, before, controller.signal, direction),
    )
      .then((page) => {
        if (controller.signal.aborted || pageRead.current?.token !== token || store.value.agent?.page?.token !== token)
          return;
        atBottom.current = false;
        store.action({ type: 'page_done', agentId: subagent.id, before, token, page });
      })
      .catch((error) => {
        if (pageRead.current?.token === token && !controller.signal.aborted) {
          retryAfter.current = Date.now() + 1000;
          store.action({ type: 'page_failed', agentId: subagent.id, token, error: describeError(error) });
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (pageRead.current?.token === token) pageRead.current = null;
      });
  }
  // When the reader last moved the transcript themselves (wheel, touch, keys), and whether a finger is down.
  const userAt = useRef(0);
  const touching = useRef(false);
  const loadOnDemand = useEffectEvent(loadOlder);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !open) return;
    let touchY = 0;
    const key = (event: globalThis.KeyboardEvent) => {
      userAt.current = performance.now();
      if (['Home', 'PageUp', 'ArrowUp'].includes(event.key) && nearEdge(el, 'older')) loadOnDemand();
      if (['End', 'PageDown', 'ArrowDown'].includes(event.key) && nearEdge(el, 'newer')) loadOnDemand('newer');
    };
    const start = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? 0;
      touching.current = true;
      userAt.current = performance.now();
    };
    const end = (event: TouchEvent) => {
      touching.current = event.touches.length > 0;
    };
    const move = (event: TouchEvent) => {
      userAt.current = performance.now();
      const y = event.touches[0]?.clientY ?? touchY;
      if (y > touchY && nearEdge(el, 'older')) loadOnDemand();
      if (y < touchY && nearEdge(el, 'newer')) loadOnDemand('newer');
      touchY = y;
    };
    el.addEventListener('keydown', key);
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('keydown', key);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [open]);
  const scrollTop = useRef(0);
  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = !detail.agent?.after && el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
    if (el.scrollTop < scrollTop.current && nearEdge(el, 'older')) loadOlder();
    else if (el.scrollTop > scrollTop.current && nearEdge(el, 'newer')) loadOlder('newer');
    scrollTop.current = el.scrollTop;
  }

  // Seeking a run: page towards its start until the first item at or after it is here, then show
  // it; the first run is the transcript's start, a running run with nothing recorded yet its end.
  // The reader scrolling or touching meanwhile takes over: nothing is written under them.
  const [sought, setSought] = useState(seek?.n);
  const [seeking, setSeeking] = useState<Seek | null>(null);
  const [lost, setLost] = useState(false);
  if (seek && seek.n !== sought) {
    setSought(seek.n);
    setSeeking(seek);
    setLost(false);
  }
  const seekStart = useRef(0);
  useEffect(() => {
    if (seeking) seekStart.current = performance.now();
  }, [seeking]);
  const seekNow = useEffectEvent(() => {
    const el = scroller.current;
    const run = seeking;
    if (!run || !el || !transcript || transcript.loading || detail.agent?.page) return;
    // A failed read says so itself; the run is not called gone for it.
    if (transcript.error || detail.agent?.pageError || touching.current || userAt.current > seekStart.current)
      return setSeeking(null);
    const more = detail.compact && open;
    const before = more && detail.agent?.before,
      after = more && detail.agent?.after;
    if (run.first) {
      if (before) return loadOlder();
      setSeeking(null);
      atBottom.current = false;
      el.scrollTop = 0;
      return;
    }
    // Compared as instants: an item's and a run's times may differ in zone or fraction.
    const start = ms(run.time);
    const at = items.findIndex((item) => ms(item.time) >= start);
    if ((at === 0 || (at < 0 && !items.length)) && before) return loadOlder();
    if (at < 0 && after) return loadOlder('newer');
    setSeeking(null);
    if (at < 0 && run.running) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const id = items[at]?.id;
    const row = id
      ? (el.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(id)}"], #${CSS.escape(`item-${id}`)}`) ??
        [...el.querySelectorAll<HTMLElement>('[data-history-items]')].find((node) =>
          (JSON.parse(node.dataset.historyItems ?? '[]') as string[]).includes(id),
        ))
      : undefined;
    if (!row) return setLost(true);
    atBottom.current = false;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
  });
  useEffect(() => {
    if (seeking === null) return;
    const frame = requestAnimationFrame(seekNow);
    return () => cancelAnimationFrame(frame);
  }, [seeking, items, transcript?.loading, transcript?.error, detail.agent?.page, detail.agent?.pageError]);

  // Back where the reader left it: at once when the row is held, else once the pages up to it are read (`read`). A
  // place that is gone, a failed read or the reader scrolling meanwhile lets it go.
  const returnToPlace = useEffectEvent((read: boolean) => {
    const el = scroller.current;
    if (!returning || !el || !transcript || transcript.loading || detail.agent?.page) return;
    const row = userAt.current ? null : historyRow(el, returning.id);
    const failed = !!transcript.error || !!detail.agent?.pageError;
    if (!row && !failed && !userAt.current && detail.compact && detail.agent?.before) {
      if (read) loadOlder();
      return;
    }
    setReturning(undefined);
    if (row) showPlace(el, el.querySelector<HTMLElement>('[data-history-window]') ?? row, row, returning.offset);
    else if (live && !userAt.current) {
      atBottom.current = true;
      el.scrollTop = el.scrollHeight;
    }
  });
  useLayoutEffect(() => {
    if (!returning) return;
    returnToPlace(false);
    const frame = requestAnimationFrame(() => returnToPlace(true));
    return () => cancelAnimationFrame(frame);
  }, [returning, items, transcript?.loading, transcript?.error, detail.agent?.page, detail.agent?.pageError]);
  const keepPlace = useEffectEvent((el: HTMLElement | null) => {
    const home = !el || (live ? atBottom.current : el.scrollTop < 1);
    const place = returning ?? (home ? undefined : placeOf(el));
    if (place) places.set(placeKey, place);
    else places.delete(placeKey);
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    return () => keepPlace(el);
  }, []);

  const visibleInteractions = detail.compact
    ? windowInteractions(items, interactions, 0, !!detail.agent?.before, !!detail.agent?.after)
    : interactions;
  function latest() {
    pageRead.current?.controller.abort();
    pageRead.current = null;
    flushSync(() => {
      detail.store?.action({ type: 'latest', agentId: subagent.id });
      setWindowReset((value) => value + 1);
    });
    atBottom.current = true;
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }
  function onWheel(event: WheelEvent<HTMLElement>) {
    if (event.ctrlKey) return;
    userAt.current = performance.now();
    if (event.deltaY < 0 && nearEdge(event.currentTarget, 'older')) loadOlder();
    if (event.deltaY > 0 && nearEdge(event.currentTarget, 'newer')) loadOlder('newer');
  }
  function reload() {
    if (detail.compact) detail.retry?.();
    else setAttempt((n) => n + 1);
  }
  return {
    scroller,
    detail,
    transcript,
    items,
    work,
    prompt,
    result,
    live,
    returning,
    lost,
    windowReset,
    visibleInteractions,
    readsParent,
    parentBody,
    parentAttach,
    parentRetry,
    onScroll,
    onWheel,
    latest,
    reload,
  };
}
