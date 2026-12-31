import { EarlierSteps, StepList, StepPause, TurnLine } from '@nodaic/chat';
import { Card, Tag, Text } from '@nodaic/ui';
import { ArrowUpRight, LoaderCircle, MessageCircleQuestion } from 'lucide-react';
import { Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChildEvent, ChildThread, SessionSummary } from '../../api';
import { plural } from '../../lib/plural';
import { shownState, taskNeed } from '../../lib/tasks';
import { useDisclosure } from '../Details';
import { TaskList, useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { childEnd, turnEnd, filesChanged, ChildEventRow, reportFacts } from './childEvents';
import { CLOCKS } from './row';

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
 * updated in place: a press opens it. It has its name and its state, the question it waits on with Answer, and
 * what uam recorded of it: answers, the last turn's end, files and its events on the turn
 * timeline's rail. The events are open while it waits for the owner and folded otherwise.
 */
export const ChildCard = memo(function ChildCard({ thread: newest }: { thread: ChildThread }) {
  const actions = useTaskActions();
  const live = useContext(TaskList).sessions.find((s) => s.id === newest.id);
  const newName = live?.name || live?.title || newest.name || 'New thread';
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
  const { events } = thread;
  const turns = events.filter(notReport);
  const ended = view.now.end ? childEnd(view.now.end) : undefined;
  // The report of the last end, while the Thread rests: none is made of a turn still running.
  const kinds = events.map((e) => e.kind);
  const reportAt = kinds.lastIndexOf('report');
  const report = ended && reportAt > kinds.lastIndexOf('end') ? events[reportAt].report : undefined;
  const [all, setAll] = useDisclosure(`events:${thread.id}`);
  const capped = !all && events.length > CHILD_ROWS;
  const shown = capped ? [events[0], ...events.slice(-(CHILD_ROWS - 1))] : events;
  const total = events.length + (thread.omitted ?? 0);
  const lastTurn = events.filter(turnEnd).at(-1);
  const Mark = ended?.icon ?? (waiting ? MessageCircleQuestion : LoaderCircle);
  const rows = () =>
    shown.flatMap((event, i) => {
      const prev = shown[i - 1];
      const idle = prev ? Date.parse(event.at) - Date.parse(prev.at) : 0;
      return [
        i === 1 && capped ? (
          <EarlierSteps key="more" count={events.length - CHILD_ROWS} onShow={() => setAll(true)} />
        ) : i === 1 && thread.omitted ? (
          <StepPause key="omitted">
            {thread.omitted} earlier {thread.omitted === 1 ? 'event' : 'events'} not kept
          </StepPause>
        ) : (
          idle >= CHILD_IDLE_MS && <StepPause key={`gap-${i}`}>{idleText(idle)} idle</StepPause>
        ),
        <ChildEventRow
          key={`${event.kind}-${event.ix ?? event.at}-${i}`}
          event={event}
          pending={waiting && openAsk(event) && turns.indexOf(event) > lastEnd}
        />,
      ];
    });
  const facts = [
    !!thread.answered && `${plural(thread.answered, 'question')} answered`,
    !ended && lastTurn && `Last turn ${childEnd(lastTurn.end).words}`,
    !!turns[lastEnd]?.files && filesChanged(turns[lastEnd].files!),
    ...(report ? reportFacts(report) : []),
  ].filter(Boolean);
  return (
    <section ref={frame} aria-label={`Started thread ${name}`} className="w-fit max-w-full min-w-0">
      <Card
        title={name}
        onClick={() => actions.select(thread.id)}
        mark={<Mark aria-hidden="true" />}
        tone={ended ? ended.tone : waiting ? 'attention' : 'work'}
        aside={
          waiting ? (
            <Tag tone="attention">Waiting for you</Tag>
          ) : (
            <Text as="span" size="s" tone={ended ? 'neutral' : 'work'}>
              {ended ? ended.state : 'Working'}
            </Text>
          )
        }
      >
        {waiting && (
          <div className="flex items-center gap-2.5 max-sm:flex-col max-sm:items-stretch">
            <Text className="min-w-0 flex-1">{question}</Text>
            <Button
              variant="primary"
              size="sm"
              aria-label={`Answer in ${name}`}
              onClick={() => actions.select(thread.id)}
            >
              Answer
              <ArrowUpRight aria-hidden="true" />
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-1">
          {facts.length > 0 && (
            <Text size="s" tone="neutral">
              {facts.map((fact, i) => (
                <Fragment key={i}>
                  {i > 0 && ' · '}
                  {fact}
                </Fragment>
              ))}
            </Text>
          )}
          {facts.length > 0 && (
            <span aria-hidden="true" className="text-caption text-faint">
              ·
            </span>
          )}
          <TurnLine
            time={plural(total, 'event')}
            detailPlace="elsewhere"
            open={view.open}
            onOpenChange={(open) => setView((v) => ({ ...v, open }))}
          />
        </div>
        {view.open && (
          <StepList joined label={`Events of ${name}`} clocks={CLOCKS}>
            {rows()}
          </StepList>
        )}
      </Card>
    </section>
  );
});
