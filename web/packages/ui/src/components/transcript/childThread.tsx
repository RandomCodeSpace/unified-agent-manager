import {
  Archive,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleCheck,
  CircleStop,
  ClipboardCheck,
  CornerDownRight,
  Gauge,
  FileDiff,
  Hourglass,
  MessageCircle,
  MessageCircleQuestion,
  Pause,
  RotateCw,
  Ship,
  TriangleAlert,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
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
import type { ChildEvent, ChildThread, HandoffReport, SessionSummary, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { shownState, taskNeed, WAITING } from '../../lib/tasks';
import { FileRef, Markdown, Summary, clockTime, dateTime } from '../common';
import { TaskList, useTaskActions } from '../taskActions';
import { Button, rowClass } from '../ui/button';
import { Uam } from '../ui/uam';
import { Chip } from '../ui/chip';
import { CardedThreads, type Wake } from './shared';
import { STEP_GRID, StepFrame, StepGap, edgeOf, type Edge } from './stepFrame';

/**
 * A `uam thread:` note (create_task.go): the Thread's quoted name, its ID, then what happened; an end
 * note's last reply follows "Its last reply:". The journal hands notices back with line breaks as
 * spaces, so the reply is cut at that marker, not at a line break.
 */
const THREAD_NOTE =
  /^uam thread: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\), which you started, (.*?)(?: Its last reply:[\s\S]*| uam data \([\s\S]*|\n[\s\S]*)?$/;

/** A `uam trail:` note (trails.go): the running Thread's quoted name and ID, the file it edited and when; the agent's instruction after it is not shown. */
const TRAIL_NOTE =
  /^uam trail: Thread "((?:[^"\\]|\\.)*)" \(([^)]+)\) edited (.+?) (\d+ min ago) and is still running\./;

/** The head of a drawing change note (the drawing editor of earlier versions): the owner made the changes, so only the agent gets their list. */
const DRAWING_NOTE = /^The user edited (.+?) since your version \((v\d+ → v\d+)\):/;

/** A drawing selection note (the drawing editor of earlier versions): the file after the head, the picked elements up to the tail. */
const SELECTION_NOTE = 'The user selected in ';
const SELECTION_TAIL = '. Their message refers to these.';

/** A `uam memory:` note (memory.go): its first sentence, then what uam pinned after a compaction. */
const MEMORY_NOTE = /^uam memory: ([^.]*\.)\s*([\s\S]*)$/;

/** Where each uam note of a notice starts, the line breaks between them gone or not. */
// One whitespace character, and a file name without spaces: patterns that cannot backtrack (Sonar S8786).
const NOTE_START =
  /\s(?=uam (?:thread|trail|budget|memory|place): |The user edited [^\s()]+ since your version \(v\d+ → v\d+\):|The user selected in [^\s()]+: )/;

/** A notice that starts with a uam note UamNotes shows. */
export const UAM_NOTES = /^(?:uam (?:thread|trail|memory|place): |The user edited |The user selected in )/;

/** A notice's notes, one each. */
export const noteParts = (text: string) =>
  text
    .split(NOTE_START)
    .map((part) => part.trim())
    .filter(Boolean);
/** A started Thread's note whose Thread has a card. */
export const cardedNote = (part: string, carded: ReadonlySet<string>) => carded.has(THREAD_NOTE.exec(part)?.[2] ?? '');

/** The Copilot CLI's warning after a resume found tool calls with no result (a `session.warning`, as noticeText words it). */
export const RESUME_WARNING = /^Warning: (\d+) tool call\(s\) had no recorded result at resume\./;

/** The resume warning as one folded line, the CLI's whole text on expand; the turn line already counts the failed calls. */
export function ResumeWarning({ text, className }: Readonly<{ text: string; className?: string }>) {
  const calls = RESUME_WARNING.exec(text)?.[1] ?? '';
  return (
    <div className={cn('flex min-h-8 flex-col justify-center text-caption text-muted', className)}>
      <details>
        <Summary>
          {calls} tool {calls === '1' ? 'call' : 'calls'} had no result at resume
        </Summary>
        <Markdown text={text} className="mt-1 [&_p]:m-0" uam />
      </details>
    </div>
  );
}

/** The check gate's note after a turn's sign-off (check_gate.go): "UAM ran `make test` · 2 failed · …", then the output fenced. */
export const CHECK_GATE = /^UAM ran `([^`\n]+)` · ([^\n]+)/;

/** The prompt the check gate sent: the note before it says so, so it has no bubble. */
export const CHECK_GATE_PROMPT = '[uam] check gate: ';

/**
 * The check gate's note (mock 2B): one line on a 2px rule, `error` for a failure and `success` for a pass, the result
 * words in that tone, and Show output opening the output UAM captured, failures first.
 */
export function CheckGateNote({ text, className }: Readonly<{ text: string; className?: string }>) {
  const [open, setOpen] = useState(false);
  const [, command = '', rest = ''] = CHECK_GATE.exec(text) ?? [];
  const passed = rest.startsWith('passed');
  const [result = '', ...after] = passed ? ['passed', rest.slice('passed'.length).trim()] : rest.split(' · ');
  // The output is the fenced block after the line: its fence lines go.
  const fenced = text.includes('\n\n') ? text.slice(text.indexOf('\n\n') + 2).split('\n') : [];
  const output = fenced.slice(1, -1).join('\n');
  const dot = (
    <span aria-hidden="true" className="text-faint">
      ·
    </span>
  );
  return (
    <div className={cn('flex flex-col text-caption', className)}>
      <div
        className={cn(
          'flex min-h-6 flex-wrap items-center gap-x-1.5 border-l-2 pl-3 text-muted',
          passed ? 'border-success' : 'border-error',
        )}
      >
        <span>
          <Uam /> ran
        </span>
        <code className="font-mono text-code-sm text-body">{command}</code>
        {dot}
        <span className={cn('font-medium', passed ? 'text-success' : 'text-error')}>{result}</span>
        {after.filter(Boolean).map((part) =>
          passed ? (
            <span key={part}>{part}</span>
          ) : (
            <span key={part} className="contents">
              {dot}
              <span>{part}</span>
            </span>
          ),
        )}
        {output && (
          <Button variant="link" className="ml-1.5" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide output' : 'Show output'}
          </Button>
        )}
      </div>
      {open && (
        <pre className="mt-1 ml-3.5 max-h-80 self-start overflow-auto rounded-md bg-sunken p-3 font-mono text-code-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-body">
          {output}
        </pre>
      )}
    </div>
  );
}

/** A Go-quoted name as written, when it is not also a JSON string. */
function unquote(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/**
 * uam's notes to the agent, one line each: Threads this one started and running Threads that
 * edited a file link to the Thread; a drawing the owner edited shows only its file. The agent gets
 * the started Threads' replies and the drawings' change lists; the transcript does not repeat
 * them. A started Thread with a card (ChildCard) has no line here. Other notes show as other notices do.
 */
export function UamNotes({ text, className }: Readonly<{ text: string; className?: string }>) {
  const actions = useTaskActions();
  const carded = useContext(CardedThreads);
  const thread = (name: string, id: string) => (
    <button
      type="button"
      className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
      onClick={() => actions.select(id)}
    >
      {unquote(name)}
    </button>
  );
  return (
    <div className={cn('flex min-h-8 flex-col justify-center text-caption text-muted', className)}>
      {noteParts(text)
        .filter((part) => !cardedNote(part, carded))
        .map((part, index) => {
          const ended = THREAD_NOTE.exec(part);
          if (ended)
            return (
              <p key={index} className="m-0">
                Thread {thread(ended[1], ended[2])} {ended[3]}
              </p>
            );
          const trail = TRAIL_NOTE.exec(part);
          if (trail)
            return (
              <p key={index} className="m-0">
                Thread {thread(trail[1], trail[2])} edited <FileRef text={trail[3]} /> {trail[4]} and is still running.
              </p>
            );
          const drawing = DRAWING_NOTE.exec(part);
          if (drawing)
            return (
              <p key={index} className="m-0">
                You edited <FileRef text={drawing[1]} /> ({drawing[2]}).
              </p>
            );
          if (part.startsWith(SELECTION_NOTE) && part.endsWith(SELECTION_TAIL)) {
            const colon = part.indexOf(': ');
            return (
              <p key={index} className="m-0">
                You selected {part.slice(colon + 2, -SELECTION_TAIL.length)} in{' '}
                <FileRef text={part.slice(SELECTION_NOTE.length, colon)} />.
              </p>
            );
          }
          const memory = MEMORY_NOTE.exec(part);
          if (memory) {
            return (
              <details key={index}>
                <Summary>{memory[1].charAt(0).toUpperCase() + memory[1].slice(1)}</Summary>
                <p className="m-0 mt-1 break-words whitespace-pre-wrap">{memory[2]}</p>
              </details>
            );
          }
          return <Markdown key={index} text={part} className="[&_p]:m-0" uam />;
        })}
    </div>
  );
}

/** How a started Thread's turn or stage ended, in the card's words: the state word, the timeline's words and the mark. */
const CHILD_ENDS: Record<string, { state: string; words: string; icon: LucideIcon; tone: string }> = {
  completed: { state: 'Completed', words: 'completed', icon: CircleCheck, tone: 'text-success' },
  owner: { state: 'Stopped by you', words: 'stopped by you', icon: CircleStop, tone: 'text-faint' },
  cancelled: { state: 'Stopped', words: 'stopped', icon: CircleStop, tone: 'text-faint' },
  failed: { state: 'Failed', words: 'failed', icon: TriangleAlert, tone: 'text-error' },
  retrying: { state: 'Retrying', words: 'retrying', icon: RotateCw, tone: 'text-warning' },
  interrupted: { state: 'Interrupted', words: 'interrupted', icon: Pause, tone: 'text-warning' },
  settled: { state: 'Settled', words: 'settled', icon: Archive, tone: 'text-faint' },
  archived: { state: 'Archived', words: 'archived', icon: Archive, tone: 'text-faint' },
  // It has no turn yet, or waits for its next one.
  waiting: { state: WAITING, words: 'waiting to start', icon: Hourglass, tone: 'text-faint' },
};
const childEnd = (code = '') =>
  CHILD_ENDS[code] ?? {
    state: code.charAt(0).toUpperCase() + code.slice(1),
    words: code,
    icon: CircleStop,
    tone: 'text-faint',
  };
/** A stage change is not a turn's end. */
const turnEnd = (e: ChildEvent) => e.kind === 'end' && e.end !== 'settled' && e.end !== 'archived';
const filesChanged = (n: number) => `${n} ${n === 1 ? 'file' : 'files'} changed`;
/** The time between two events, to the minute. */
const idleText = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
/** Events this far apart show the time between them. */
const CHILD_IDLE_MS = 5 * 60000;
/** Above this many events the timeline shows the first and the last six. */
const CHILD_ROWS = 7;

function ChildEventRow({
  event,
  pending,
  edge,
  tabIndex,
}: Readonly<{ event: ChildEvent; pending: boolean; edge: Edge; tabIndex?: number }>) {
  const words = 'py-[3px] text-caption break-words text-body';
  // A question may wrap: its clock stays on its first line.
  const grid = cn(STEP_GRID, '[&>span:first-child]:self-start');
  switch (event.kind) {
    case 'started':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<CornerDownRight aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
        >
          <div className={words}>Started by this Thread</div>
        </StepFrame>
      );
    case 'ask':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<MessageCircleQuestion aria-hidden="true" />}
          iconClass="text-attention"
          edge={edge}
          className={grid}
        >
          <div className={words}>
            {event.ask}
            {event.answer !== undefined && event.answer !== '' && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-attention">you answered</span>{' '}
                <span className="font-medium text-ink">{event.answer}</span>
              </>
            )}
            {event.expired && !event.answer && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-muted">expired</span>
              </>
            )}
            {pending && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-attention">waiting for you</span>
              </>
            )}
          </div>
        </StepFrame>
      );
    case 'end': {
      const end = childEnd(event.end);
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<end.icon aria-hidden="true" />}
          iconClass={end.tone}
          edge={edge}
          className={grid}
        >
          <div className={words}>
            {turnEnd(event) ? (
              <>
                Turn ended<span className="text-faint"> · </span>
                {end.words}
              </>
            ) : (
              end.state
            )}
            {!!event.files && (
              <>
                <span className="text-faint"> · </span>
                {filesChanged(event.files)}
              </>
            )}
          </div>
        </StepFrame>
      );
    }
    case 'report':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<ClipboardCheck aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
          under={event.report && <ReportRows report={event.report} />}
        >
          <div className={words}>Hand-off report</div>
        </StepFrame>
      );
    default:
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<MessageCircle aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
        >
          <div className={words}>You sent it a message</div>
        </StepFrame>
      );
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const Ref = ({ name }: Readonly<{ name: string }>) => <code className="font-mono text-code-sm text-body">{name}</code>;

/** A hand-off report's rows under its event: the checks it lists (failed and unverified only), the commits ahead, the merge check. */
function ReportRows({ report: r }: Readonly<{ report: HandoffReport }>) {
  const more = (r.failed ?? 0) + (r.unverified ?? 0) - (r.checks?.length ?? 0);
  const rows: [string, ReactNode][] = [];
  if (r.checks?.length)
    rows.push([
      'Checks',
      <>
        {r.checks.map((c, i) => (
          <span key={i} className="block">
            <Ref name={c.command} />{' '}
            <span className={cn(c.failed && 'text-error')}>{c.failed ? 'failed' : 'unverified'}</span>
            {c.detail && c.detail !== 'failed' && `, ${c.detail}`}
          </span>
        ))}
        {more > 0 && <span className="block">{plural(more, 'more check', 'more checks')}</span>}
      </>,
    ]);
  if (r.ahead !== undefined)
    rows.push([
      'Commits',
      <>
        {r.ahead} ahead of {r.base ? <Ref name={r.base} /> : 'its base'}
        {r.branch && (
          <>
            {' '}
            on <Ref name={r.branch} />
          </>
        )}
      </>,
    ]);
  if (r.merge)
    rows.push([
      'Merge',
      r.merge === 'clean' ? (
        <>Merges into {r.base ? <Ref name={r.base} /> : 'its base'} without conflicts (read-only check)</>
      ) : r.merge === 'merged' ? (
        <>Already merged into {r.base ? <Ref name={r.base} /> : 'its base'}</>
      ) : r.merge === 'conflicts' ? (
        <span className="text-error">
          Conflicts
          {r.conflicts?.length ? (
            <>
              {' '}
              in{' '}
              {r.conflicts.map((f, i) => (
                <Fragment key={f}>
                  {i > 0 && ', '}
                  <Ref name={f} />
                </Fragment>
              ))}
            </>
          ) : null}
        </span>
      ) : (
        'Merge check unavailable'
      ),
    ]);
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 pb-1 text-caption text-body">
      {rows.map(([term, value]) => (
        <Fragment key={term}>
          <dt className="text-muted">{term}</dt>
          <dd className="m-0 break-words">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** A hand-off report on the card's second line: a failed check in red, the commits ahead, how it merges. Passes are never listed, so none are counted. */
function reportFacts(r: HandoffReport): ReactNode[] {
  const facts: ReactNode[] = [];
  if (r.failed)
    facts.push(
      <span className="inline-flex items-center gap-1 font-medium text-error">
        <X aria-hidden="true" className="size-3" />
        {plural(r.failed, 'check', 'checks')} failed
      </span>,
    );
  if (r.unverified) facts.push(<>{plural(r.unverified, 'check', 'checks')} unverified</>);
  if (r.ahead !== undefined)
    facts.push(
      <span className="inline-flex items-center gap-1">
        <ArrowUp aria-hidden="true" className="size-3 text-faint" />
        {r.ahead ? plural(r.ahead, 'commit', 'commits') : 'no commits'} ahead
        {r.base && (
          <>
            {' '}
            of <Ref name={r.base} />
          </>
        )}
      </span>,
    );
  if (r.merge === 'clean' || r.merge === 'merged')
    facts.push(
      <span className="inline-flex items-center gap-1">
        <Check aria-hidden="true" className="size-3 text-faint" />
        {r.merge === 'clean' ? 'merges clean' : 'already merged'}
      </span>,
    );
  if (r.merge === 'conflicts')
    facts.push(
      <span className="inline-flex items-center gap-1 text-error">
        <TriangleAlert aria-hidden="true" className="size-3" />
        merge conflicts
      </span>,
    );
  return facts;
}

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

/** The turn uam started to deliver a started Thread's end note (DESIGN.md wake caption): a caption, not the owner's message, so it has no Edit. */
export function WakeCaption({ timing, className }: Readonly<{ timing: Wake; className?: string }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  return (
    <div role="note" className={cn('flex min-h-7 items-start gap-1.5 text-caption text-muted', className)}>
      <Zap aria-hidden="true" className="mt-1.5 size-3 shrink-0 text-faint" />
      <span className="py-1">
        <Uam /> woke this Thread:{' '}
        {(timing.woke ?? []).map((w, i) => {
          const live = sessions.find((s) => s.id === w.thread);
          const name = live?.name || live?.title || w.name || 'a thread it started';
          return (
            <Fragment key={i}>
              {i > 0 && ' and '}
              {w.thread ? (
                <button
                  type="button"
                  className="font-medium text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
                  onClick={() => actions.select(w.thread)}
                >
                  {name}
                </button>
              ) : (
                name
              )}
              {w.end === 'finished' ? ' finished' : ` was ${w.end}`}
            </Fragment>
          );
        })}
        <span className="text-faint"> · </span>
        <time dateTime={timing.started_at} title={dateTime(timing.started_at)} className="text-meta">
          {clockTime(timing.started_at)}
        </time>
      </span>
    </div>
  );
}

/** A prompt uam sent on its own, and when: its turn's timing and the text the agent got. */
export interface UamPromptTurn {
  timing: TurnTiming;
  text?: string;
}

/** What each prompt uam sends on its own asked the agent: one caption, several folded, and a row of the opened list. */
const UAM_PROMPTS: Record<NonNullable<TurnTiming['uam_prompt']>, { one: string; fold: string; row: string }> = {
  resume_answer: {
    one: 'asked the agent to repeat its question',
    fold: 'while this question waited · asked again each time',
    row: 'The question was asked again.',
  },
  resume_permission: {
    one: 'asked the agent to retry the action that needed permission',
    fold: 'while this permission waited · asked again each time',
    row: 'The action that needed permission was tried again.',
  },
  resume: {
    one: 'asked the agent to continue the unfinished work',
    fold: '· asked the agent to continue each time',
    row: 'The agent was asked to continue.',
  },
  wrap: { one: 'asked the agent for a handoff', fold: '', row: '' },
  ship: { one: 'asked the agent to commit, push and open the request', fold: '', row: '' },
};

/**
 * The prompts uam sent on its own: the note after a restart, the budget's wrap-up and a Ship's. A muted caption as the
 * wake caption is, never the owner's message, so it has no Edit; its chevron opens the exact text the agent got. Restarts in a row fold
 * into one caption with their count, which opens to one row per restart.
 */
export function UamPromptCaption({ turns, className }: Readonly<{ turns: UamPromptTurn[]; className?: string }>) {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const last = turns.at(-1)!;
  const kind = last.timing.uam_prompt ?? 'resume';
  const [Icon, did] =
    kind === 'wrap'
      ? [Gauge, ' stopped the work at the budget']
      : kind === 'ship'
        ? [Ship, ' ships this thread']
        : [RotateCw, ' restarted'];
  const dot = <span className="text-faint"> · </span>;
  const same = turns.every((t) => t.timing.uam_prompt === kind);
  const at = last.timing.started_at;
  return (
    <div role="note" className={cn('flex flex-col gap-1 text-caption text-muted', className)}>
      <div className="flex min-h-7 items-start gap-1.5">
        <Icon aria-hidden="true" className="mt-1.5 size-3 shrink-0 text-faint" />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={textId}
          className="py-1 text-left hover:text-body pointer-coarse:min-h-11"
          onClick={() => setOpen(!open)}
        >
          <Uam />
          {did}
          {turns.length > 1 ? (
            <>
              {` ${turns.length} times `}
              {same ? UAM_PROMPTS[kind].fold : '· asked the agent to pick up each time'}
              {dot}
              {'last '}
            </>
          ) : (
            <>
              {dot}
              {UAM_PROMPTS[kind].one}
              {dot}
            </>
          )}
          <time dateTime={at} title={dateTime(at)} className="text-meta">
            {clockTime(at)}
          </time>
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'ml-1 inline size-3 align-[-0.1em] text-faint transition-transform duration-120 ease-app',
              open && 'rotate-z-90',
            )}
          />
        </button>
      </div>
      {open && (
        <div id={textId} className="ml-4.5 flex flex-col gap-1 border-l border-hairline pl-3">
          {turns.length > 1 && (
            <ol aria-label="Restarts" className="m-0 flex list-none flex-col p-0">
              {turns.map((t) => (
                <li key={t.timing.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
                  <time dateTime={t.timing.started_at} className="text-meta tabular-nums">
                    {clockTime(t.timing.started_at, true)}
                  </time>
                  <span>Restarted. {UAM_PROMPTS[t.timing.uam_prompt ?? 'resume'].row}</span>
                </li>
              ))}
            </ol>
          )}
          {last.text && (
            <pre className="m-0 max-h-80 overflow-auto rounded-sm bg-sunken p-2 font-sans text-caption whitespace-pre-wrap [overflow-wrap:anywhere] text-body">
              {last.text}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** The turn uam started to send a failed pipeline or new review comments back (process note): a caption, not the owner's message, so it has no Edit; Show log or Show comments reveals what was sent. */
export function CICaption({
  timing,
  text,
  className,
}: Readonly<{ timing: TurnTiming; text?: string; className?: string }>) {
  const [open, setOpen] = useState(false);
  const logId = useId();
  const ci = timing.ci!;
  const review = !!ci.comments;
  const label = review || ci.why ? ci.ref : ci.pipeline;
  const link = ci.url ? (
    <a
      href={ci.url}
      target="_blank"
      rel="noreferrer"
      className="text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
    >
      {label}
    </a>
  ) : (
    label
  );
  return (
    <div role="note" className={cn('flex flex-col gap-1 text-caption text-muted', className)}>
      <span className={cn('border-l-2 py-0.5 pl-2', review ? 'border-hairline-strong' : 'border-error')}>
        {review ? (
          <>
            {link}
            <span className="text-faint"> · </span>
            {ci.comments} new review {ci.comments === 1 ? 'comment' : 'comments'}
            <span className="text-faint"> · </span>
            <Uam /> sent {ci.comments === 1 ? 'it' : 'them'} back
          </>
        ) : ci.why ? (
          <>
            {link} {ci.why}
            <span className="text-faint"> · </span>
            <Uam /> asked the agent to solve it ({ci.round} of {ci.of})
          </>
        ) : (
          <>
            Pipeline {link} failed on <code className="font-mono text-body">{ci.branch}</code>
            {!!ci.jobs?.length && (
              <>
                <span className="text-faint"> · </span>
                <span className="font-medium text-error">{ci.jobs.join(', ')}</span>
              </>
            )}
            <span className="text-faint"> · </span>
            <Uam /> sent the failing log back ({ci.round} of {ci.of})
          </>
        )}
        {text && (
          <>
            {' '}
            <button
              type="button"
              aria-expanded={open}
              aria-controls={logId}
              className="text-file-link underline-offset-2 hover:underline"
              onClick={() => setOpen(!open)}
            >
              {open ? 'Hide' : 'Show'} {review ? 'comments' : ci.why ? 'message' : 'log'}
            </button>
          </>
        )}
      </span>
      {open && (
        <pre
          id={logId}
          className="max-h-80 overflow-auto rounded-sm bg-sunken p-2 font-mono text-meta whitespace-pre-wrap text-body"
        >
          {text}
        </pre>
      )}
    </div>
  );
}
