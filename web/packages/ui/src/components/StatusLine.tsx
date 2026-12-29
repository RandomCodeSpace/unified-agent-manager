// The count line (DESIGN.md Count line): one quiet line over the composer. While the work column is closed or
// cannot sit beside the conversation, and on a phone, it counts what the column holds ("Todos 3 of 6",
// "Agents 3", "Commands 1", "Changes +96 −12"), each a plain text button that opens the column (or its
// sheet) at that section. It also keeps what the owner must see whatever the column does: why a turn
// stopped, a paused Autopilot, a retried model call, background work that ended, and "Jump to bottom" while
// the reader is away from the bottom. The live step and the turn's clock are in the transcript.
// It sits in the dock's overlap, outside the scroller, so coming and going never moves the composer
// or the transcript. Nothing on it moves. It also hosts the agents sheet, which a reply's chip and the
// column's Agents and Commands heads open.

import { ArrowDown, Check, CircleStop, Minus, Pause, RotateCw, Workflow, X } from 'lucide-react';
import {
  Suspense,
  memo,
  useEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from 'react';
import { sameOutsideTranscript } from '../state/same';
import { ATTENTION, LIVE, readOnly, type Interaction, type Retry, type SessionDetail, type SpecFeature } from '../api';
import { cn } from '../lib/cn';
import { lineCountsText } from '../lib/cost';
import { retryWords, stopWords } from '../lib/stop';
import { backgroundCommands, commandRunning, subagentName, workCountText, type WorkCount } from '../lib/subagents';
import { fusionStep, reviews } from '../lib/fusion';
import { todoCue, type TodoCue } from '../lib/todos';
import { READ_TOOLS, awaitsUser, doing, duration, isSubagentCall, uamToolWord } from '../lib/transcript';
import { isRealUserTurn, openCall, turnState } from '../lib/turnState';
import { STATE_LABELS } from './common';
import { asked } from './WaitingLine';
import { Diff } from './workColumn/changes';
import { useSheetRequest, useStopConfirming, useSubagentIndex, type SheetTo } from './Subagents';
const SubagentSheetBody = lazyAgain(() => import('./SubagentSheet').then((m) => ({ default: m.SubagentSheetBody })));
import { Appear } from './ui/appear';
import { Button } from './ui/button';
import { PHONE } from './ui/dialog';
import { PanelHead } from './ui/panel';
import { plural } from '../lib/plural';
import { AnchoredReader } from './ui/reader';
import { Tip } from './ui/tooltip';
import { sameData } from '../lib/sameProps';
import { lazyAgain } from '../lib/lazyAgain';

export type Line =
  | {
      kind: 'working';
      compacting: boolean;
      retry?: Retry;
      /** The turn's latest news of the todo list, said once. */ cue?: TodoCue;
      /** Automatic compaction runs beside the turn. */ background?: boolean;
    }
  | { kind: 'stopped'; short: string; long: string; notYours: boolean }
  | { kind: 'paused'; text: string }
  /** Background work that ended while no turn ran (`useEnded`): its name, how it ended, how long it took. */
  | { kind: 'ended'; id: string; name: string; how: 'finished' | 'ended' | 'failed' | 'stopped'; took?: string };

/**
 * The line for a Thread, or null when it has nothing to say. `working`: a turn runs, or subagents
 * outlived it.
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
    if (compacting) return { kind: 'working', compacting };
    const turn = session.turn_timings?.at(-1);
    // The Thread runs a turn whose timing has not come yet: all there is belongs to the last turn, which ended or was cut off, so nothing of it is said.
    const last = turnState(turn, connected);
    if ((last === 'ended' || last === 'cut') && LIVE.includes(session.state)) return { kind: 'working', compacting };
    const activity = session.turn_activity;
    const todos = activity?.todos;
    const cue = todos?.known && todos.touched && todos.counts.total ? todoCue(todos, turn?.started_at) : undefined;
    return {
      kind: 'working',
      compacting,
      retry: activity?.retry,
      ...(session.compacting_background ? { background: true } : {}),
      ...(cue ? { cue } : {}),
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

/** What the turn does now, as the strip's one live line: [mark] phase · detail · elapsed (since `since`). */
export interface Live {
  mark: LiveMark;
  uam?: boolean;
  phase: string;
  detail?: string;
  since?: string;
}

/**
 * The live line from what the service says the turn waits on (`turn_activity.phase`) and the main agent's newest
 * items: a new worktree's setup, compaction, you, subagents with the main agent idle, a local tool, the model thinking, writing or not
 * answering yet; once the turn ended, the subagents and commands it left running ("In the background: 1 subagent ·
 * 1 command"). Null when none holds, so the slot's "Now:" (or the intent) comes back.
 */
export function liveLine(session: SessionDetail, compacting: boolean): Live | null {
  if (session.setup_started_at)
    return {
      mark: 'dot',
      phase: session.setup_spec_kit ? 'Preparing Spec Kit' : 'Setting up the worktree',
      since: session.setup_started_at,
    };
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
    // Answered or allowed, the Thread works again before the service names the turn's next phase.
    if (!ATTENTION.includes(session.state)) return null;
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
  const agents = session.subagents.filter((s) => s.status === 'running');
  const running = agents.length;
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
      // The clock counts from the start of the subagent that runs longest.
      since: agents
        .map((a) => a.started_at ?? '')
        .filter((at) => Date.parse(at))
        .sort((a, b) => Date.parse(a) - Date.parse(b))
        .at(0),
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
    const reads = calls.filter((i) => READ_TOOLS.has(i.tool?.name.toLowerCase() ?? '')).length;
    const words =
      reads > 1 && READ_TOOLS.has(tool.toLowerCase()) ? `Reading ${plural(reads, 'file')}` : doing(tool, phase.detail);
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
    };
  }
  // The model: what its newest item since the call began is says whether it thinks or writes; nothing yet is a wait.
  const last = items.at(-1);
  const fresh = last && !(Date.parse(last.time) < Date.parse(phase.since)) ? last.kind : undefined;
  if (fresh === 'reasoning') return { mark: 'dot', phase: 'Thinking', since: phase.since };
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

const Sep = ({ className }: Readonly<{ className?: string }>) => (
  <span className={cn('shrink-0 text-faint', className)}>·</span>
);

/** The work column's sections, in their order; the count line and the header's menu open the column at one. */
export type WorkSection = 'todos' | 'agents' | 'threads' | 'commands' | 'spec' | 'changes' | 'links';

/** What the count line counts, each only when the column holds it: the current todo list, the agents, the threads this one started, the background commands, the changes, and that it has checks and links. */
export interface WorkCounts {
  todos?: { done: number; total: number };
  agents?: WorkCount;
  threads?: WorkCount;
  commands?: WorkCount;
  /** The Spec Kit feature, with its tasks once they are written. */
  spec?: SpecFeature;
  changes?: { files: number; additions: number; deletions: number; known: boolean };
  links?: boolean;
}

/** A count line button: plain text in the quiet tone, its number in ink; the ghost Button's tonal ramp. */
const COUNT =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-left text-caption text-muted hover:bg-fill-hover active:bg-fill-strong pointer-coarse:h-11';
const NUM = 'font-medium tabular-nums text-ink';
const RUNS = [
  ['agents', 'Agents'],
  ['threads', 'Threads'],
  ['commands', 'Commands'],
] as const;

/**
 * The count line: the counts (`counts`, while `showCounts`: the column is not on screen), then what stopped
 * or paused the work, a retry, or the background work that just ended, then the jump arrow while `jump`.
 * `hidden` gives its place to another strip (the agents sheet then opens from the bottom, and the arrow stands
 * alone). `error`: why the last jump to a subagent did not land, said in the sheet.
 */
export const CountLine = memo(
  function CountLine({
    line: given,
    session,
    counts,
    showCounts,
    hidden,
    error,
    jump,
    onJump,
    onOpen,
  }: Readonly<{
    line: Line | null;
    session: SessionDetail;
    counts: WorkCounts;
    showCounts: boolean;
    hidden: boolean;
    error?: string;
    /** The reader is away from the bottom: the arrow shows. */
    jump: boolean;
    onJump: MouseEventHandler<HTMLButtonElement>;
    onOpen: (section: WorkSection, opener: HTMLElement) => void;
  }>) {
    const ended = useEnded(session);
    // Background work that ended is said while a turn runs too: a working line with nothing exceptional gives way to it.
    const plain = given?.kind === 'working' && !given.retry && !given.background;
    const line = (plain && ended) || (given ?? ended);
    const timing = session.turn_timings?.at(-1);
    // The live region says a turn started, asked or finished; the line itself draws only what is exceptional.
    const cue = useCue(hidden ? null : line, session, timing?.id ?? '');
    const shown = hidden ? null : exceptional(line);
    const row = useRef<HTMLDivElement>(null);
    const shownCounts = showCounts && !hidden ? counts : NO_COUNTS;
    const { todos, spec, changes, links } = shownCounts;
    const runs = RUNS.flatMap(([section, label]) => {
      const count = shownCounts[section];
      return count ? [{ section, label, n: count.n, words: workCountText(count) }] : [];
    });
    const any = !!(todos || runs.length || spec || changes || links);
    const rowShown = any || !!shown;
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
    return (
      <>
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {cue}
        </div>
        {/* Over the transcript's foot: only what it draws takes a press. */}
        <div
          ref={row}
          className="pointer-events-none! flex h-8 min-w-0 flex-1 items-center gap-1 *:pointer-events-auto pointer-coarse:h-11"
        >
          {rowShown && (
            <div data-count-line="" className="flex min-w-0 flex-1 items-center gap-3 bg-canvas">
              {/* What the owner must see keeps its room; on a phone the counts beside it scroll. */}
              {shown && (
                <span
                  data-status=""
                  className={cn(
                    'flex h-8 min-w-0 items-center gap-2 px-1.5 text-caption text-muted pointer-coarse:h-11',
                    any && 'max-w-3/5 shrink-0',
                  )}
                >
                  <span aria-hidden="true" className="flex min-w-0 items-center gap-2">
                    {shown}
                  </span>
                  <span className="sr-only">{line && lineWords(line)}</span>
                </span>
              )}
              {any && (
                // The end fades: over its own padding while all fit, over a count when more follow.
                <div
                  data-counts=""
                  className="flex min-w-0 items-center gap-3 overflow-x-auto mask-r-from-[calc(100%-1.5rem)] pr-6 [scrollbar-width:none] max-sm:gap-1"
                >
                  {todos && (
                    <button
                      type="button"
                      className={COUNT}
                      aria-label={`Todos, ${todos.done} of ${todos.total} done. Show them`}
                      onClick={(e) => onOpen('todos', e.currentTarget)}
                    >
                      Todos <span className={NUM}>{`${todos.done} of ${todos.total}`}</span>
                    </button>
                  )}
                  {runs.map(({ section, label, n, words }) => (
                    <button
                      key={section}
                      type="button"
                      className={COUNT}
                      // Fusion turns alone: the sheet has their steps, and there is no agent to count.
                      aria-label={words ? `${label}, ${words}. Show them` : `${label}. Show the Fusion steps`}
                      onClick={(e) => onOpen(section, e.currentTarget)}
                    >
                      {label} {n > 0 && <span className={NUM}>{n}</span>}
                    </button>
                  ))}
                  {spec && (
                    <button
                      type="button"
                      className={COUNT}
                      aria-label={`Spec, ${spec.tasks ? `${spec.tasks.done} of ${spec.tasks.total} tasks` : spec.name}. Show it`}
                      onClick={(e) => onOpen('spec', e.currentTarget)}
                    >
                      Spec {spec.tasks && <span className={NUM}>{`${spec.tasks.done} of ${spec.tasks.total}`}</span>}
                    </button>
                  )}
                  {changes && (
                    <button
                      id="changes-link"
                      type="button"
                      className={COUNT}
                      aria-label={`Changes, ${changes.known ? `${lineCountsText(changes.additions, changes.deletions)}, ` : ''}${plural(changes.files, 'file')}. Show them`}
                      onClick={(e) => onOpen('changes', e.currentTarget)}
                    >
                      Changes{' '}
                      <span className="tabular-nums">
                        {changes.known ? (
                          <Diff additions={changes.additions} deletions={changes.deletions} />
                        ) : (
                          <span className={NUM}>{changes.files}</span>
                        )}
                      </span>
                    </button>
                  )}
                  {links && (
                    <button
                      type="button"
                      className={COUNT}
                      aria-label="Links. Show the checks and links"
                      onClick={(e) => onOpen('links', e.currentTarget)}
                    >
                      Links
                    </button>
                  )}
                </div>
              )}
              <span className="flex-1" />
            </div>
          )}
          {arrow}
        </div>
        <AgentsSheet session={session} hidden={hidden} row={row} error={error} />
      </>
    );
  },
  (a, b) =>
    (Object.keys(a) as (keyof typeof a)[]).every(
      (key) =>
        a[key] === b[key] ||
        // The line, the counts and the Task are new objects on every streamed frame; the line reads none of their transcript rows.
        (key === 'session' && sameOutsideTranscript(a.session, b.session)) ||
        ((key === 'line' || key === 'counts') && sameData(a[key], b[key])),
    ),
);

const NO_COUNTS: WorkCounts = {};

/** What the line draws for `line`: only what is exceptional (a stop, a pause, a retry, background compaction, ended work); null for plain work. */
function exceptional(line: Line | null): ReactNode {
  if (!line) return null;
  // Your own stop is on the turn's end line; what stopped it for you is said here too.
  if (line.kind === 'stopped') return line.notYours ? <Stopped line={line} /> : null;
  if (line.kind === 'ended') return <Ended line={line} />;
  if (line.kind === 'paused') return <Paused text={line.text} />;
  if (!line.retry && !line.background) return null;
  const retry = line.retry && retryWords(line.retry);
  return (
    <>
      {retry && (
        <>
          <RotateCw className="size-3 shrink-0 text-muted" />
          <span className="shrink-0 text-body">{retry.lead}</span>
          {retry.parts.length > 0 && (
            <span className="min-w-0 shrink-[2] truncate max-sm:hidden">· {retry.parts.join(' · ')}</span>
          )}
        </>
      )}
      {retry && line.background && <Sep />}
      {/* Words only: the turn goes on. */}
      {line.background && <span className="min-w-0 shrink-[3] truncate">Compacting in background</span>}
    </>
  );
}

/** The exceptional line in words, for screen readers. */
function lineWords(line: Line): string {
  if (line.kind === 'stopped') return line.long.replaceAll(' · ', ', ');
  if (line.kind === 'ended') return endedWords(line);
  if (line.kind === 'paused') return line.text;
  return [line.retry && retrySentence(line.retry), line.background && 'Compacting in background']
    .filter(Boolean)
    .join('. ');
}

function retrySentence(retry: Retry): string {
  const { lead, parts } = retryWords(retry);
  return `${lead}${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/**
 * The agents sheet (DESIGN.md subagent sheet): the Thread's subagents, background commands and Fusion turns,
 * opened by the work column's Agents or Commands head or a reply's chip (`useSheetRequest`), on that reply's list; a
 * subagent itself opens in the Conversation pane, and a jump into the conversation closes the sheet.
 */
function AgentsSheet({
  session,
  hidden,
  row,
  error,
}: Readonly<{ session: SessionDetail; hidden: boolean; row: RefObject<HTMLDivElement | null>; error?: string }>) {
  const index = useSubagentIndex();
  const listable =
    !!index &&
    (!!index.subagents.length ||
      session.subagents.length > 0 ||
      backgroundCommands(session.background_tasks).length > 0 ||
      !!session.turn_activity?.fusion ||
      (session.model === 'auto' && !!session.turn_timings?.length));
  const [reader, setReader] = useState<{
    open: boolean;
    phone: boolean;
    opener: HTMLElement | null;
    to: SheetTo | null;
    n: number;
    leaving: boolean;
  } | null>(null);
  const confirming = useStopConfirming();
  if (reader && !listable) setReader(null);
  const request = useSheetRequest();
  const [seen, setSeen] = useState(request?.n);
  if (request && request.n !== seen) {
    setSeen(request.n);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (request.to)
      setReader({
        open: true,
        phone: window.matchMedia(PHONE).matches || hidden,
        opener,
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
  if (!reader) return null;
  return (
    <StripReader
      id="agents-sheet"
      open={reader.open}
      phone={reader.phone}
      row={row}
      lift={reader.opener?.closest('[data-work-head]') ? reader.opener : null}
      back={reader.leaving ? null : reader.opener}
      body={
        <Suspense fallback={null}>
          <SubagentSheetBody key={reader.n} to={reader.to} error={error} phone={reader.phone} />
        </Suspense>
      }
      onClose={close}
      onClosed={() => setReader(null)}
    />
  );
}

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
      <PanelHead className="pt-2 pr-2 pb-1.5 pl-2.5 pointer-coarse:pb-2">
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

/** At most one announcement this often, but for a request and the turn's end; the latest waits for the slot. */
const CUE_MS = 5000;

/** `same` is the key under which the same news may have been said already. */
type Cue = [key: string, words: string, same?: string];

function lineCue(line: Line | null, session: SessionDetail, turnId: string): Cue {
  if (line?.kind === 'working') {
    if (line.compacting) return [`compacting ${turnId}`, 'Compacting the conversation'];
    if (line.retry) return [`retry ${line.retry.count} ${line.retry.at}`, retryWords(line.retry).cue];
    if (line.cue) return [`${line.cue.key} ${turnId}`, line.cue.words];
    // A turn's own timing comes a moment after it starts, and ends a moment before the turn does.
    const last = session.turn_timings?.at(-1);
    const before = session.turn_timings?.at(-2);
    return last && !last.ended_at
      ? [`turn ${last.id}`, 'Working', `after ${before?.id}`]
      : [`after ${last?.id}`, 'Working', `turn ${last?.id}`];
  }
  if (line?.kind === 'stopped') return [`stop ${turnId}`, line.short];
  if (line?.kind === 'ended') return [`ended ${line.id}`, `${line.name} ${line.how}`];
  // The transcript announces a turn that failed; one your Deny ended did not finish.
  if (!line && session.state === 'completed' && !session.denied) return [`finished ${turnId}`, STATE_LABELS.completed];
  return ['', ''];
}

/** All the region could say of what is on screen, what it says now first: a request that waits on you (a permission before a question), else the line. */
function cuesOf(line: Line | null, session: SessionDetail, turnId: string): Cue[] {
  const permission = (i: Interaction) => i.kind === 'permission';
  const asks = session.interactions
    .filter(awaitsUser)
    .sort((a, b) => Number(permission(b)) - Number(permission(a)))
    .map((i): Cue => {
      const words = permission(i)
        ? `${STATE_LABELS.awaiting_permission}: ${i.title}`
        : `${STATE_LABELS.awaiting_answer}: ${asked(i)}`;
      return [`asks ${i.id}`, words];
    });
  return [...asks, lineCue(line, session, turnId)];
}

/**
 * What the live region says: a turn starting, compaction, a retry of the main agent's call, a todo
 * row done ("3 of 7 done") or blocked ("Blocked: …"), a request that waits on you, a stop and a turn
 * that finished, each once, at most one every 5s. A request and the end are said at once, as is work that starts after
 * the end.
 * Never the clock or the intent, and nothing for what was already on screen when the line mounted.
 */
function useCue(line: Line | null, session: SessionDetail, turnId: string): string {
  const cues = cuesOf(line, session, turnId);
  const [key, words, same] = cues[0];
  const finished = `finished ${turnId}`;
  const over = key === finished;
  // A turn runs, not the compaction or the background work after one.
  const live = LIVE.includes(session.state);
  const runs = line?.kind === 'working' && !line.compacting && live;
  const rests = line?.kind !== 'working' && !live;
  const spoken = useRef<Set<string> | null>(null);
  if (spoken.current === null) spoken.current = new Set(cues.map(([k]) => k));
  const last = useRef(0);
  const [said, setSaid] = useState({ key, text: '' });
  // Once the line moved on the region empties, unspoken, so the next words are a change.
  if (said.key !== key) setSaid({ key, text: '' });
  useEffect(() => {
    const seen = spoken.current!;
    // The work is over: what starts next is news, though the same words were said before, and it does not wait.
    if (over) for (const old of seen) if (old !== key) seen.delete(old);
    // A turn that runs again under the same timing ends again.
    if (runs) seen.delete(finished);
    // Nothing runs: the next turn is news, also one after a stop or a failure.
    if (rests) for (const old of seen) if (/^(turn|after) /.test(old)) seen.delete(old);
    if (same && seen.has(same)) {
      // Not for the end of a turn's timing: the turn after it is news, and has the same key until its own comes.
      if (key.startsWith('turn ')) seen.add(key);
      return;
    }
    if (!key || seen.has(key)) return;
    const timer = window.setTimeout(
      () => {
        seen.add(key);
        last.current = over ? 0 : Date.now();
        setSaid({ key, text: words });
      },
      over || key.startsWith('asks ') ? 0 : Math.max(0, last.current + CUE_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [key, words, same, over, runs, rests, finished]);
  return said.text;
}
