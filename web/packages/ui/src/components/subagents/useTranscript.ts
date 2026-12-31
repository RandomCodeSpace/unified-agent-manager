// What the transcript of a subagent does (transcript.tsx draws it): it reads the transcript and its pages, goes to a run,
// and comes back to the place it was left at.
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useApi } from '../../ApiContext';
import { describeError, type Interaction, type Item, type Subagent } from '../../api';
import { historyPage } from '../../lib/historyArchive';
import { keptMap } from '../../lib/kept';
import { ms } from '../../lib/subagents';
import { windowInteractions } from '../../lib/transcript';
import type { AgentTranscript } from '../../state';
import { useApp } from '../common';
import { useDetailAgent, useItemBody } from '../Details';
import { useFileHintItems } from '../FileReferences';
import { sameText, type Seek } from '../Subagents';
import type { TranscriptControl } from '../Transcript';
import { useEnds, type Direction } from '../transcript/useEnds';

const NO_ITEMS: Item[] = [];

/** The item each transcript was left at, by Thread and subagent; empty when that was its end. Nodaic keeps the exact place. */
const places = keptMap<string>(100);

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
  const api = useApi();
  const { dispatch } = useApp();
  const scroller = useRef<HTMLElement>(null);
  const conversation = useRef<TranscriptControl>(null);
  const live = subagent.status === 'running';
  const memory = `${sessionId} ${subagent.id}`;
  const [attempt, setAttempt] = useState(0);
  const detail = useDetailAgent(subagent.id, true);
  const { agent, store } = detail;
  const transcript = detail.compact ? agent : legacyTranscript;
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
  const readsParent = !!subagent.parent_tool_call_id && finished && !subagent.background;
  const {
    item: parentFullItem,
    body: parentBody,
    attach: parentAttach,
    retry: parentRetry,
  } = useItemBody(parentItem, readsParent);
  const pageRead = useRef<{ token: number; controller: AbortController } | null>(null);
  const pageToken = useRef(0);
  useEffect(
    () => () => {
      pageRead.current?.controller.abort();
      pageRead.current = null;
    },
    [sessionId, subagent.id, agent?.seq],
  );

  useEffect(() => {
    if (detail.compact) return;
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
  }, [sessionId, subagent.id, snapshotSeq, attempt, dispatch, detail.compact, api]);

  const items: Item[] = transcript?.items ?? NO_ITEMS;
  // The result: the `task` call's output; for a background launch, its own last message (once the window reaches its end).
  let result = detail.compact ? parentFullItem?.tool?.output : legacyResult;
  if (subagent.background)
    result =
      finished && !agent?.after
        ? items.findLast((item) => item.kind === 'assistant' && item.text?.trim())?.text
        : undefined;
  // Read as a conversation: what it was asked (its first message, once the window reaches the start),
  // its work, then the result. Its last message is the result when it says the same (always, for a
  // background launch), so it is drawn once, under Result.
  const prompt = !agent?.before && items[0]?.kind === 'user' ? items[0] : undefined;
  const last =
    finished && !agent?.after ? items.findLast((item) => item.kind === 'assistant' && item.text?.trim()) : undefined;
  const lastIsResult = !!last && !!result && (subagent.background || sameText(result, last.text ?? ''));
  const work = useMemo(() => items.filter((item) => !(lastIsResult && item === last)), [items, lastIsResult, last]);
  useFileHintItems(subagent.id, items, true);

  function load(direction: Direction) {
    const before = direction === 'older' ? agent?.before : agent?.after;
    if (!detail.compact || !agent || !before || agent.loading || agent.page || pageRead.current || !store) return;
    const controller = new AbortController(),
      token = ++pageToken.current;
    pageRead.current = { token, controller };
    store.action({ type: 'page_start', agentId: subagent.id, before, token, direction });
    const failed = (error: string) => store.action({ type: 'page_failed', agentId: subagent.id, token, error });
    const timer = window.setTimeout(() => {
      if (pageRead.current?.token !== token) return;
      failed('Loading messages took too long.');
      controller.abort();
    }, 10000);
    void historyPage(sessionId, subagent.id, before, direction, store.value.epoch, () =>
      api.subagentHistory(sessionId, subagent.id, before, controller.signal, direction),
    )
      .then((page) => {
        if (controller.signal.aborted || pageRead.current?.token !== token || store.value.agent?.page?.token !== token)
          return;
        store.action({ type: 'page_done', agentId: subagent.id, before, token, page });
      })
      .catch((error) => {
        if (pageRead.current?.token === token && !controller.signal.aborted) failed(describeError(error));
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (pageRead.current?.token === token) pageRead.current = null;
      });
  }
  const loading = !transcript || transcript.loading;
  const isIdle = !loading && !agent?.page;
  const failed = !!transcript?.error || !!agent?.pageError;

  // Back where the reader left it: the pages up to that place are read before the conversation comes.
  const [returning, setReturning] = useState(() => places.get(memory) || undefined);
  const isBack = !returning || failed || (isIdle && (!agent?.before || items.some((item) => item.id === returning)));
  if (returning && isBack && !loading) setReturning(undefined);
  /** There is a conversation to show. */
  const ready = (!loading || items.length > 0) && !transcript?.error && isBack;
  const readOn = useEffectEvent(() => load('older'));
  useEffect(() => {
    if (returning && isIdle) readOn();
  }, [returning, isIdle, items]);
  // A running one opens at its end, a finished one at its top: the first time, and when its place is not here any more.
  const opens = useEffectEvent(() => {
    const place = places.get(memory);
    if (place === undefined ? live : !place || items.some((item) => item.id === place)) return;
    if (live) conversation.current?.toEnd();
    else conversation.current?.toStart();
  });
  const keepPlace = useEffectEvent(() => {
    if (ready || returning) places.set(memory, returning ?? conversation.current?.place() ?? '');
  });
  useLayoutEffect(() => {
    // After the commit and before the paint: the list draws at once where it goes.
    if (ready) queueMicrotask(() => opens());
  }, [ready]);
  useLayoutEffect(() => () => keepPlace(), []);

  // Seeking a run: page towards its start until the first item at or after it is here, then show it; the first run is
  // the transcript's start, a running run with nothing recorded yet its end.
  const [sought, setSought] = useState(seek?.n);
  const [seeking, setSeeking] = useState<Pick<Seek, 'time' | 'first' | 'running'> | null>(null);
  const [lost, setLost] = useState(false);
  if (seek && seek.n !== sought) {
    setSought(seek.n);
    setSeeking(seek);
    setLost(false);
  }
  const seekNow = useEffectEvent(() => {
    const run = seeking;
    if (!run || !ready || !isIdle) return;
    // A failed read says so itself; the run is not called gone for it.
    if (failed) return setSeeking(null);
    if (run.first) {
      if (agent?.before) return load('older');
      setSeeking(null);
      conversation.current?.toStart();
      return;
    }
    // Compared as instants: an item's and a run's times may differ in zone or fraction.
    const start = ms(run.time);
    const at = items.findIndex((item) => ms(item.time) >= start);
    if ((at === 0 || (at < 0 && !items.length)) && agent?.before) return load('older');
    if (at < 0 && agent?.after) return load('newer');
    setSeeking(null);
    if (at < 0 && run.running) conversation.current?.toEnd();
    else if (at < 0 || !conversation.current?.show(items[at].id)) setLost(true);
  });
  useEffect(() => {
    if (!seeking) return;
    const frame = requestAnimationFrame(seekNow);
    return () => cancelAnimationFrame(frame);
  }, [seeking, items, ready, isIdle, failed]);

  const visibleInteractions = detail.compact
    ? windowInteractions(items, interactions, 0, !!agent?.before, !!agent?.after)
    : interactions;
  function latest() {
    pageRead.current?.controller.abort();
    pageRead.current = null;
    setSeeking(null);
    flushSync(() => store?.action({ type: 'latest', agentId: subagent.id }));
    conversation.current?.toEnd();
  }
  const { older, newer, handlers } = useEnds({
    items,
    before: agent?.before,
    after: agent?.after,
    request: { direction: agent?.page?.direction, loading: !!agent?.page || !!agent?.loading, error: agent?.pageError },
    active: detail.compact && !loading,
    scroller,
    read: load,
    toStart: () => setSeeking({ time: '', first: true, running: false }),
    toLatest: latest,
  });
  /** The reader who moves meanwhile takes over: the search for a run ends. */
  const takesOver = () => {
    if (seeking) setSeeking(null);
  };

  return {
    scroller,
    conversation,
    memory,
    ready,
    detail,
    transcript,
    work,
    items,
    prompt,
    result,
    live,
    lost,
    visibleInteractions,
    readsParent,
    parentBody,
    parentAttach,
    parentRetry,
    older,
    newer,
    handlers: { ...handlers, onWheelCapture: takesOver, onTouchMoveCapture: takesOver },
    latest,
    reload: () => (detail.compact ? detail.retry?.() : setAttempt((n) => n + 1)),
  };
}
