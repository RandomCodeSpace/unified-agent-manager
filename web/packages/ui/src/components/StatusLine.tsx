// The status strip (DESIGN.md Status line): one quiet line over the composer, in three sections.
// Left, the todo list the agents keep as stage blocks (✓ done, ◉ in progress, ⊘ blocked, ○ to do)
// and "2 of 6", a button that opens the list as a reader of its own. Centre, the progress line,
// what happens now ("Thinking · 12s", "Running go test … · 41s", "Needs permission · approve bash", or "Waiting on you · 3m 07s" while the request's card says what is asked), the one
// place that says so; with nothing live, "Now:" and the row the work is at (without a list, what
// the agent says it is doing, `assistant.intent`), a model call being retried and automatic
// compaction running beside the turn ("Compacting in background", words only); after a stop it
// says why, until the next turn. While it is a running command or a streaming thought it is a
// button whose peek lifts the newest output lines, or the thought so far, above it. Then the
// jump arrow, while the reader is away from the bottom. Right, the Thread's subagents as blocks
// (✗ failed, ● running, ✓ done, ○ stopped), there whenever the Thread has any; pressing them opens
// one fixed sheet off the strip's right end (a bottom sheet on a phone), the one home of subagents.
// Before them, the Thread's linked threads ("3 · 1 waiting"), whose reader is the one home of the
// messages between Threads.
// It sits in the dock's overlap, outside the scroller, so coming and going never moves the composer
// or the transcript. The progress line's mark is the pane's one animated element; everything else
// on the strip is still. A subagent's retry stands under its row instead (`SubagentRetry`).

import { Popover as BasePopover } from '@base-ui/react/popover';
import {
  ArrowDown,
  Ban,
  Check,
  ChevronDown,
  Circle,
  CircleDot,
  CircleSmall,
  CircleStop,
  Clock as ClockIcon,
  History,
  ListChecks,
  MessagesSquare,
  Minus,
  Pause,
  RotateCw,
  ShieldQuestionMark,
  Workflow,
  X,
  type LucideProps,
} from 'lucide-react';
import {
  Fragment,
  Suspense,
  forwardRef,
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from 'react';
import { sameOutsideTranscript } from '../state';
import {
  ATTENTION,
  LIVE,
  describeError,
  readOnly,
  type Item,
  type Retry,
  type SessionDetail,
  type Subagent,
  type TodoHistory,
  type TurnTiming,
} from '../api';
import { useApi } from '../ApiContext';
import { cn } from '../lib/cn';
import { retryWords, stopWords } from '../lib/stop';
import { backgroundCommands, commandRunning, countSubagents, subagentName } from '../lib/subagents';
import { fusionStep, reviews } from '../lib/fusion';
import {
  changedTurns,
  ledgerSections,
  ledgerStamp,
  stampAt,
  tallyWords,
  todoLedger,
  todoLine,
  todoSections,
  todoSentence,
  todoTally,
  type TodoLine,
  type TodoTally,
} from '../lib/todos';
import {
  awaitsUser,
  duration,
  elapsedSince,
  isSubagentCall,
  toolKind,
  turnElapsed,
  uamCallText,
  uamToolWord,
} from '../lib/transcript';
import { isRealUserTurn, openCall, turnState } from '../lib/turnState';
import { BreathingDot, Markdown, STATE_LABELS, WorkingMark, clockTime, useOffScreen } from './common';
import { useItemBody } from './Details';
import { Key } from './InlinePicker';
import { LiveOutput } from './LiveOutput';
import { LinkedReader, useLinks } from './Messages';
import { useSheetRequest, useStopConfirming, useSubagentIndex, type SheetTo } from './Subagents';
const SubagentSheetBody = lazy(() => import('./SubagentSheet').then((m) => ({ default: m.SubagentSheetBody })));
import { Reader, type ReaderParts } from './Todos';
import { Appear } from './ui/appear';
import { Blocks, type Block } from './ui/blocks';
import { Button } from './ui/button';
import { PHONE } from './ui/dialog';
import { popupClass } from './ui/menu';
import { PanelHead } from './ui/panel';
import { plural } from './TimeSplit';
import { AnchoredReader, CoveredContext } from './ui/reader';
import { Tip } from './ui/tooltip';
import { ToolText } from './ui/uam';

/** What the line says. */
export type Line =
  | {
      kind: 'working';
      lead: string;
      compacting: boolean;
      retry?: Retry;
      todo?: TodoLine;
      plan?: boolean;
      /** Automatic compaction runs beside the turn. */ background?: boolean;
      /** What happens now, in place of the slot's "Now:" (`liveLine`). */ live?: Live | null;
    }
  | { kind: 'stopped'; short: string; long: string; notYours: boolean }
  | { kind: 'paused'; text: string }
  /** Background work that ended while no turn ran (`useEnded`): its name, how it ended, how long it took. */
  | { kind: 'ended'; id: string; name: string; how: 'finished' | 'ended' | 'failed' | 'stopped'; took?: string };

/**
 * The line for a Thread, or null when it has nothing to say. `working`: a turn runs, or subagents
 * outlived it; `lead` is what the agent says it is doing, or "" (never a made-up verb).
 * `connected`: the event stream is up, so a timing marked unknown is the service's (a turn a
 * restart or close cut off), not the running one this page lost track of while it reconnects.
 */
export function statusLine(
  session: SessionDetail,
  working: boolean,
  compacting: boolean,
  connected = true,
): Line | null {
  // A turn waiting on you still runs: the live line says "Needs answer" or "Needs permission" where the work was.
  if (working || (ATTENTION.includes(session.state) && session.turn_activity?.phase?.kind === 'waiting')) {
    if (compacting)
      return { kind: 'working', lead: 'Compacting the conversation', compacting, live: liveLine(session, compacting) };
    const turn = session.turn_timings?.at(-1);
    // The Thread runs a turn whose timing has not come yet: all there is belongs to the last turn, which ended or was cut off, so the line says "Working" alone.
    const last = turnState(turn, connected);
    if ((last === 'ended' || last === 'cut') && LIVE.includes(session.state))
      return { kind: 'working', lead: '', compacting };
    const activity = session.turn_activity;
    const todo = todoLine(activity?.todos, turn?.started_at);
    return {
      kind: 'working',
      lead: activity?.intent ?? '',
      compacting,
      retry: activity?.retry,
      ...(activity?.plan && todo?.kind === 'list' ? { plan: true } : {}),
      ...(session.compacting_background ? { background: true } : {}),
      todo,
      live: liveLine(session, compacting),
    };
  }
  if (readOnly(session)) return null;
  if (session.state === 'cancelled' && session.stop_reason) {
    const { short, long, notYours } = stopWords(session);
    return { kind: 'stopped', short, long, notYours };
  }
  const objective = session.execution?.objective;
  if (session.execution?.mode === 'autopilot' && objective?.status === 'paused' && objective.pause_reason)
    return { kind: 'paused', text: `Autopilot paused: ${objective.pause_reason}` };
  return null;
}

/**
 * The live line's mark: model work breathes (`dot`), local work turns (`ring`), the model's first token still on its
 * way breathes until WAIT_STILL_MS, then is a still clock (`wait`); you (`you`) and subagents (`subagents`) are still.
 */
export type LiveMark = 'dot' | 'ring' | 'wait' | 'you' | 'subagents';

/** What the turn does now, as the strip's one live line: [mark] phase · detail · elapsed (since `since`); `item` is the running command or the streaming thought the peek shows. */
export interface Live {
  mark: LiveMark;
  uam?: boolean;
  phase: string;
  detail?: string;
  since?: string;
  item?: Item;
}

/** A model call silent this long reads as a wait, not work: its mark stops. */
export const WAIT_STILL_MS = 60_000;

/** How long the last live line stays once nothing is live while the turn still works. */
export const LIVE_HOLD_MS = 1500;

/** The peek opens this long after the pointer comes to rest on the progress line. */
export const PEEK_DELAY_MS = 250;

/** How many of a running command's newest output lines the peek shows. */
export const PEEK_LINES = 6;

const READS = new Set(['view', 'read', 'list']);

/**
 * The live line from what the service says the turn waits on (`turn_activity.phase`) and the main agent's newest
 * items: compaction, you, subagents with the main agent idle, a local tool, the model thinking, writing or not
 * answering yet; once the turn ended, the subagents and commands it left running ("In the background: 1 subagent ·
 * 1 command"). Null when none holds, so the slot's "Now:" (or the intent) comes back.
 */
export function liveLine(session: SessionDetail, compacting: boolean): Live | null {
  const phase = session.turn_activity?.phase;
  if (compacting || phase?.by === 'compaction')
    return {
      mark: 'dot',
      phase: 'Compacting the conversation',
      since: phase?.by === 'compaction' ? phase.since : undefined,
    };
  // A request waits on you, a subagent's too while the main agent still works: the card (the composer, for one
  // question) says what is asked; the line says which kind and who asks, and keeps the wait's clock.
  const asking = waitingAsk(session);
  if (asking)
    return {
      mark: 'you',
      phase: 'Waiting on you',
      ...(asking.detail ? { detail: asking.detail } : {}),
      since: phase?.kind === 'waiting' ? phase.since : asking.since,
    };
  if (phase?.kind === 'waiting') {
    // Only a plan review is left to wait on here, and it is an answer.
    const permission = session.state === 'awaiting_permission' && !session.interactions.some(awaitsUser);
    return {
      mark: 'you',
      phase: STATE_LABELS[permission ? 'awaiting_permission' : 'awaiting_answer'],
      detail: phase.detail,
      since: phase.since,
    };
  }
  // A Fusion phase reviewing the draft calls no tool and writes nothing in the conversation.
  const review = session.turn_activity?.fusion?.phases.find((p) => p.status === 'running' && reviews(p));
  if (review) return { mark: 'dot', phase: `${fusionStep(review.kind)} reviewing`, since: review.started_at };
  const running = session.subagents.filter((s) => s.status === 'running').length;
  const commands = backgroundCommands(session.background_tasks).filter(commandRunning).length;
  // The turn ended: what still runs was left in the background, and nothing waits on it.
  if (!LIVE.includes(session.state) && (running || commands))
    return {
      mark: 'subagents',
      phase: `In the background: ${[
        running ? plural(running, 'subagent') : '',
        commands ? plural(commands, 'command') : '',
      ]
        .filter(Boolean)
        .join(' · ')}`,
    };
  const waiting = `Waiting on ${plural(running, 'subagent')}${commands ? ` · ${plural(commands, 'command')} running` : ''}`;
  if (running && phase && (phase.by === 'subagent' || (!!phase.calls && phase.calls === phase.subagents)))
    return { mark: 'subagents', phase: waiting };
  if (!phase) return null;
  const items = (session.recent_items ?? session.items).filter((i) => !i.agent_id);
  if (phase.kind === 'local') {
    const tool = phase.tool ?? '';
    const calls = items.filter((i) => i.kind === 'tool' && openCall(i.tool?.status) && !isSubagentCall(i));
    // A plain local phase may be a subagent's tool mid-turn: with no call of the main agent's running, it waits on them.
    if (running && !calls.length) return { mark: 'subagents', phase: waiting };
    const reads = calls.filter((i) => READS.has(i.tool?.name.toLowerCase() ?? '')).length;
    const kind = toolKind(tool);
    const arg = phase.detail || tool;
    const words = READS.has(tool.toLowerCase())
      ? reads > 1
        ? `Reading ${plural(reads, 'file')}`
        : `Reading ${arg}`
      : kind === 'file'
        ? `Editing ${arg}`
        : kind === 'search'
          ? `Searching ${arg}`
          : kind === 'command'
            ? `Running ${arg}`
            : `Running ${[tool, phase.detail].filter(Boolean).join(' ')}`;
    // The phase names the oldest running tool, so the peek's output is the oldest running command's.
    const item = kind === 'command' ? calls.find((i) => toolKind(i.tool?.name ?? '') === 'command') : undefined;
    // A call on a background shell (a read of it) counts from the shell's start, as the shell's own row does: one command, one clock.
    const shell = calls.find((i) => i.tool?.name === tool)?.tool?.shell_id;
    const started = shell
      ? backgroundCommands(session.background_tasks).find((c) => c.id === shell && commandRunning(c))?.started_at
      : undefined;
    return {
      mark: 'ring',
      phase: words,
      since: started ?? phase.since,
      ...(uamToolWord(tool, phase.detail) && { uam: true }),
      ...(item ? { item } : {}),
    };
  }
  // The model: what its newest item since the call began is says whether it thinks or writes; nothing yet is a wait.
  const last = items.at(-1);
  const fresh = last && !(Date.parse(last.time) < Date.parse(phase.since)) ? last.kind : undefined;
  if (fresh === 'reasoning') return { mark: 'dot', phase: 'Thinking', since: phase.since, item: last };
  if (fresh === 'assistant') {
    const t = session.turn_timings?.at(-1);
    const rate = t?.output_tokens && t.generation_ms ? Math.round(t.output_tokens / (t.generation_ms / 1000)) : 0;
    return {
      mark: 'dot',
      phase: 'Writing the reply',
      since: phase.since,
      ...(rate > 0 ? { detail: `${rate} tok/s` } : {}),
    };
  }
  return { mark: 'wait', phase: 'Waiting for the model', since: phase.since };
}

/**
 * The request the live line says waits on you, as the Thread list ranks them (a permission first): the subagent that
 * asks ("Sales region analysis asks"), and since when. The main agent's kind is not repeated: the header and the Thread
 * row say it. Null when none waits.
 */
export function waitingAsk(session: Pick<SessionDetail, 'interactions' | 'subagents'>): {
  detail?: string;
  since: string;
} | null {
  const waiting = session.interactions.filter((ix) => awaitsUser(ix) && ix.kind !== 'plan_review');
  const ask = waiting.find((ix) => ix.kind === 'permission') ?? waiting[0];
  if (!ask) return null;
  const permission = ask.kind === 'permission';
  const agent = ask.agent_id ? session.subagents.find((s) => s.id === ask.agent_id) : undefined;
  const who = ask.agent_id ? (agent ? subagentName(agent) : 'A subagent') : '';
  if (!who) return { since: ask.time };
  return { detail: `${who} ${permission ? 'needs permission' : 'asks'}`, since: ask.time };
}

/** "41s", "1m 04s", "1h 02m": the live line's elapsed time, to the second under an hour. */
export function liveClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/** A running subagent's block glyph: a small filled dot, still (the ring stays at the running step). */
const RunningDot = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>(function RunningDot(props, ref) {
  return <CircleSmall ref={ref} {...props} className={cn(props.className, 'text-activity')} fill="currentColor" />;
});

/** The todo list's stages as blocks, those with rows only: ✓ done, ◉ in progress, ⊘ blocked, ○ to do (and "3 open" for counts kept before the split). */
export function todoBlocks(tally: TodoTally): Block[] {
  const n = (status: string) => tally.stages.find((s) => s.status === status)?.n ?? 0;
  const blocks: Block[] = [
    { key: 'done', tone: 'success', Icon: Check, label: tally.done, title: `${tally.done} done` },
    {
      key: 'in_progress',
      tone: 'accent',
      Icon: CircleDot,
      label: n('in_progress'),
      title: `${n('in_progress')} in progress`,
    },
    { key: 'blocked', tone: 'warning', Icon: Ban, label: n('blocked'), title: `${n('blocked')} blocked` },
    { key: 'pending', tone: 'none', Icon: Circle, label: n('pending'), title: `${n('pending')} to do` },
    { key: 'open', tone: 'none', label: `${tally.open} open`, title: `${tally.open} open` },
  ];
  return blocks.filter((b) => (b.key === 'open' ? tally.open : b.label));
}

/**
 * The strip's todo counts as one sentence, "3 of 6 done · 1 in progress · 1 blocked", stages with no rows left out
 * (rows to do are the rest of the total). A strip under 760px keeps "3/6 · 1 blocked", one under 400px "3/6 ⊘1": the
 * strip's own width decides, so the Changes panel narrowing it compacts it too. `idle`: no turn runs, so only the
 * rows left open count ("1 blocked", "1 in progress · 2 to do"); what is done is history.
 */
function TodoCountLine({ tally, idle = false }: Readonly<{ tally: TodoTally; idle?: boolean }>) {
  const n = (status: string) => tally.stages.find((s) => s.status === status)?.n ?? 0;
  const working = n('in_progress');
  const blocked = n('blocked');
  if (idle) {
    const open = [
      working > 0 && <span key="in_progress">{`${working} in progress`}</span>,
      blocked > 0 && <span key="blocked" className="text-warning">{`${blocked} blocked`}</span>,
      n('pending') > 0 && <span key="pending">{`${n('pending')} to do`}</span>,
      tally.open > 0 && <span key="open">{`${tally.open} open`}</span>,
    ].filter(Boolean);
    return (
      <span className="shrink-0 tabular-nums">
        {open.map((part, i) => (
          <Fragment key={i}>
            {i > 0 && ' · '}
            {part}
          </Fragment>
        ))}
      </span>
    );
  }
  return (
    <span className="shrink-0 tabular-nums">
      <span className="text-body">
        <span className="@max-[760px]/strip:hidden">{`${tally.done} of ${tally.total} done`}</span>
        <span className="@min-[760px]/strip:hidden">{`${tally.done}/${tally.total}`}</span>
      </span>
      {working > 0 && <span className="@max-[760px]/strip:hidden">{` · ${working} in progress`}</span>}
      {blocked > 0 && (
        <>
          <span className="@max-[400px]/strip:hidden">
            {' · '}
            <span className="text-warning">{`${blocked} blocked`}</span>
          </span>
          <span className="inline-flex items-center gap-0.5 pl-1.5 text-warning @min-[400px]/strip:hidden">
            <Ban className="size-3" />
            {blocked}
          </span>
        </>
      )}
      {tally.open > 0 && <span className="@max-[760px]/strip:hidden">{` · ${tally.open} open`}</span>}
    </span>
  );
}

/** The subagents' states as blocks, those with any only: ✗ failed, ● running, ✓ done, ○ stopped. */
export function subagentBlocks(subagents: readonly Subagent[]): Block[] {
  const c = countSubagents(subagents);
  const blocks: Block[] = [
    { key: 'failed', tone: 'error', Icon: X, label: c.failed, title: `${c.failed} failed` },
    { key: 'running', tone: 'accent', Icon: RunningDot, label: c.running, title: `${c.running} running` },
    { key: 'done', tone: 'success', Icon: Check, label: c.done, title: `${c.done} done` },
    { key: 'stopped', tone: 'none', Icon: Circle, label: c.stopped, title: `${c.stopped} stopped` },
  ];
  return blocks.filter((b) => b.label);
}

/** "Subagents: 5, 1 failed, 3 running, 1 done" for the strip's name; "or more" while older ones wait in the record. */
function subagentSentence(subagents: readonly Subagent[], before?: string): string {
  return `Subagents: ${subagents.length}${before ? ' or more' : ''}${subagentBlocks(subagents)
    .map((b) => `, ${b.title}`)
    .join('')}`;
}

const Sep = ({ className }: Readonly<{ className?: string }>) => (
  <span className={cn('shrink-0 text-faint', className)}>·</span>
);

/** The timings of the turns that changed the todo list, in order: the history button's count. */
const todoTurns = (session: SessionDetail) => changedTurns(session.turn_timings);

/**
 * The strip draws the button to its list of agents and commands: the Thread has subagents, background
 * commands, or runs on Copilot Fusion (whose turns the list reads from the record) and has had a turn.
 */
export function stripHasAgents(session: SessionDetail): boolean {
  return (
    session.subagents.length > 0 ||
    backgroundCommands(session.background_tasks).length > 0 ||
    !!session.turn_activity?.fusion ||
    (session.model === 'auto' && !!session.turn_timings?.length)
  );
}

/** The strip draws a todo button, working or idle: a known list with rows, or turns that changed one (the history). Task.tsx keeps the jump arrow on the row then. */
export function stripHasTodos(session: SessionDetail): boolean {
  const todos = session.turn_activity?.todos;
  return !!(todos?.known && todos.counts.total) || todoTurns(session).length > 0;
}

/**
 * A strip button: the ghost Button's tonal ramp (`fill-hover`, pressed and open `fill-strong`), switched at once. Not a
 * `Button`: its `[&_svg]` size would resize the Blocks glyphs inside.
 */
const STRIP =
  'flex h-8 items-center rounded-sm px-2 text-left text-caption text-muted hover:bg-fill-hover active:bg-fill-strong aria-expanded:bg-fill-strong pointer-coarse:h-11 @max-[400px]/strip:gap-1.5 @max-[400px]/strip:px-1.5';

/**
 * The strip in three sections on one row: the todo list, the progress line and the subagents,
 * with the jump arrow before the subagents while `jump` (the reader is away from the bottom).
 * Each button's name is a sentence (sr-only), the words on screen are hidden from assistive
 * tech, and a polite live region beside them speaks only what `useCue` lets through. The todo
 * list opens a reader of its own beside its button; the subagents open the sheet, the index, and so
 * does a reply's chip in the conversation (`useSheetRequest`), on that reply's list; a subagent
 * itself opens in the Conversation pane. Each lights and lifts alone. `hidden` gives its place to another strip (the sheet then
 * opens from the bottom, and the arrow stands alone). `error`: why the last jump to a subagent
 * did not land, said in the sheet.
 */
export const StatusLine = memo(
  function StatusLine({
    line: given,
    session,
    since,
    hidden,
    hideTodos = false,
    error,
    jump,
    onJump,
  }: Readonly<{
    line: Line | null;
    session: SessionDetail;
    /** When the subagents that outlived the turn started, which the clock then counts from. */
    since?: string;
    hidden: boolean;
    /** A subagent fills the Conversation pane: the Thread's todo list and its history are not its own. */
    hideTodos?: boolean;
    error?: string;
    /** The reader is away from the bottom: the arrow shows. */
    jump: boolean;
    onJump: MouseEventHandler<HTMLButtonElement>;
  }>) {
    // A working line with nothing of its own (no list, no stated intent, no compaction, no retry) says "Working":
    // the strip is never blank while a turn works. Subagents that outlived the turn (`since`) also count their time.
    // Between a tool's end and the next model call nothing is live for a moment: the last live line holds for LIVE_HOLD_MS, so the strip does not blink.
    const held = useHeld(given?.kind === 'working' ? given.live : null, given?.kind === 'working', LIVE_HOLD_MS);
    const ended = useEnded(session);
    const line = given?.kind === 'working' && !given.live && held ? { ...given, live: held } : (given ?? ended);
    const shownLine = hidden ? null : line;
    const index = useSubagentIndex();
    const any = !!index?.subagents.length;
    const subagents = hidden || !any ? undefined : index!.subagents;
    const running = subagents ? countSubagents(subagents).running : 0;
    // Only inside a Thread, whose scope holds the list it opens.
    const listable = !!index && (any || stripHasAgents(session));
    const agents = !hidden && listable;
    const timing = session.turn_timings?.at(-1);
    // The live region still says a turn started when the strip draws nothing for it.
    const spoken = hidden ? null : line;
    const cue = useCue(spoken, timing?.id ?? '');
    const api = useApi();
    const activity = session.turn_activity?.todos;
    const known = activity?.known && activity.counts.total ? activity : undefined;
    const turns = hideTodos ? [] : todoTurns(session);
    // The history read: with the list unknown (a closed Thread) the last list uam wrote stands in for it, and the ledger reads the records afresh each time it opens.
    const [history, setHistory] = useState<{ id: string; data?: TodoHistory; error?: string } | null>(null);
    const kept = history?.id === session.id ? history : null;
    const reading = useRef<AbortController | null>(null);
    const read = useCallback(
      (id: string) => {
        reading.current?.abort();
        const controller = new AbortController();
        reading.current = controller;
        api.todoHistory(id, controller.signal).then(
          (data) => setHistory({ id, data }),
          (err: unknown) => {
            if (!controller.signal.aborted) setHistory({ id, error: describeError(err) });
          },
        );
      },
      [api],
    );
    useEffect(() => () => reading.current?.abort(), []);
    const wantLive = !known && turns.length > 0;
    useEffect(() => {
      if (wantLive) read(session.id);
    }, [wantLive, turns.length, session.id, read]);
    const keptView = kept?.data?.live?.known && kept.data.live.counts.total ? kept.data.live : undefined;
    const shownView = known ?? keptView;
    const working = line?.kind === 'working';
    // Idle, the latest turn's todo card states these same counts (TurnTodoCard): the strip leaves them to it and keeps the history.
    const latest = session.turn_timings?.at(-1);
    const told =
      !working &&
      !!shownView &&
      !!latest?.ended_at &&
      latest === turns.at(-1) &&
      tallyWords(todoTally(latest.todo!)) === tallyWords(todoTally(shownView.counts));
    // Idle, a list with every row done is history: the strip shows a list only while rows are left open.
    const settled = !working && !!shownView && (shownView.counts.done ?? 0) >= (shownView.counts.total ?? 0);
    const view = hideTodos || told || settled ? undefined : shownView;
    const list = line?.kind === 'working' ? line.todo : undefined;
    // Idle, or working with a list the line says nothing of (untouched, all done), the counts alone draw the blocks.
    const tally = view ? (list ?? todoTally(view.counts)) : undefined;
    const plan = shownLine?.kind === 'working' && shownLine.plan;
    const todoId = useId();
    const historyId = useId();
    const readerId = useId();
    const linksId = useId();
    const links = useLinks(session.id);
    const row = useRef<HTMLDivElement>(null);
    // Phone or not is chosen as a reader opens, so a resize does not remount it. The todo and history readers hang off their buttons.
    const [todoReader, setTodoReader] = useState<{ open: boolean; phone: boolean; anchor: HTMLElement } | null>(null);
    const [historyReader, setHistoryReader] = useState<{ open: boolean; phone: boolean; anchor: HTMLElement } | null>(
      null,
    );
    const [linksReader, setLinksReader] = useState<{ open: boolean; phone: boolean; anchor: HTMLElement } | null>(null);
    // The sheet: `opener` takes the focus back, `lift` is the strip button drawn above the dim, `to` where it opens;
    // `n` counts the openings, so a new one starts afresh; `leaving`: it closes for a jump into the conversation.
    const [reader, setReader] = useState<{
      open: boolean;
      phone: boolean;
      opener: HTMLElement | null;
      lift: HTMLElement | null;
      to: SheetTo | null;
      n: number;
      leaving: boolean;
    } | null>(null);
    const confirming = useStopConfirming();
    // With nothing left to show (the turn ended, the conversation closed), a reader goes too.
    if (reader && !listable) setReader(null);
    if (todoReader && !view) setTodoReader(null);
    if (historyReader && !turns.length) setHistoryReader(null);
    if (linksReader && !links.available) setLinksReader(null);
    const sheetMode = () => window.matchMedia(PHONE).matches || hidden;
    // A subagent row or chip in the conversation opens the same sheet, on the subagent or the reply's list; a jump closes it.
    const request = useSheetRequest();
    const [seen, setSeen] = useState(request?.n);
    if (request && request.n !== seen) {
      setSeen(request.n);
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (request.to)
        setReader({
          open: true,
          phone: sheetMode(),
          opener,
          lift: document.getElementById('subagents-link'),
          to: request.to,
          n: (reader?.n ?? 0) + 1,
          leaving: false,
        });
      else if (reader?.open) setReader({ ...reader, open: false, leaving: true });
    }
    // A stop's confirmation sits outside the sheet: a press there is not a press away from it.
    const close = () => {
      if (!confirming) setReader((r) => r && { ...r, open: false });
    };
    const closed = () => setReader(null);
    const rowShown = !!(shownLine || agents || (!hidden && (view || turns.length || links.available)));
    const arrow = (
      <Appear show={jump} className={cn('shrink-0', !rowShown && 'ml-auto')}>
        <Tip label="Jump to bottom">
          <Button
            variant="secondary"
            size="icon"
            aria-label="Jump to bottom"
            className="bg-raised shadow-float not-aria-disabled:hover:bg-canvas not-aria-disabled:active:bg-sunken"
            onClick={onJump}
          >
            <ArrowDown />
          </Button>
        </Tip>
      </Appear>
    );
    const names = new Map(session.subagents.map((s) => [s.id, s.label || s.name]));
    // The ledger: every row the turns kept, the live list (this page's, when known) as its newest state.
    const records = kept?.data ? { ...kept.data, live: known ?? kept.data.live } : null;
    const ledger = records ? todoLedger(records, session.turn_timings) : [];
    const byId = new Map(ledger.map((r) => [r.todo.id, r]));
    const lastTurn = turns.at(-1);
    const parts: ReaderParts | null =
      view && tally
        ? {
            todos: view.todos,
            counts: view.counts,
            facts: [
              working
                ? view.touched
                  ? ''
                  : 'Left by the last turn; this turn has not changed it yet'
                : lastTurn?.ended_at
                  ? `As the last turn left it, ${clockTime(lastTurn.ended_at)}`
                  : '',
              view.omitted ? `${view.omitted} more not shown` : '',
            ].filter(Boolean),
            sections: todoSections(view),
            rows: view.todos,
            now: working ? view.now : undefined,
            foot: 'Read only · to change it, ask in the chat',
            name: (t) => names.get(t.agent_id ?? ''),
            blocks: <Blocks items={todoBlocks(tally)} className="self-start" />,
            history: records,
            timings: session.turn_timings,
            pending: !kept,
          }
        : null;
    const ledgerParts: ReaderParts = {
      todos: [],
      counts: {},
      glyph: History,
      right: (
        <span className="shrink-0 text-caption tabular-nums text-muted">{`${plural(ledger.length, 'row')} · ${plural(turns.length, 'turn')}`}</span>
      ),
      facts: [
        kept?.data
          ? 'Every row the agents kept, with when it changed; rows they removed stay here'
          : (kept?.error ?? '…'),
      ],
      sections: ledgerSections(ledger),
      rows: ledger.map((r) => r.todo),
      foot: 'Kept by uam when each turn ended',
      history: records,
      timings: session.turn_timings,
      name: (t) => byId.get(t.id)?.todo.agent ?? names.get(t.agent_id ?? ''),
      stamp: (t) => {
        const r = byId.get(t.id);
        const at = r && stampAt(r);
        return (
          r && (
            <>
              {ledgerStamp(r, at ? clockTime(at) : '')}
              {r.removed && <span className="text-muted"> · removed from the list since</span>}
            </>
          )
        );
      },
    };
    return (
      <>
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {spoken ? cue : ''}
        </div>
        {rowShown ? (
          // Three sections on one row: the list and its history, the progress line, then the arrow and the subagents, each lit and lifted on its own.
          // The row is a container: the counts compact by its width, not the screen's, so the progress line keeps its room
          // when the Changes panel narrows the pane. Under 760px the todo reads "3/8" and the history its count; under 560px
          // the subagents keep the failed block and "3/5"; under 400px the todo reads "3/8 ⊘1" and the history its glyph.
          <div
            ref={row}
            className="@container/strip flex h-8 min-w-0 flex-1 items-center gap-1 bg-canvas pointer-coarse:h-11"
          >
            {view && tally && (
              <button
                type="button"
                onClick={(e) => {
                  setTodoReader({ open: true, phone: window.matchMedia(PHONE).matches, anchor: e.currentTarget });
                  // The reader groups the rows by the turn that added each, which only the kept records say.
                  read(session.id);
                }}
                aria-haspopup="dialog"
                aria-expanded={todoReader?.open === true}
                aria-controls={todoReader?.open ? todoId : undefined}
                className={cn(STRIP, 'shrink-0 gap-2')}
              >
                {/* The blocks dim while a working turn has not touched the last turn's list; a phone keeps the glyph and the count. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex items-center gap-2 @max-[400px]/strip:gap-1.5',
                    list?.kind === 'carried' && 'opacity-55',
                  )}
                >
                  <ListChecks className="size-3.5 shrink-0 text-muted" />
                  <TodoCountLine tally={tally} idle={!working} />
                </span>
                <span className="sr-only">{`${list ? todoWords(list, plan) : `Todo ${tallyWords(tally)}`}. Show the list`}</span>
              </button>
            )}
            {turns.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  setHistoryReader({ open: true, phone: window.matchMedia(PHONE).matches, anchor: e.currentTarget });
                  read(session.id);
                }}
                aria-haspopup="dialog"
                aria-expanded={historyReader?.open === true}
                aria-controls={historyReader?.open ? historyId : undefined}
                className={cn(STRIP, 'shrink-0 gap-2')}
              >
                <span aria-hidden="true" className="flex items-center gap-2 @max-[400px]/strip:gap-1.5">
                  <History className="size-3.5 shrink-0 text-muted" />
                  <span className="shrink-0 tabular-nums">
                    <span className="@max-[760px]/strip:hidden">{`Todo history (${turns.length})`}</span>
                    <span className="@min-[760px]/strip:hidden @max-[400px]/strip:hidden">{turns.length}</span>
                  </span>
                </span>
                <span className="sr-only">{`Todo history: ${plural(turns.length, 'turn')} changed the list. Show the history`}</span>
              </button>
            )}
            <div className="flex min-w-0 flex-1 justify-center sm:justify-start">
              {shownLine && (
                <Progress
                  line={shownLine}
                  since={since}
                  timing={!since && timing?.state === 'working' ? timing : undefined}
                />
              )}
            </div>
            {arrow}
            {!hidden && links.available && (
              <button
                type="button"
                onClick={(e) =>
                  setLinksReader({ open: true, phone: window.matchMedia(PHONE).matches, anchor: e.currentTarget })
                }
                aria-haspopup="dialog"
                aria-expanded={linksReader?.open === true}
                aria-controls={linksReader?.open ? linksId : undefined}
                className={cn(
                  STRIP,
                  'shrink-0 gap-2',
                  links.waiting > 0 &&
                    'bg-attention-wash text-attention hover:bg-attention-wash active:bg-attention-wash aria-expanded:bg-attention-wash',
                )}
              >
                <MessagesSquare
                  aria-hidden="true"
                  className={cn('size-3.5 shrink-0', !links.waiting && 'text-muted')}
                />
                {/* A narrow strip keeps the glyph, the count and the tone. */}
                <span aria-hidden="true" className="shrink-0 tabular-nums">
                  {links.count}
                  {links.waiting > 0 && (
                    <span className="@max-[560px]/strip:hidden">{` · ${links.waiting} waiting`}</span>
                  )}
                </span>
                <span className="sr-only">{`Linked threads, ${links.count}${links.waiting ? `, ${links.waiting} waiting` : ''}`}</span>
              </button>
            )}
            {agents && (
              <button
                id="subagents-link"
                type="button"
                onClick={(e) =>
                  setReader({
                    open: true,
                    phone: sheetMode(),
                    opener: e.currentTarget,
                    lift: e.currentTarget,
                    to: null,
                    n: (reader?.n ?? 0) + 1,
                    leaving: false,
                  })
                }
                aria-haspopup="dialog"
                aria-expanded={reader?.open === true}
                aria-controls={reader?.open ? readerId : undefined}
                className={cn(STRIP, 'shrink-0 gap-2')}
              >
                <Workflow aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
                {subagents ? (
                  <>
                    {/* While some run, a strip under 560px keeps the glyph, a failed cell and "3/5" (running of all), so the live line keeps its room; with none running it shows every cell. */}
                    <Blocks
                      aria-hidden="true"
                      items={subagentBlocks(subagents)}
                      className={cn(running > 0 && '@max-[560px]/strip:hidden')}
                    />
                    {running > 0 && (
                      <>
                        <Blocks
                          aria-hidden="true"
                          items={subagentBlocks(subagents).filter((b) => b.key === 'failed')}
                          className="@min-[560px]/strip:hidden"
                        />
                        <span
                          aria-hidden="true"
                          className="shrink-0 tabular-nums @min-[560px]/strip:hidden"
                        >{`${running}/${subagents.length}`}</span>
                      </>
                    )}
                    <span className="sr-only">{`${subagentSentence(subagents, index?.before)}. Show the subagents`}</span>
                  </>
                ) : (
                  <span className="sr-only">Show the agents and commands</span>
                )}
              </button>
            )}
          </div>
        ) : (
          arrow
        )}
        {todoReader && parts && (
          <Reader
            id={todoId}
            open={todoReader.open}
            phone={todoReader.phone}
            anchor={todoReader.anchor}
            side="top"
            label={plan ? 'Plan' : 'Todo'}
            title={plan ? 'Plan' : 'Todo'}
            parts={parts}
            onClose={() => setTodoReader((r) => r && { ...r, open: false })}
            onClosed={() => setTodoReader(null)}
          />
        )}
        {historyReader && (
          <Reader
            id={historyId}
            open={historyReader.open}
            phone={historyReader.phone}
            anchor={historyReader.anchor}
            side="top"
            label="Todo history"
            title="Todo history"
            parts={ledgerParts}
            onClose={() => setHistoryReader((r) => r && { ...r, open: false })}
            onClosed={() => setHistoryReader(null)}
          />
        )}
        {linksReader && (
          <LinkedReader
            id={linksId}
            open={linksReader.open}
            phone={linksReader.phone}
            anchor={linksReader.anchor}
            session={session}
            onClose={() => setLinksReader((r) => r && { ...r, open: false })}
            onClosed={() => setLinksReader(null)}
          />
        )}
        {reader && (
          <StripReader
            id={readerId}
            open={reader.open}
            phone={reader.phone}
            row={row}
            lift={reader.lift}
            back={reader.leaving ? null : reader.opener}
            body={
              <Suspense fallback={null}>
                <SubagentSheetBody key={reader.n} to={reader.to} error={error} phone={reader.phone} />
              </Suspense>
            }
            onClose={close}
            onClosed={closed}
          />
        )}
      </>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof typeof a)[]).every(
      (key) =>
        a[key] === b[key] ||
        // The line and the Task are new objects on every streamed frame; the strip reads neither's transcript rows.
        (key === 'session' && sameOutsideTranscript(a.session, b.session)) ||
        (key === 'line' && JSON.stringify(a.line) === JSON.stringify(b.line)),
    ),
);

/** Where the sheet hangs: the strip's own right end (inside its padding), not the subagents button. */
function stripEnd(row: RefObject<HTMLDivElement | null>) {
  return () => {
    const strip = row.current?.parentElement;
    if (!strip) return document.getElementById('subagents-link');
    return {
      getBoundingClientRect: () => {
        const r = strip.getBoundingClientRect();
        return DOMRect.fromRect({
          x: r.x,
          y: r.y,
          width: r.width - Number.parseFloat(getComputedStyle(strip).paddingRight),
          height: r.height,
        });
      },
    };
  };
}

/**
 * The strip's sheet (DESIGN.md Status line, sheet): one box of fixed place and size hung off the
 * strip's right end, its right edge flush with it, 10px above it and 560px wide (the strip button
 * that opened it lifted above a 160ms dim), or on a phone (`phone`, chosen as it opened) a bottom
 * sheet of 70% of the screen: the subagents (`body`, list and detail in turn) under a compact head.
 * It opens with focus on the list (on a subagent's detail, its way back to the list); Esc, the
 * close button or a press outside close it and give focus back to `back`.
 */
function StripReader({
  id,
  open,
  phone,
  row,
  lift,
  back,
  body,
  onClose,
  onClosed,
}: Readonly<{
  id: string;
  open: boolean;
  phone: boolean;
  /** The strip's row: the sheet hangs off the strip's right end, wherever the subagents button sits. */
  row: RefObject<HTMLDivElement | null>;
  lift: HTMLElement | null;
  back: HTMLElement | null;
  body: ReactNode;
  onClose: () => void;
  onClosed: () => void;
}>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const finalFocus = () => (back?.isConnected ? back : false);
  const initialFocus = () =>
    document.getElementById(id)?.querySelector<HTMLElement>('[data-index-row]') ?? heading.current;
  const content = (closeButton: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHead className="pt-2 pr-2 pb-1.5 pl-2.5">
        <div className="flex min-h-7 min-w-0 items-center gap-1">
          <h2
            ref={heading}
            tabIndex={-1}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 px-2.5 text-ui font-medium text-ink outline-hidden"
          >
            <Workflow aria-hidden="true" className="size-3.5 shrink-0" />
            Agents and commands
          </h2>
          {closeButton}
        </div>
      </PanelHead>
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </div>
  );
  return (
    // The same place and size whoever opened it: never beside a row in the conversation, so it rises from the strip rather than scaling from an anchor.
    <AnchoredReader
      id={id}
      open={open}
      sheet={phone}
      anchor={stripEnd(row)}
      lift={lift}
      side="top"
      align="end"
      label="Agents and commands"
      surface="flex max-h-[min(70vh,var(--available-height))] w-[560px] max-w-(--available-width) origin-bottom-right flex-col overflow-hidden rounded-lg bg-raised text-body shadow-modal outline-hidden transition-[opacity,translate] duration-140 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:translate-y-2 data-ending-style:opacity-0 starting:translate-y-2 starting:opacity-0"
      sheetClassName="max-h-[70dvh]"
      initialFocus={initialFocus}
      finalFocus={finalFocus}
      onClose={onClose}
      onClosed={onClosed}
    >
      {content}
    </AnchoredReader>
  );
}

/** The list's counts as the todo button's name: "Todo 2 of 7 done, 1 in progress, 1 blocked" (the row the work is at is the reader's). */
function todoWords(todo: TodoLine, plan?: boolean): string {
  const words = todoSentence(todo.kind === 'list' ? { ...todo, now: undefined } : todo).replace(/^\. /, '');
  return plan ? words.replace(/^Todo /, 'Plan ') : words;
}

function retrySentence(retry: Retry): string {
  const { lead, parts } = retryWords(retry);
  return `. ${lead}${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/** The working line's one slot in words, as the progress line's name starts. */
function slotWords(line: Extract<Line, { kind: 'working' }>): string {
  const now = line.todo?.kind === 'list' ? line.todo.now : undefined;
  if (line.live)
    return [line.live.uam ? uamCallText(line.live.phase) : line.live.phase, line.live.detail]
      .filter(Boolean)
      .join(', ');
  if (line.compacting) return line.lead;
  if (line.todo?.kind !== 'carried' && now) return `Now: ${now}`;
  return line.lead || 'Working';
}

/** The strip owns the live clock. Its disclosure keeps the turn totals alongside the current step. */
function Progress({ line, since, timing }: Readonly<{ line: Line; since?: string; timing?: TurnTiming }>) {
  const live = line.kind === 'working' ? line.live : null;
  const item = live?.item;
  const turn = line.kind === 'working' ? timing : undefined;
  const words = (
    <>
      <span
        key={`${line.kind}:${live?.phase ?? ''}`}
        aria-hidden="true"
        data-progress-words=""
        className="flex min-w-0 animate-step-in items-center gap-2 sm:gap-2.5"
      >
        {line.kind === 'working' ? (
          <>
            <Working line={line} since={since} />
            {turn && !live?.since && <TurnClock timing={turn} />}
          </>
        ) : line.kind === 'stopped' ? (
          <Stopped line={line} />
        ) : line.kind === 'ended' ? (
          <Ended line={line} />
        ) : (
          <Paused text={line.text} />
        )}
      </span>
      <span className="sr-only">
        {line.kind === 'working' ? (
          <>
            {slotWords(line)}
            <ClockWords since={line.live?.since ?? since} />
            {line.retry && retrySentence(line.retry)}
            {line.background && '. Compacting in background'}
          </>
        ) : line.kind === 'stopped' ? (
          line.long.replaceAll(' · ', ', ')
        ) : line.kind === 'ended' ? (
          endedWords(line)
        ) : (
          line.text
        )}
        {item && (item.kind === 'reasoning' ? '. Show the thought' : '. Show the output')}
      </span>
    </>
  );
  if (!item && !turn)
    return (
      <span className="flex h-8 min-w-0 items-center px-2 text-caption text-muted pointer-coarse:h-11">{words}</span>
    );
  return (
    // A new step starts the popover afresh: a peek open on the step that ended closes with it.
    <BasePopover.Root key={item?.id ?? turn?.id}>
      <BasePopover.Trigger
        openOnHover
        delay={PEEK_DELAY_MS}
        render={
          <button
            type="button"
            className={cn(STRIP, 'min-w-0', turn && live?.mark !== 'you' && 'aria-expanded:bg-activity-wash')}
          />
        }
      >
        {words}
        <ChevronDown aria-hidden="true" className="ml-1 size-3 shrink-0 max-sm:hidden" />
      </BasePopover.Trigger>
      <Peek live={live} timing={turn} />
    </BasePopover.Root>
  );
}

/**
 * The peek (DESIGN.md Status line, peek): a non-modal popover above the progress line, the level 2
 * floating surface, at most 36rem wide. A running command's newest PEEK_LINES output lines in mono
 * (stderr in the error tone, marked "err") under "OUTPUT · 6 lines · 41s"; a streaming thought's
 * text so far (`md-quiet`), its newest lines, under "THINKING · 12s". Nothing in it moves.
 */
function Peek({ live, timing }: Readonly<{ live?: Live | null; timing?: TurnTiming }>) {
  const item = live?.item;
  const thought = item?.kind === 'reasoning';
  const now = useNow(live?.since);
  const ms = live?.since ? now - Date.parse(live.since) : Number.NaN;
  const elapsed = Number.isFinite(ms) ? liveClock(ms) : '';
  const lines = item?.tool?.tail?.slice(-PEEK_LINES) ?? [];
  const facts = [!item || thought ? '' : plural(lines.length, 'line'), elapsed].filter(Boolean);
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        side="top"
        align="center"
        sideOffset={6}
        collisionPadding={12}
        className="z-50 outline-hidden"
      >
        <BasePopover.Popup
          data-popup=""
          aria-label={!item ? 'Turn details' : thought ? 'The thought so far' : 'The newest output'}
          className={cn(popupClass, 'flex w-[min(36rem,var(--available-width))] flex-col p-0 pb-2')}
        >
          <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-caption text-muted">
            <span className="shrink-0 text-eyebrow uppercase">
              {!item ? 'Turn details' : thought ? 'Thinking' : 'Output'}
            </span>
            <span className="min-w-0 truncate tabular-nums">{facts.map((f) => `· ${f}`).join(' ')}</span>
            <span className="flex-1" />
            <Key>Esc</Key>
          </div>
          {timing && (
            <div className="flex flex-wrap items-center gap-x-3 px-3 pb-1 text-caption tabular-nums text-body">
              <span>
                Turn <TurnClock timing={timing} />
              </span>
              {timing.input_tokens !== undefined && <span>{timing.input_tokens.toLocaleString()} tokens in</span>}
              {timing.output_tokens !== undefined && <span>{timing.output_tokens.toLocaleString()} tokens out</span>}
              {!!timing.output_tokens && !!timing.generation_ms && (
                <span>{Math.round((timing.output_tokens * 1000) / timing.generation_ms)} tok/s</span>
              )}
            </div>
          )}
          {live?.mark === 'ring' && (
            <p className="px-3 pb-1 text-ui break-words text-ink">
              {live.uam ? <ToolText text={live.phase} running /> : live.phase}
            </p>
          )}
          {item && (thought ? <Thought item={item} /> : <LiveOutput lines={lines} className="mx-2" />)}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

function Thought({ item }: Readonly<{ item: Item }>) {
  const { item: full, attach } = useItemBody(item, true);
  return (
    <div ref={attach} className="flex max-h-40 flex-col justify-end overflow-hidden px-3">
      <Markdown uam text={full?.text ?? ''} className="md-quiet shrink-0 text-ui text-muted" streaming />
    </div>
  );
}

/** Foreground time excludes approval and question waits, including across a reload. */
function TurnClock({ timing }: Readonly<{ timing: TurnTiming }>) {
  const now = useNow(!timing.paused_at);
  const elapsed = turnElapsed(timing, now);
  return elapsed && <span className="shrink-0 tabular-nums text-muted">{elapsed}</span>;
}

function Working({ line, since }: Readonly<{ line: Extract<Line, { kind: 'working' }>; since?: string }>) {
  const retry = line.retry && retryWords(line.retry);
  const todo = line.todo;
  const now = todo?.kind === 'list' ? todo.now : undefined;
  return (
    <>
      {/* The slot gives way before the clock does. Live, the line says what happens now; "Now:" stays in the reader. */}
      {line.live ? (
        <LiveSlot live={since && !line.live.since ? { ...line.live, since } : line.live} />
      ) : line.compacting ? (
        <span className="min-w-0 truncate text-ui text-activity">{line.lead}…</span>
      ) : todo?.kind === 'carried' ? (
        <span className="min-w-0 truncate text-ui text-muted">From the last turn</span>
      ) : now ? (
        <span className="min-w-0 truncate text-ui text-body">
          <span className="text-muted">Now:</span> {now}
        </span>
      ) : (
        <span className="min-w-0 truncate text-ui text-activity">{line.lead || 'Working'}</span>
      )}
      {since && !line.live && <Clock since={since} />}
      {retry && (
        <>
          <Sep />
          <RotateCw className="size-3 shrink-0 text-muted" />
          <span className="shrink-0 text-body">{retry.lead}</span>
          {retry.parts.length > 0 && (
            <span className="min-w-0 shrink-[2] truncate max-sm:hidden">· {retry.parts.join(' · ')}</span>
          )}
        </>
      )}
      {/* Words only: the turn goes on, so the line keeps saying what it does. */}
      {line.background && (
        <>
          <Sep />
          <span className="min-w-0 shrink-[3] truncate">Compacting in background</span>
        </>
      )}
    </>
  );
}

function Stopped({ line }: Readonly<{ line: Extract<Line, { kind: 'stopped' }> }>) {
  // A credit limit's numbers follow its words in the quieter tone.
  const [head, ...rest] = line.long.split(' · ');
  const tone = line.notYours ? 'font-medium text-warning' : 'text-body';
  return (
    <>
      {line.notYours ? (
        <CircleStop className="size-3.5 shrink-0 text-warning" />
      ) : (
        <Minus className="size-3.5 shrink-0 text-muted" strokeWidth={2.5} />
      )}
      <span className={cn('min-w-0 truncate sm:hidden', tone)}>{line.short}</span>
      <span className="min-w-0 truncate max-sm:hidden">
        <span className={tone}>{head}</span>
        {rest.length > 0 && ` · ${rest.join(' · ')}`}
      </span>
    </>
  );
}

const endedWords = (line: Extract<Line, { kind: 'ended' }>) =>
  `${line.name} ${line.how}${line.took ? `, took ${line.took}` : ''}`;

/** Background work that ended with no turn running: its state glyph, still, its name, how it ended and how long it took. */
function Ended({ line }: Readonly<{ line: Extract<Line, { kind: 'ended' }> }>) {
  return (
    <>
      {line.how === 'failed' ? (
        <X className="size-3.5 shrink-0 text-error" strokeWidth={2.5} />
      ) : line.how === 'stopped' ? (
        <Minus className="size-3.5 shrink-0 text-muted" strokeWidth={2.5} />
      ) : (
        <Check className="size-3.5 shrink-0 text-success" strokeWidth={2.5} />
      )}
      <span className="min-w-0 truncate text-ui">
        <span className="text-body">{line.name}</span> {line.how}
      </span>
      {line.took && (
        <>
          <Sep />
          <span className="shrink-0 tabular-nums">{line.took}</span>
        </>
      )}
    </>
  );
}

/**
 * The background work that last ended (a background command, a subagent launched in the background or ending with
 * no turn running), for the strip to say so where its "In the background" line stood, whenever nothing else is
 * live there: kept through the turn Copilot starts by itself to report it, until that turn (or any later one) ends,
 * the owner's next message or another Thread, and only from what this page saw end (nothing after a reload). A command's exit code is not
 * known, so a completed one "ended".
 */
function useEnded(session: SessionDetail): Extract<Line, { kind: 'ended' }> | null {
  const work = [
    ...session.subagents.map((a) => ({
      id: `agent ${a.id}`,
      name: subagentName(a),
      running: a.status === 'running',
      background: !!a.background,
      how:
        a.status === 'failed'
          ? ('failed' as const)
          : a.status === 'cancelled'
            ? ('stopped' as const)
            : ('finished' as const),
      took: (a.started_at && a.ended_at && duration(a.started_at, a.ended_at)) || undefined,
      endedAt: a.ended_at,
    })),
    ...backgroundCommands(session.background_tasks).map((c) => ({
      id: `command ${c.id}`,
      name: c.description || c.command,
      running: commandRunning(c),
      background: true,
      how:
        c.status === 'failed'
          ? ('failed' as const)
          : c.status === 'cancelled'
            ? ('stopped' as const)
            : ('ended' as const),
      took: (c.started_at && c.ended_at && duration(c.started_at, c.ended_at)) || undefined,
      endedAt: c.ended_at,
    })),
  ];
  const running = work
    .filter((w) => w.running)
    .map((w) => w.id)
    .join('\n');
  const busy = LIVE.includes(session.state);
  const asked = `${session.id} ${(session.recent_items ?? session.items).filter(isRealUserTurn).at(-1)?.id ?? ''}`;
  const [seen, setSeen] = useState({ asked, running, ended: '' });
  if (seen.asked !== asked) setSeen({ asked, running, ended: '' });
  else if (seen.running !== running) {
    const was = seen.running.split('\n');
    // A subagent the turn waits on is a step of it, not background work.
    const done = work.filter((w) => !w.running && was.includes(w.id) && (w.background || !busy)).at(-1);
    setSeen({ asked, running, ended: done?.id ?? seen.ended });
  }
  const last = seen.asked === asked ? work.find((w) => w.id === seen.ended && !w.running) : undefined;
  // A turn that ended after the work did (the one Copilot starts to report it) clears the line.
  const turn = session.turn_timings?.at(-1);
  const reported =
    !!turn?.ended_at &&
    turn.state !== 'working' &&
    !!last?.endedAt &&
    Date.parse(turn.ended_at) > Date.parse(last.endedAt);
  return last && !reported ? { kind: 'ended', id: last.id, name: last.name, how: last.how, took: last.took } : null;
}

function Paused({ text }: Readonly<{ text: string }>) {
  return (
    <>
      <Pause className="size-3 shrink-0 text-warning" strokeWidth={2.5} fill="currentColor" />
      <span className="min-w-0 truncate text-body">{text}</span>
    </>
  );
}

/** A running subagent's model call being retried, under its row: "Retrying, attempt 2 · HTTP 429 · rate limited". It leaves once the call goes through. */
export function SubagentRetry({
  retry,
  className,
}: Readonly<{
  retry: Retry;
  /** Where the row's name starts (its left padding), so the line sits under it. */ className?: string;
}>) {
  const { lead, parts } = retryWords(retry);
  const text = [lead, ...parts].join(' · ');
  return (
    <p className={cn('flex min-w-0 items-center gap-1.5 pr-2 pb-1 text-caption text-muted', className)}>
      <RotateCw aria-hidden="true" className="size-3 shrink-0" />
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
    </p>
  );
}

/** Date.now(), again each second while `on`. */
function useNow(on: unknown): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [on]);
  return now;
}

/** Time since `since`, the work that outlived the turn; ticks each second while it counts. */
function useElapsed(since: string | undefined): string | null {
  const now = useNow(since);
  return since ? elapsedSince(since, now) : null;
}

/** `value`, or for `ms` after it went away while `on`, the last one it was; nothing once `on` ends. */
function useHeld<T>(value: T | null | undefined, on: boolean, ms: number): T | null {
  const [held, setHeld] = useState<T | null>(null);
  if (value && value !== held) setHeld(value);
  if (!on && held) setHeld(null);
  useEffect(() => {
    if (value || !on) return;
    const timer = window.setTimeout(() => setHeld(null), ms);
    return () => window.clearTimeout(timer);
  }, [value, on, ms]);
  return on ? (value ?? held) : null;
}

/**
 * The live line (DESIGN.md Status line, live line): [mark] phase · detail · elapsed (the elapsed hidden on a phone).
 * Its mark is the one animated element in the pane besides the sidebar's glyph: model work breathes, local work
 * turns, a wait past WAIT_STILL_MS is a still clock in muted words, a wait on you is a still amber shield, subagents
 * a still glyph. Paused off screen and under Settings; still under reduced motion.
 */
function LiveSlot({ live }: Readonly<{ live: Live }>) {
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  // Settings and Routines cover the pane: a mark under them pauses too.
  const covered = useContext(CoveredContext);
  const off = useOffScreen(el) || covered;
  const now = useNow(live.since);
  const ms = live.since ? now - Date.parse(live.since) : Number.NaN;
  const elapsed = Number.isFinite(ms) ? liveClock(ms) : '';
  const waited = live.mark === 'wait' && ms >= WAIT_STILL_MS;
  const you = live.mark === 'you';
  const mark = you ? (
    <ShieldQuestionMark className="size-3.5" />
  ) : live.mark === 'subagents' ? (
    <Workflow className="size-3.5" />
  ) : waited ? (
    <ClockIcon className="size-3.5" />
  ) : live.mark === 'ring' ? (
    <WorkingMark className="text-activity" />
  ) : (
    <BreathingDot />
  );
  return (
    <span
      ref={setEl}
      data-live-progress={off ? 'offscreen' : 'visible'}
      className={cn(
        'flex min-w-0 items-center gap-2 overflow-hidden text-ui whitespace-nowrap @max-[400px]/strip:gap-1.5',
        you ? 'text-attention' : 'text-body',
        off && '[&_*]:[animation-play-state:paused]',
      )}
    >
      <span
        className={cn('grid size-3.5 shrink-0 place-items-center', !you && (waited ? 'text-muted' : 'text-activity'))}
      >
        {mark}
      </span>
      {/* A phone strip (under 400px) wraps the phase to two lines rather than cut it, and a command stands in for the word "Running". */}
      <span
        className={cn(
          'min-w-0 truncate @max-[400px]/strip:line-clamp-2 @max-[400px]/strip:whitespace-normal @max-[400px]/strip:leading-[1.15]',
          live.detail && 'shrink-0 @max-[400px]/strip:hidden',
          you ? 'font-semibold' : waited ? 'text-muted' : 'text-activity',
        )}
      >
        {live.uam ? <ToolText text={live.phase} running /> : live.phase}
      </span>
      {live.detail && (
        <>
          <Sep className="@max-[400px]/strip:hidden" />
          <span className={cn('min-w-0 shrink-1000 truncate', waited && 'text-muted')}>{live.detail}</span>
        </>
      )}
      {/* The detail gives way first, then the phase; the clock stays whole at every width. */}
      {elapsed && (
        <span className={cn('shrink-0 tabular-nums', !you && 'text-muted')}>
          <span className="pr-2 text-faint @max-[400px]/strip:hidden">·</span>
          {elapsed}
        </span>
      )}
    </span>
  );
}

/** The clock's digits: only they re-render each second. Under an hour they are at most three characters wide, and the slot holds them all, so the line keeps its width. */
function Clock({ since }: Readonly<{ since: string }>) {
  const elapsed = useElapsed(since);
  return elapsed && <span className="min-w-[3ch] shrink-0 text-right tabular-nums text-muted">{elapsed}</span>;
}

/** The clock as the button's name says it, by the minute. */
function ClockWords({ since }: Readonly<{ since?: string }>) {
  const elapsed = useElapsed(since);
  return elapsed && `, ${elapsedWords(elapsed)}`;
}

/** "5s", "3m" or "1h 5m" as a screen reader hears it, by the minute: "under a minute", "3 minutes". */
function elapsedWords(elapsed: string): string {
  const unit = (n: string | undefined, word: string) => (n && n !== '0' ? `${n} ${word}${n === '1' ? '' : 's'}` : '');
  const words = [unit(/(\d+)h/.exec(elapsed)?.[1], 'hour'), unit(/(\d+)m/.exec(elapsed)?.[1], 'minute')]
    .filter(Boolean)
    .join(' ');
  return words || 'under a minute';
}

/** At most one announcement this often; the latest waits for the slot. */
const CUE_MS = 5000;

function cueOf(line: Line | null, turnId: string): [key: string, words: string] {
  if (line?.kind === 'working') {
    if (line.compacting) return [`compacting ${turnId}`, 'Compacting the conversation'];
    if (line.retry) return [`retry ${line.retry.count} ${line.retry.at}`, retryWords(line.retry).cue];
    if (line.todo?.kind === 'list' && line.todo.cue) return [`${line.todo.cue.key} ${turnId}`, line.todo.cue.words];
    return [`turn ${turnId}`, 'Working'];
  }
  if (line?.kind === 'stopped') return [`stop ${turnId}`, line.short];
  if (line?.kind === 'ended') return [`ended ${line.id}`, `${line.name} ${line.how}`];
  return ['', ''];
}

/**
 * What the live region says: a turn starting, compaction, a retry of the main agent's call, a todo
 * row done ("3 of 7 done") or blocked ("Blocked: …"), and a stop, each once, at most one every 5s.
 * Never the clock or the intent, and nothing for what was already on screen when the line mounted.
 */
function useCue(line: Line | null, turnId: string): string {
  const [key, words] = cueOf(line, turnId);
  const spoken = useRef<Set<string> | null>(null);
  if (spoken.current === null) spoken.current = new Set([key]);
  const last = useRef(0);
  const [said, setSaid] = useState({ key, text: '' });
  useEffect(() => {
    const seen = spoken.current!;
    if (!key) {
      seen.clear();
      return;
    }
    if (seen.has(key)) return;
    const timer = window.setTimeout(
      () => {
        seen.add(key);
        last.current = Date.now();
        setSaid({ key, text: words });
      },
      Math.max(0, last.current + CUE_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [key, words]);
  // Once the line moved on the region empties, unspoken, so the next words are a change.
  return said.key === key ? said.text : '';
}
