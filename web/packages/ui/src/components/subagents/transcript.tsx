import { useApi } from '../../ApiContext';
import { flushSync } from 'react-dom';
import { HistoryAnchor, historyRow, placeOf, showPlace, type Place } from '../HistoryAnchor';
import { windowInteractions } from '../../lib/transcript';
import { BodyNotice, useDetailAgent, useItemBody } from '../Details';
import { Check, Copy, CornerUpLeft } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { describeError, type Interaction, type Item, type Subagent } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { historyPage } from '../../lib/historyArchive';
import { ms } from '../../lib/subagents';
import type { AgentTranscript } from '../../state';
import { useFileHintItems } from '../FileReferences';
import { Markdown, Note, Skeleton, Spinner, useApp } from '../common';
import { AgentItems } from '../Transcript';
import { LiveNowContext, agentNow } from '../transcript/liveLine';
import { Button } from '../ui/button';
import { PanelSection } from '../ui/panel';
import { Tip } from '../ui/tooltip';
import { clock, rowSummary, sameText, useScope, type Seek } from '../Subagents';

/** Distance from the bottom, in px, under which the view counts as "at the bottom". */
const BOTTOM_SLACK = 32;
const NO_ITEMS: Item[] = [];

/** The place each subagent's transcript was left at, by Thread and subagent, for the life of the page. One left where it opens has none. */
const places = new Map<string, Place>();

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
 * One subagent's transcript as a conversation, in the Conversation pane (DESIGN.md subagent view):
 * what it was asked (by whom, when), its work, then its Result (or Error) as returned to its
 * spawner; a running one follows its end. A scroller filling the pane that keeps its scrolling to
 * itself. Mounting loads it from the subagent route, after which live frames tagged with this
 * agent_id keep it current (frames during the fetch are buffered and replayed, see state.ts).
 * Reloads on every fresh snapshot to close any gap.
 */
export function AgentTranscriptView({
  sessionId,
  provider,
  workdir,
  subagent,
  interactions,
  transcript: legacyTranscript,
  snapshotSeq,
  result: legacyResult,
  parent,
  name,
  spawner,
  seek,
}: Readonly<{
  sessionId: string;
  provider: string;
  workdir: string;
  subagent: Subagent;
  /** The Task's requests; this subagent's are those with its agent_id. */
  interactions: Interaction[];
  transcript: AgentTranscript | undefined;
  snapshotSeq: number;
  /** The `task` tool's output on the parent item, which is the subagent's result. */
  result?: string;
  parent?: Item;
  name: string;
  /** Who spawned it: the Thread's name or a subagent's, for "asked by" and "returned to". */
  spawner: string;
  /** A run picked in its Tools: show the first item at or after its start, paging to it if need be. */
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

  // Its live line names the step in the words its row in Agents shows.
  const step = agentNow(useScope((d) => rowSummary(d.summaries, subagent, d.task.interactions)) ?? '');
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

  // The transcript: a skeleton until it is here, the failure with Retry, or the rows.
  let body: ReactNode;
  if ((!transcript || transcript.loading) && items.length === 0) {
    body = <Skeleton label="Loading the transcript…" rows={5} />;
  } else if (transcript?.error) {
    body = (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not load the transcript: {transcript.error}</span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            if (detail.compact) detail.retry?.();
            else setAttempt((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </Note>
    );
  } else {
    body = (
      <>
        <HistoryAnchor
          scroller={scroller}
          firstItem={items[0]?.id ?? ''}
          lastItem={items.at(-1)?.id}
          itemIds={detail.compact ? items.map((item) => item.id) : undefined}
          knownIds={detail.agent?.index?.map((item) => item.id)}
          resetKey={`${detail.store?.value.epoch}:${windowReset}`}
          className={cn('flex flex-col gap-4', returning && 'invisible')}
        >
          <LiveNowContext value={step}>
            <AgentItems
              sessionId={sessionId}
              provider={provider}
              workdir={workdir}
              agentId={subagent.id}
              items={work}
              identityItems={detail.agent?.index}
              historyItemSeq={detail.agent?.itemSeq}
              interactions={visibleInteractions}
              live={live && !detail.agent?.after}
            />
          </LiveNowContext>
        </HistoryAnchor>
        {items.length === 0 && <Note>Nothing recorded yet.</Note>}
      </>
    );
  }

  // Result: what went back, or how it ended without one; a failure's error is said here once, under Error.
  let outcome: ReactNode = null;
  if (subagent.status === 'failed') outcome = <p className="text-ui text-error">{subagent.error || 'Failed.'}</p>;
  else if (subagent.status === 'cancelled') outcome = <Note>{subagent.error || 'Stopped before it finished.'}</Note>;
  else if (result)
    outcome = (
      <div className="text-ui text-body">
        <Markdown uam text={result} />
      </div>
    );
  // The notice belongs to a body on its way: a call never read (a background launch, a run not finished) has none.
  const parentNotice = detail.compact && readsParent && parentBody && (
    <div ref={parentAttach}>
      <BodyNotice body={parentBody} retry={parentRetry} />
    </div>
  );
  const ended = clock(subagent.ended_at);

  return (
    // Sideways it never scrolls: wide content scrolls in its own box; a touch hit area at the edge must not widen it.
    // Its foot clears the dock's 40px overlap and the switcher floating above it.
    <div
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-4 pb-28 [overflow-wrap:anywhere] sm:px-4 md:px-6 pointer-coarse:pb-32"
      ref={scroller}
      onScroll={onScroll}
      role="region"
      aria-label={`Transcript of ${name}`}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The transcript scroll region accepts keyboard paging at both boundaries.
      tabIndex={0}
      aria-busy={(!transcript || transcript.loading) && items.length === 0 ? true : undefined}
      onWheelCapture={(event) => {
        if (event.ctrlKey) return;
        userAt.current = performance.now();
        if (event.deltaY < 0 && nearEdge(event.currentTarget, 'older')) loadOlder();
        if (event.deltaY > 0 && nearEdge(event.currentTarget, 'newer')) loadOlder('newer');
      }}
    >
      {detail.agent?.page && (
        <Note role="status">
          <Spinner /> Loading {detail.agent.page.direction === 'newer' ? 'newer' : 'earlier'} messages…
        </Note>
      )}
      {detail.agent?.after && (
        <Button className="sticky top-0 z-10 self-center" size="sm" variant="secondary" onClick={latest}>
          Jump to latest
        </Button>
      )}
      {detail.agent?.pageError && <Note tone="error">{detail.agent.pageError}</Note>}
      {lost && <Note role="status">That run is not in the retained transcript.</Note>}
      {prompt && (
        <p className="-mb-4 self-end text-caption text-muted">
          Asked by {spawner}
          {clock(prompt.time) && ` · ${clock(prompt.time)}`}
        </p>
      )}
      {body}
      {(outcome || parentNotice) && (
        <PanelSection
          label={subagent.status === 'failed' ? 'Error' : 'Result'}
          icon={<CornerUpLeft aria-hidden="true" className="size-3.5 text-muted" />}
          meta={
            subagent.status === 'cancelled'
              ? ended
              : [`${subagent.status === 'failed' ? 'to' : 'returned to'} ${spawner}`, ended].filter(Boolean).join(' · ')
          }
          action={result && <CopyText text={result} label="Copy result" />}
          className="rounded-md bg-tint-well px-4 pt-2 pb-3"
        >
          {outcome}
          {parentNotice}
        </PanelSection>
      )}
    </div>
  );
}

/** An icon button that copies `text`, saying so in its tip once done. */
function CopyText({ text, label }: Readonly<{ text: string; label: string }>) {
  const [copied, copy] = useCopied();
  return (
    <Tip label={copied ? 'Copied' : label}>
      <Button size="icon-sm" aria-label={label} className="text-muted" onClick={() => copy(text)}>
        {copied ? <Check className="animate-glyph-in" /> : <Copy />}
      </Button>
    </Tip>
  );
}
