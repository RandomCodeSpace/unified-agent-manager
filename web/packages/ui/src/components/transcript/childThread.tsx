import { ArrowUpRight, ChevronRight, FileDiff, MessageCircleQuestion } from 'lucide-react';
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ChildEvent, ChildThread, SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { shownState, taskNeed } from '../../lib/tasks';
import { TaskList, useTaskActions } from '../taskActions';
import { Button, rowClass } from '../ui/button';
import { Chip } from '../ui/chip';
import { StepGap, edgeOf } from './stepFrame';
import { childEnd, turnEnd, filesChanged, ChildEventRow, reportFacts } from './childEvents';

/** The time between two events, to the minute. */
const idleText = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
/** Events this far apart show the time between them. */
const CHILD_IDLE_MS = 5 * 60000;
/** Above this many events the timeline shows the first and the last six. */
const CHILD_ROWS = 7;

/** A hand-off report is no event of a turn. */
const notReport = (e: ChildEvent) => e.kind !== 'report';
/** A question nobody answered and nobody gave up on. */
const openAsk = (e: ChildEvent) => e.kind === 'ask' && !e.answer && !e.expired;

/**
 * What a started Thread does now. Its own summary says so when this instance lists it: its stage
 * once it is settled or archived, else its state, since the events alone miss a turn a message from
 * this Thread, a command or a wake started. Else (a peer's Thread) the events do: it waits on any
 * open question since its last end, and works unless an end is its last event.
 */
function childNow(events: ChildEvent[], live?: SessionSummary) {
  const lastEnd = events.map((e) => e.kind).lastIndexOf('end');
  // A Thread this instance lists as settled or archived is that, whatever its events say.
  if (live?.stage && live.stage !== 'active')
    return { waiting: false, working: false, end: live.stage as string, lastEnd, question: '' };
  const asks = events.slice(lastEnd + 1).filter(openAsk);
  const need = live && taskNeed(live);
  const waiting = live ? !!need : asks.length > 0;
  if (live?.waiting && !waiting) return { waiting, working: false, end: 'waiting', lastEnd, question: '' };
  const state = live && shownState(live);
  const working = !waiting && (state ? ['starting', 'working'].includes(state) : lastEnd !== events.length - 1);
  // A turn after the last recorded end (a message, a restart) ended as the Thread's own state says, and so does a Thread made
  // active again. One that UAM tries again has not ended.
  const end =
    waiting || working
      ? undefined
      : live && (state === 'retrying' || lastEnd !== events.length - 1 || (lastEnd >= 0 && !turnEnd(events[lastEnd])))
        ? state
        : (events[lastEnd]?.end ?? live?.state);
  return { waiting, working, end, lastEnd, question: asks.at(-1)?.ask || need?.text || 'It waits for your answer' };
}

/** A started Thread as its row in the work column says it: its name, what it does now, and how long it is or was at work. */
export function childRow(thread: ChildThread, sessions: readonly SessionSummary[]) {
  const live = sessions.find((s) => s.id === thread.id);
  const events = thread.events.filter(notReport);
  const { waiting, working, end, question } = childNow(events, live);
  return {
    id: thread.id,
    name: live?.name || live?.title || thread.name || 'New thread',
    /** The question it waits on. */
    question: waiting ? question : '',
    /** It is not at rest. */
    running: waiting || working || end === 'waiting' || end === 'retrying',
    failed: end === 'failed',
    stopped: end === 'owner' || end === 'cancelled',
    state: waiting ? 'Waiting for you' : end ? childEnd(end).state : 'Working',
    started_at: events[0]?.at,
    ended_at: events.filter(turnEnd).at(-1)?.at,
  };
}
export type ChildRow = ReturnType<typeof childRow>;

const CONVERSATION = '[aria-label="Conversation"]';
/** Desktop Chromium and Firefox keep the reader's place when content above it changes height; WebKit does not. */
const anchorsScroll = () => !!globalThis.CSS?.supports?.('overflow-anchor', 'auto');
/** Whether el is wholly above the conversation's view. */
function aboveView(el: HTMLElement | null): boolean {
  const scroller = el?.closest(CONVERSATION);
  return !!el && !!scroller && el.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top;
}

/**
 * A Thread this one started (DESIGN.md started thread card), after the turn that started it and
 * updated in place: its name opens it, then its state, the question it waits on with Answer, and
 * what uam recorded of it: answers, the last turn's end, files and its events on the turn
 * timeline's rail. The events are open while it waits for the owner and folded otherwise.
 */
export const ChildCard = memo(function ChildCard({ thread: newest }: { thread: ChildThread }) {
  const actions = useTaskActions();
  const live = useContext(TaskList).sessions.find((s) => s.id === newest.id);
  const newName = live?.name || live?.title || newest.name || 'New thread';
  const listId = useId();
  const frame = useRef<HTMLElement>(null);
  // A hand-off report follows an end and is no turn's event: the state reads the others.
  const next = childNow(newest.events.filter(notReport), live);
  const sig = `${next.waiting} ${next.working} ${next.end} ${next.question}`;
  // What the card draws: the newest, except where the browser does not anchor the scroll (iOS WebKit) and the card is
  // above the view. There a change of its height would move what the owner reads, so it waits until the card is in view.
  // The fold follows the wait until the owner chooses, and again from the next change.
  const [view, setView] = useState({ thread: newest, name: newName, sig, now: next, open: next.waiting });
  const latest = useRef({ thread: newest, name: newName, sig, now: next });
  const apply = useCallback(
    () =>
      setView((v) => {
        const n = latest.current;
        if (v.thread === n.thread && v.name === n.name && v.sig === n.sig) return v;
        // An end folds the events again, as a change of the wait sets them.
        return { ...n, open: v.now.waiting === n.now.waiting && (!n.now.end || !!v.now.end) ? v.open : n.now.waiting };
      }),
    [],
  );
  useLayoutEffect(() => {
    latest.current = { thread: newest, name: newName, sig, now: next };
    if (anchorsScroll() || !aboveView(frame.current)) apply();
  });
  useEffect(() => {
    const el = frame.current;
    if (!el || anchorsScroll() || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) apply();
      },
      { root: el.closest(CONVERSATION) },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [apply]);
  const {
    thread,
    name,
    now: { waiting, lastEnd, question },
  } = view;
  const list = useRef<HTMLDivElement>(null);
  const { events } = thread;
  const turns = events.filter(notReport);
  const ended = view.now.end ? childEnd(view.now.end) : undefined;
  // The report of the last end, while the Thread rests: none is made of a turn still running.
  const kinds = events.map((e) => e.kind);
  const reportAt = kinds.lastIndexOf('report');
  const report = ended && reportAt > kinds.lastIndexOf('end') ? events[reportAt].report : undefined;
  const [all, setAll] = useState(false);
  // "Show all" replaces its own button: the focus goes to the first event it revealed.
  useEffect(() => {
    if (all) list.current?.querySelectorAll<HTMLElement>('[tabindex="-1"]')[1]?.focus();
  }, [all]);
  const capped = !all && events.length > CHILD_ROWS;
  const shown = capped ? [events[0], ...events.slice(-(CHILD_ROWS - 1))] : events;
  const total = events.length + (thread.omitted ?? 0);
  const lastTurn = events.filter(turnEnd).at(-1);
  const Mark = ended?.icon ?? MessageCircleQuestion;
  const rows: ReactNode[] = [];
  shown.forEach((event, i) => {
    const prev = shown[i - 1];
    if (i === 1 && capped) {
      rows.push(
        <StepGap key="more">
          <button
            type="button"
            className={cn(
              rowClass,
              '-mx-1.5 inline-block w-auto px-1.5 py-0 text-meta text-muted pointer-coarse:min-h-11',
            )}
            onClick={() => setAll(true)}
          >
            {events.length - CHILD_ROWS} earlier events · <span className="text-ink">Show all {events.length}</span>
          </button>
        </StepGap>,
      );
    } else if (i === 1 && thread.omitted) {
      rows.push(
        <StepGap key="omitted">
          · {thread.omitted} earlier {thread.omitted === 1 ? 'event' : 'events'} not kept
        </StepGap>,
      );
    } else if (prev && Date.parse(event.at) - Date.parse(prev.at) >= CHILD_IDLE_MS) {
      rows.push(<StepGap key={`gap-${i}`}>· {idleText(Date.parse(event.at) - Date.parse(prev.at))} idle</StepGap>);
    }
    rows.push(
      <ChildEventRow
        key={`${event.kind}-${event.ix ?? event.at}-${i}`}
        tabIndex={-1}
        event={event}
        pending={waiting && openAsk(event) && turns.indexOf(event) > lastEnd}
        edge={edgeOf(i === 0, i === shown.length - 1)}
      />,
    );
  });
  const facts = [
    !!thread.answered && (
      <>
        <span className="font-medium text-body">{thread.answered}</span>{' '}
        {thread.answered === 1 ? 'question' : 'questions'} answered
      </>
    ),
    !ended && lastTurn && <>Last turn {childEnd(lastTurn.end).words}</>,
    !!turns[lastEnd]?.files && (
      <span className="inline-flex items-center gap-1">
        <FileDiff aria-hidden="true" className="size-3 text-faint" />
        {filesChanged(turns[lastEnd].files!)}
      </span>
    ),
    ...(report ? reportFacts(report) : []),
  ].filter(Boolean);
  return (
    <section
      ref={frame}
      aria-label={`Started thread ${name}`}
      className="flex w-fit min-w-0 max-w-full flex-col gap-1.5 rounded-md bg-tint-well px-3 pt-2.5 pb-2 shadow-raised"
    >
      <div className="grid min-h-6 grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 max-sm:grid-cols-[14px_minmax(0,1fr)]">
        {ended || waiting ? (
          <Mark aria-hidden="true" className={cn('size-3.5', ended ? ended.tone : 'text-attention')} />
        ) : (
          <span aria-hidden="true" className="mx-auto size-1.5 rounded-full bg-activity" />
        )}
        <button
          type="button"
          className="min-w-0 max-w-full justify-self-start truncate text-left text-ui font-medium text-ink underline decoration-hairline-strong underline-offset-2 hover:decoration-ink max-sm:whitespace-normal pointer-coarse:min-h-11"
          onClick={() => actions.select(thread.id)}
        >
          {name}
        </button>
        {waiting ? (
          <Chip tone="attention" className="max-sm:col-start-2 max-sm:justify-self-start">
            Waiting for you
          </Chip>
        ) : (
          <span
            className={cn('text-caption whitespace-nowrap max-sm:col-start-2', ended ? 'text-muted' : 'text-activity')}
          >
            {ended ? ended.state : 'Working'}
          </span>
        )}
      </div>
      {waiting && (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 rounded-sm bg-sunken py-1.5 pr-1.5 pl-2.5 max-sm:grid-cols-1 max-sm:p-2">
          <p className="m-0 text-ui break-words text-ink">{question}</p>
          <Button
            variant="primary"
            size="sm"
            aria-label={`Answer in ${name}`}
            className="max-sm:h-11 max-sm:w-full"
            onClick={() => actions.select(thread.id)}
          >
            Answer
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      )}
      <div className="flex min-h-[22px] flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted max-sm:flex-col max-sm:items-start">
        {facts.map((fact, i) => (
          <Fragment key={i}>
            <span>{fact}</span>
            <span aria-hidden="true" className="text-faint max-sm:hidden">
              ·
            </span>
          </Fragment>
        ))}
        <button
          type="button"
          aria-expanded={view.open}
          aria-controls={listId}
          className={cn(
            rowClass,
            '-mx-1 inline-flex h-5 w-auto gap-1 px-1 py-0 text-caption text-muted pointer-coarse:min-h-11',
          )}
          onClick={() => setView((v) => ({ ...v, open: !v.open }))}
        >
          <span>
            <span className="font-medium text-body">{total}</span> {total === 1 ? 'event' : 'events'}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={cn('size-3 text-faint transition-transform duration-120 ease-app', view.open && 'rotate-z-90')}
          />
        </button>
      </div>
      {view.open && (
        <div
          ref={list}
          id={listId}
          role="list"
          aria-label={`Events of ${name}`}
          className="flex flex-col border-t border-hairline pt-1.5"
        >
          {rows}
        </div>
      )}
    </section>
  );
});
