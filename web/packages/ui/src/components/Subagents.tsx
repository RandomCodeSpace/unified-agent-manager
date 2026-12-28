import { useApi } from '../ApiContext';
import { awaitsUser, isSubagentCall, subagentSummary, duration, formatMs, toolLabel } from '../lib/transcript';
import { Check, ChevronRight, CornerDownRight, Diamond, Layers, Minus, Terminal, Workflow, X } from 'lucide-react';
import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  LIVE,
  describeError,
  modelName,
  type Fusion,
  type FusionPhase,
  type Interaction,
  type Item,
  type OutlineItem,
  type SessionDetail,
  type Subagent,
  type SubagentStatus,
} from '../api';
import { fusionRoute, fusionStep, phaseCaption, phaseStatus } from '../lib/fusion';
import { cn } from '../lib/cn';
import { isRealUserTurn } from '../lib/turnState';
import { formatCount } from '../lib/cost';
import {
  RUNS_KEPT,
  backgroundCommands,
  commandRunning,
  countParts,
  countSubagents,
  type BackgroundCommand,
  followUps,
  mergeOutline,
  ms,
  parentMap,
  replyIndex,
  subagentName,
  subagentNoun,
  totalTokens,
  type CountPart,
  type FollowUp,
  type Replies,
  type SubagentCounts,
} from '../lib/subagents';
import type { AgentTranscript } from '../state';
import { Num, StepDots, SubagentIdleIcon, WordGap, clockTime, useApp, useSecond } from './common';
import { SubagentRetry } from './StatusLine';
import { Blocks } from './ui/blocks';
import { Button, rowClass } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';
import type { CommandOutput } from './CommandOutput';
import type { RowKind } from './subagents/listRows';
import { SidePanel, PanelHeader } from './ui/side-panel';
import { ToolText, uamText } from './ui/uam';
export { SidePanel, PanelHeader };

/** A stop request for one subagent; the provider's SSE still owns its terminal status. */
export interface StopState {
  busy: boolean;
  requested: boolean;
  error: string | null;
}
export const NOT_STOPPING: StopState = { busy: false, requested: false, error: null };

/** One record of stop requests per Task, so every row of a subagent agrees. */
function useStops(
  sessionId: string,
  subagents: readonly Subagent[],
): [Record<string, StopState>, (agentId: string) => void] {
  const api = useApi();
  const [stops, setStops] = useState<Record<string, StopState>>({});
  // A request (or its failure) belongs to the run it was for: once the subagent no longer runs it
  // goes, so a later run can be stopped again.
  const over = Object.keys(stops).filter(
    (agentId) => !stops[agentId].busy && subagents.find((x) => x.id === agentId)?.status !== 'running',
  );
  if (over.length)
    setStops((all) => Object.fromEntries(Object.entries(all).filter(([agentId]) => !over.includes(agentId))));
  const set = (agentId: string, v: StopState) => setStops((all) => ({ ...all, [agentId]: v }));
  async function stop(agentId: string) {
    const current = stops[agentId];
    if (current?.busy || current?.requested) return;
    set(agentId, { busy: true, requested: false, error: null });
    try {
      await api.cancelSubagent(sessionId, agentId);
      set(agentId, { busy: false, requested: true, error: null });
    } catch (e) {
      set(agentId, { busy: false, requested: false, error: describeError(e) });
    }
  }
  return [stops, (agentId) => void stop(agentId)];
}

/** HH:MM on the local clock; empty for a missing or unreadable time. */
export const clock = (iso?: string) => {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) ? clockTime(at) : '';
};

/**
 * Where the agents sheet opens (DESIGN.md subagent sheet): the list, filtered to one reply's
 * subagents with `reply` (its message's id, "start" before any), or to one `kind` of row. A subagent
 * opens in the Conversation pane instead (`show`).
 */
export type SheetTo = { reply?: string; kind?: RowKind };

/** The last request to open the agents sheet (`to`) or close it (null); `n` counts them, so asking twice still opens it. */
export interface SheetRequest {
  to: SheetTo | null;
  n: number;
}

/** A run picked in the subagent's Tools: its transcript shows the run's first item. `n` counts the picks. */
export interface Seek {
  agent: string;
  time: string;
  /** The first run: the transcript's start. */
  first: boolean;
  /** Still running: with nothing of it recorded yet, the transcript's end. */
  running: boolean;
  n: number;
}

/** What of the Task the transcript reads; kept while those fields are unchanged, so streaming leaves it alone. */
export type TaskInfo = Pick<SessionDetail, 'id' | 'provider' | 'workdir' | 'interactions' | 'stage' | 'state'>;

/** What a subagent's one line is read from: its transcript or latest step, and its `task` call. */
interface Summaries {
  agents: Record<string, AgentTranscript>;
  agentSteps: Record<string, Item>;
  /** The `task` calls held (the window and the live tail), by id. */
  calls: ReadonlyMap<string, Item>;
}

/**
 * Everything a subagent row may read, swapped whole when it changes; rows select only what they
 * show. Nothing in it changes while the main agent streams, so a token renders none of them.
 */
interface ScopeData {
  task: TaskInfo;
  subagents: Subagent[];
  subagentsBefore?: string;
  agents: Record<string, AgentTranscript>;
  snapshotSeq: number;
  summaries: Summaries;
  /** The user messages and `task` calls of the outline (lib/subagents `mergeOutline`), loaded or not. */
  outline: readonly OutlineItem[];
  /** The user messages held, for the list's quotes. */
  messages: readonly Item[];
  /** The main agent's messages to its subagents (`write_agent`) held, which each shows until it read them. */
  sent: readonly Item[];
  replies: Replies;
  /** Each reply's follow-ups (lib/subagents `followUps`). */
  follow: ReadonlyMap<string, FollowUp[]>;
  /** How Copilot Fusion runs the turn, while it does. */
  fusion?: Fusion;
  /** Every background command the provider reports, for the list. */
  background: readonly BackgroundCommand[];
  stops: Record<string, StopState>;
  sheet: SheetRequest | null;
  /** A stop waits for its confirmation: a press there is not a press away from the sheet. */
  confirming: boolean;
  /** The last run picked to scroll its subagent's transcript to. */
  seek: Seek | null;
}

/** Stable for the life of the scope, so rows never render for a new callback. */
interface ScopeActions {
  /** Scroll to the row of the subagent a call spawned (else the chip holding it); the sheet makes way. */
  locate: (toolCallId: string) => void;
  /** Scroll to the reply a user message started and flash its turn line; the sheet makes way. */
  jumpToReply: (key: string) => void;
  /** Asks to confirm, then stops. */
  stop: (s: Subagent) => void;
  /** Opens the agents sheet on the list. */
  open: (to: SheetTo) => void;
  /** Shows a subagent in the Conversation pane, in the Thread's place; the sheet makes way. */
  show: (agentId: string) => void;
  /** Scrolls the open subagent's transcript to a run's first item. */
  seek: (run: Omit<Seek, 'n'>) => void;
  /** Opens a background command's output in the command output panel. */
  output: (output: CommandOutput) => void;
  /** Shows the todos a turn left, by its timing's id, in the work column. */
  todos: (turn: string) => void;
}

class ScopeStore {
  data: ScopeData;
  private listeners = new Set<() => void>();
  constructor(data: ScopeData) {
    this.data = data;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  set(data: ScopeData) {
    if (data === this.data) return;
    this.data = data;
    this.listeners.forEach((listener) => listener());
  }
}

const SubagentContext = createContext<{ store: ScopeStore; actions: ScopeActions } | null>(null);
const NO_SUBSCRIBE = () => () => {};

/** One value from the Task's subagents; a component renders again only when it changes, so `select` returns primitives or kept references. */
export function useScope<T>(select: (d: ScopeData) => T): T | undefined {
  const scope = useContext(SubagentContext);
  return useSyncExternalStore(scope?.store.subscribe ?? NO_SUBSCRIBE, () =>
    scope ? select(scope.store.data) : undefined,
  );
}
export const useActions = () => useContext(SubagentContext)?.actions;
/** Scrolls the conversation to a tool call's row, opening what folds it; undefined outside a Task. */
export const useLocateItem = () => useContext(SubagentContext)?.actions.locate;

/** `next` itself when any element differs from `kept` (by reference), else `kept`: a list rebuilt with the same members stays the same list. */
function useKept<T>(next: readonly T[]): readonly T[] {
  const [kept, setKept] = useState(next);
  if (kept === next || (kept.length === next.length && kept.every((x, i) => x === next[i]))) return kept;
  setKept(next);
  return next;
}

/** The running turn's Fusion route for its head ("Fusion High · Critique · 2 models") and the reason Fusion gives; undefined without one. */
export function useFusionRoute(): { text: string; hint?: string } | undefined {
  const fusion = useScope((d) => d.fusion);
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  return fusion ? { text: fusionRoute(fusion, (id) => modelName(meta, provider, id)), hint: fusion.hint } : undefined;
}

/** The replies of the Task and the subagents each spawned (lib/subagents `replyIndex`); undefined outside a Task. */
export const useSubagentReplies = () => useScope((d) => d.replies);
/** The last request to open or close the agents sheet; undefined outside a Thread. */
export const useSheetRequest = () => useScope((d) => d.sheet);
/** A stop confirmation is open over the sheet. */
export const useStopConfirming = () => useScope((d) => d.confirming) ?? false;

export const NO_COMMANDS: readonly BackgroundCommand[] = [];

/**
 * Says once, politely, that a subagent the turn waits on failed; the column that shows it can be closed. The count
 * line says it of background work and of what ends with no turn running (StatusLine `useEnded`).
 */
function FailuresSaid({ subagents, busy }: Readonly<{ subagents: readonly Subagent[]; busy: boolean }>) {
  const running = subagents
    .filter((s) => s.status === 'running')
    .map((s) => s.id)
    .join(',');
  const [ran, setRan] = useState(running);
  const [said, setSaid] = useState<Subagent | null>(null);
  if (running !== ran) {
    const was = ran.split(',');
    const failed = subagents.find((s) => s.status === 'failed' && !s.background && was.includes(s.id));
    setRan(running);
    if (failed && busy) setSaid(failed);
  }
  return (
    <p role="status" className="sr-only">
      {/* Its own node for each: a second failure under the same name is said too. */}
      {said && <span key={said.id}>{`Subagent ${subagentName(said)} failed.`}</span>}
    </p>
  );
}

/**
 * The Task's subagents for everything that draws them (the reply chips, the work column, the agents
 * sheet): the session, the transcripts held, the requests to open the sheet, stop requests and their
 * one confirmation, and `locate`.
 */
export function SubagentScope({
  session,
  agents,
  agentSteps,
  snapshotSeq,
  onLocate,
  onJumpToReply,
  onShow,
  onOutput,
  onTodos,
  children,
}: Readonly<{
  session: SessionDetail;
  agents: Record<string, AgentTranscript>;
  agentSteps: Record<string, Item>;
  snapshotSeq: number;
  onLocate: (toolCallId: string) => void;
  onJumpToReply: (key: string) => void;
  onShow: (agentId: string) => void;
  onOutput?: (output: CommandOutput) => void;
  onTodos?: (turn: string) => void;
  children: ReactNode;
}>) {
  const [stops, stopNow] = useStops(session.id, session.subagents);
  // Stopping a subagent ends its work for good, so it is confirmed first (DESIGN.md Confirmations).
  const stopConfirm = useConfirm<Subagent>();
  const [sheet, setSheet] = useState<SheetRequest | null>(null);
  const [seek, setSeek] = useState<Seek | null>(null);
  // The items and the index change with every streamed token; what is read from them (the user
  // messages and the `task` calls) only with a message or a call, so those lists are kept until then.
  const byParent = parentMap(session.subagents);
  const held = [...session.items, ...(session.recent_items ?? [])];
  const calls = useKept(held.filter((item) => isSubagentCall(item) || byParent.has(item.id)));
  const messages = useKept(held.filter((item) => item.kind === 'user'));
  const sent = useKept(held.filter((item) => item.tool?.name === 'write_agent' && item.tool.status === 'completed'));
  const outline = useKept(
    mergeOutline(
      session.outline,
      (session.history_index ?? session.items).filter(
        (item) => isRealUserTurn(item) || isSubagentCall(item) || byParent.has(item.id),
      ),
    ),
  );
  const callMap = useMemo(() => new Map(calls.map((item) => [item.id, item])), [calls]);
  const replies = useMemo(
    () => replyIndex(outline, session.subagents, session.turn_timings),
    [outline, session.subagents, session.turn_timings],
  );
  const summaries = useMemo<Summaries>(() => ({ agents, agentSteps, calls: callMap }), [agents, agentSteps, callMap]);
  const { id, provider, workdir, interactions, stage, state } = session;
  const task = useMemo<TaskInfo>(
    () => ({ id, provider, workdir, interactions, stage, state }),
    [id, provider, workdir, interactions, stage, state],
  );
  const follow = useMemo(() => followUps(replies), [replies]);
  const fusion = session.turn_activity?.fusion;
  const background = useMemo(() => backgroundCommands(session.background_tasks), [session.background_tasks]);
  const confirming = stopConfirm.target !== null;
  const data = useMemo<ScopeData>(
    () => ({
      task,
      subagents: session.subagents,
      subagentsBefore: session.subagents_before,
      agents,
      snapshotSeq,
      summaries,
      outline,
      messages,
      sent,
      replies,
      follow,
      fusion,
      background,
      stops,
      sheet,
      confirming,
      seek,
    }),
    [
      task,
      session.subagents,
      session.subagents_before,
      agents,
      snapshotSeq,
      summaries,
      outline,
      messages,
      sent,
      replies,
      follow,
      fusion,
      background,
      stops,
      sheet,
      confirming,
      seek,
    ],
  );
  const [store] = useState(() => new ScopeStore(data));
  useLayoutEffect(() => store.set(data), [store, data]);
  const handlers = useRef({ onLocate, onJumpToReply, onShow, onOutput, onTodos, ask: stopConfirm.ask });
  useLayoutEffect(() => {
    handlers.current = { onLocate, onJumpToReply, onShow, onOutput, onTodos, ask: stopConfirm.ask };
  });
  const [value] = useState(() => {
    const request = (to: SheetTo | null) => setSheet((r) => ({ to, n: (r?.n ?? 0) + 1 }));
    return {
      store,
      actions: {
        // What it lands on is in the conversation: the sheet makes way.
        locate: (to: string) => {
          request(null);
          handlers.current.onLocate(to);
        },
        jumpToReply: (key: string) => {
          request(null);
          handlers.current.onJumpToReply(key);
        },
        stop: (s: Subagent) => handlers.current.ask(s),
        open: request,
        show: (agentId: string) => {
          request(null);
          handlers.current.onShow(agentId);
        },
        seek: (run: Omit<Seek, 'n'>) => setSeek((x) => ({ ...run, n: (x?.n ?? 0) + 1 })),
        output: (output: CommandOutput) => {
          request(null);
          handlers.current.onOutput?.(output);
        },
        todos: (turn: string) => handlers.current.onTodos?.(turn),
      } satisfies ScopeActions,
    };
  });
  const stopName = stopConfirm.target ? `“${subagentName(stopConfirm.target)}”` : '';
  return (
    <SubagentContext.Provider value={value}>
      {children}
      <FailuresSaid subagents={session.subagents} busy={LIVE.includes(session.state)} />
      <AlertDialog
        {...stopConfirm.props}
        title={`Stop subagent ${stopName}?`}
        description="It stops where it is. What it has done so far stays in its transcript; the main agent gets no result from it."
        confirmLabel="Stop subagent"
        onConfirm={() => {
          const target = stopConfirm.target?.id;
          stopConfirm.close();
          if (target) stopNow(target);
        }}
      />
    </SubagentContext.Provider>
  );
}

/** A subagent's mark: its place in its reply. A number, as a hue would read as a state; a dot where it has none. */
function PlaceMark({ place, className }: Readonly<{ place?: number; className?: string }>) {
  if (!place)
    return (
      <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full bg-faint', className)} />
    );
  return (
    <span
      aria-hidden="true"
      data-subagent-place=""
      className={cn(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-fill px-1 text-meta leading-none font-medium text-muted tabular-nums',
        className,
      )}
    >
      {place}
    </span>
  );
}

/**
 * A subagent wherever uam names it (DESIGN.md Transcript, "A subagent by name"): its mark (PlaceMark) and its
 * name (`children`, else `name`). Where the Thread can show it, a button that opens it in the
 * Conversation pane; `still` inside another control, never a button.
 */
export function SubagentTag({
  id,
  name,
  still = false,
  prose = false,
  className,
  children,
}: Readonly<{
  id: string;
  name: string;
  still?: boolean;
  /** In running text: an inline box that wraps like the words around it. */ prose?: boolean;
  className?: string;
  children?: ReactNode;
}>) {
  const place = useSubagentReplies()?.places.get(id);
  const show = useActions()?.show;
  // A button is one unbreakable box; in prose the tag is an inline span acting as one, so a long name wraps.
  if (prose && show && !still) {
    return (
      <span
        role="button"
        tabIndex={0}
        title={`Open the subagent ${name}`}
        onClick={() => show(id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            show(id);
          }
        }}
        className={cn(
          'cursor-pointer rounded-sm [box-decoration-break:clone] hover:bg-fill-hover active:bg-fill-strong pointer-coarse:py-3',
          className,
        )}
      >
        <PlaceMark place={place} className="mr-1 align-middle" />
        {children ?? name}
      </span>
    );
  }
  const body = (
    <>
      <PlaceMark place={place} />
      {children ?? <span className="truncate">{name}</span>}
    </>
  );
  if (still || !show) return <span className={cn('inline-flex min-w-0 items-center gap-1', className)}>{body}</span>;
  return (
    <button
      type="button"
      title={`Open the subagent ${name}`}
      onClick={() => show(id)}
      className={cn(
        "relative -mx-0.5 inline-flex min-w-0 items-center gap-1 rounded-sm px-0.5 after:absolute after:-inset-x-2 after:-inset-y-1 after:content-[''] hover:bg-fill-hover active:bg-fill-strong pointer-coarse:after:-inset-x-4 pointer-coarse:after:-inset-y-3",
        className,
      )}
    >
      {body}
    </button>
  );
}
export const PART_TONE: Record<CountPart['tone'], string> = {
  muted: 'text-muted',
  success: 'text-success',
  error: 'text-error',
  accent: 'text-activity',
};
/** A subagent's state in one word, the same wherever it shows. One that ended its work and waits idle for its agent is finished, as in the counts. */
export const STATUS_WORD: Record<SubagentStatus, string> = {
  running: 'running',
  idle: 'finished',
  completed: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
};
export const STATUS_LABEL: Record<SubagentStatus, string> = {
  running: 'Running',
  idle: 'Finished',
  completed: 'Finished',
  failed: 'Failed',
  cancelled: 'Stopped',
};

/** "3 subagents · 2 finished · 1 failed", with each count in its tone. */
export function Counts({ c, lead }: Readonly<{ c: SubagentCounts; lead?: ReactNode }>) {
  return (
    <>
      {lead}
      {countParts(c).map((p, k) => (
        <span key={p.text} className={PART_TONE[p.tone]}>
          {(lead || k > 0) && ' · '}
          {p.text}
        </span>
      ))}
    </>
  );
}

/**
 * A subagent's state as a glyph (AgentChip's, without the word): the step dots while it runs
 * (`StepDots`, the running tool step's mark), a check, a cross, the idle glyph, a dash.
 */
export function SubagentMark({ status }: Readonly<{ status: SubagentStatus }>) {
  switch (status) {
    case 'running':
      return <StepDots className="text-activity" />;
    case 'completed':
      return <Check aria-hidden="true" className="size-3.5 shrink-0 text-success" strokeWidth={2.5} />;
    case 'failed':
      return <X aria-hidden="true" className="size-3.5 shrink-0 text-error" strokeWidth={2.5} />;
    case 'idle':
      return <SubagentIdleIcon className="shrink-0 text-muted" />;
    default:
      return <Minus aria-hidden="true" className="size-3.5 shrink-0 text-faint" strokeWidth={2.5} />;
  }
}

/**
 * What a subagent is doing or reported (`subagentSummary`): its row's caption. A running one whose
 * request waits on the owner says so in the Thread's state words: "Needs permission: sql", "Needs answer".
 */
export function rowSummary(d: Summaries, s: Subagent, interactions: readonly Interaction[]): string {
  const steps = d.agents[s.id]?.items ?? (d.agentSteps[s.id] ? [d.agentSteps[s.id]] : undefined);
  const ask = s.status === 'running' ? interactions.find((i) => i.agent_id === s.id && awaitsUser(i)) : undefined;
  const call = ask && steps?.find((item) => item.id === ask.tool_call_id)?.tool;
  if (ask?.kind === 'permission') return `Needs permission: ${call ? toolLabel(call).name : ask.title}`;
  if (ask) return 'Needs answer';
  return subagentSummary(s, steps, d.calls.get(s.parent_tool_call_id ?? '')?.tool);
}
export const needsYou = (caption: string) => caption.startsWith('Needs ');

/** How long it (a subagent or one of its runs) took, or, while it runs, how long it has been running (in `activity`). */
export function Took({
  subagent: s,
  className,
}: Readonly<{ subagent: Pick<Subagent, 'status' | 'started_at' | 'ended_at'>; className?: string }>) {
  const running = s.status === 'running';
  const now = useSecond(running && !!s.started_at);
  let text = s.started_at && s.ended_at ? duration(s.started_at, s.ended_at) : null;
  // A running clock counts whole seconds, as the strip's live line does (`liveClock`): the two agree on one command.
  if (running && s.started_at) text = formatMs(Math.floor(Math.max(0, now - ms(s.started_at)) / 1000) * 1000);
  return (
    // A running clock is out of its row's name: a screen reader would read the row in focus again each second.
    <span
      aria-hidden={running || undefined}
      className={cn('shrink-0 text-meta tabular-nums', running ? 'text-activity' : 'text-muted', className)}
    >
      {text ?? ''}
    </span>
  );
}

/**
 * A reply's subagents (DESIGN.md subagent chip): the `Workflow` glyph, then "3 subagents · 1.2M tokens · 2 done · 1 failed", and "2 of 3 loaded" while some of
 * the reply's calls have no subagent here yet. It opens the agents sheet on their list, filtered
 * to the reply (`reply`; the whole list without one).
 */
export function SubagentChip({
  subagents,
  calls,
  reply,
}: Readonly<{
  subagents: Subagent[];
  /** The reply's `task` calls, loaded or not. */ calls: number;
  reply?: string;
}>) {
  const actions = useActions();
  const c = countSubagents(subagents);
  const total = Math.max(calls, subagents.length);
  const tokens = totalTokens(subagents);
  const lead = [subagentNoun(total), tokens ? `${formatCount(tokens)} tokens` : ''].filter(Boolean).join(' · ');
  const partial = subagents.length < total ? `${subagents.length} of ${total} loaded` : '';
  return (
    <Button
      variant="ghost"
      size="xs"
      data-subagent-items={JSON.stringify(
        subagents.flatMap((s) => (s.parent_tool_call_id ? [s.parent_tool_call_id] : [])),
      )}
      aria-haspopup="dialog"
      title={[lead, partial, ...countParts(c).map((p) => p.text)].filter(Boolean).join(' · ')}
      className="-mx-1.5 flex min-w-0 max-w-full justify-start text-left font-normal text-muted pointer-coarse:min-h-11"
      onClick={() => actions?.open({ reply })}
    >
      <Workflow aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
      <span className="min-w-0 truncate tabular-nums">
        <Counts
          c={c}
          lead={
            partial ? (
              <>
                {lead} · <span className="text-muted">{partial}</span>
              </>
            ) : (
              lead
            )
          }
        />
      </span>
      <ChevronRight aria-hidden="true" className="size-3! shrink-0 text-faint" />
    </Button>
  );
}

/** A name for comparing a subagent's own name with its Utility name: lower case, with runs of spaces, hyphens and underscores as one space. */
const sameName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replaceAll(/[\s_-]+/g, ' ');

/** A note under a subagent row (a failed stop, a retry) starts where its name does: 32px in, 18px more a level (`--depth` on the row). */
const UNDER_NAME = 'pl-[calc(var(--spacing)*(8+var(--depth)*4.5))]';

/**
 * One subagent (DESIGN.md subagent row) in the sheet's list: its state
 * glyph, its place in its reply (of two or more), name, caption (what it is doing now, the
 * first line of its result, or its error, in `error`), duration and tokens; on a phone the caption
 * takes a second line. One spawned by another is indented under it. A press opens it in the
 * Conversation pane, or with `onOpen` (the sheet's list) its reader, `open` while it shows.
 * Memoised: it renders again only when what it shows changes.
 */
export const SubagentRow = memo(function SubagentRow({
  subagent: s,
  place,
  depth = 0,
  onOpen,
  open = false,
}: {
  subagent: Subagent;
  /** Its place in its reply, from 1. */
  place?: number;
  depth?: number;
  onOpen?: (s: Subagent, row: HTMLElement) => void;
  open?: boolean;
}) {
  const actions = useActions();
  const stopError = useScope((d) => d.stops[s.id]?.error) ?? null;
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  if (!actions) return null;
  const name = subagentName(s);
  const text = caption || (s.status === 'cancelled' ? 'Stopped' : '');
  const runs = (s.runs?.length ?? 0) > 1 ? `${s.runs!.length}${s.runs!.length >= RUNS_KEPT ? '+' : ''} runs` : '';
  // Its own name beside the Utility name, unless they say the same apart from case, spaces, hyphens and underscores.
  const own = s.label && s.name && sameName(s.name) !== sameName(s.label) ? s.name : '';
  return (
    // `--depth` indents the row 18px a level; its notes start under its name, 24px further in.
    <div data-subagent-row={s.id} className="flex flex-col" style={{ '--depth': depth } as CSSProperties}>
      <button
        type="button"
        data-subagent-toggle=""
        data-index-row=""
        aria-haspopup={onOpen ? 'dialog' : undefined}
        aria-expanded={onOpen ? open : undefined}
        className={cn(
          rowClass,
          'min-h-7 py-0.5 pr-1.5 text-caption max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11 pl-[calc(var(--spacing)*(2+var(--depth)*4.5))]',
          open && 'bg-fill text-ink shadow-highlight-tonal',
        )}
        onClick={(e) => (onOpen ? onOpen(s, e.currentTarget) : actions.show(s.id))}
      >
        {depth > 0 && <CornerDownRight aria-hidden="true" className="-ml-1 size-3 shrink-0 text-faint" />}
        <span className="flex size-4 shrink-0 items-center justify-center">
          <SubagentMark status={s.status} />
        </span>
        {!!place && <PlaceMark place={place} />}
        <span
          className={cn(
            // `relative`: the hidden words after a cut name stay inside it.
            'relative min-w-0 truncate',
            'text-ink',
            text ? 'max-w-[45%] shrink-0 max-sm:max-w-none max-sm:flex-1' : 'flex-1',
          )}
        >
          {name}
          <WordGap />
          {own && (
            <span translate="no" className="ml-1.5 font-mono text-code-sm text-muted">
              {own}
            </span>
          )}
          {s.background && (
            <span title="In the background" className="ml-1.5 inline-flex align-middle text-muted">
              <Layers aria-hidden="true" className="size-3" />
              <span className="sr-only"> in the background</span>
            </span>
          )}
        </span>{' '}
        {text && (
          <span
            className={cn(
              'min-w-0 flex-1 truncate max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta',
              s.status === 'failed' ? 'text-error' : needsYou(text) ? 'text-warning' : 'text-muted',
            )}
            title={onOpen ? undefined : text}
          >
            {s.status === 'running' ? <ToolText text={text} running={text.startsWith('Running ')} /> : uamText(text)}
          </span>
        )}{' '}
        {runs && <Blocks items={[{ key: 'runs', tone: 'none', label: runs, title: runs }]} />}{' '}
        <Took subagent={s} className="w-14 text-right" />{' '}
        <span className="w-10 shrink-0 text-right text-meta tabular-nums text-muted">
          {s.tokens ? (
            <>
              <Num value={s.tokens} />
              <span className="sr-only"> tokens</span>
            </>
          ) : (
            ''
          )}
        </span>
        <span className="sr-only">, {STATUS_WORD[s.status]}</span>
      </button>
      {stopError && (
        <p role="alert" className={cn('pr-2 pb-1 text-caption text-error', UNDER_NAME)}>
          Could not stop it: {stopError}
        </p>
      )}
      {s.status === 'running' && s.retry && <SubagentRetry retry={s.retry} className={UNDER_NAME} />}
    </div>
  );
});

/**
 * A later reply's pointer to a subagent an earlier one spawned that ran again in it (DESIGN.md
 * subagent reference row): "↪ Follow-up to ‹name› · from turn 1", the run's state while it runs
 * and the run's own time. The subagent stays in its first reply; a press shows its row there (`onShow`).
 */
export function FollowUpRow({ f, onShow }: Readonly<{ f: FollowUp; onShow: (f: FollowUp) => void }>) {
  const name = subagentName(f.subagent);
  const from = f.turn ? `from turn ${f.turn}` : '';
  return (
    <button
      type="button"
      data-index-row=""
      className={cn(
        rowClass,
        'ml-1 min-h-7 w-[calc(100%-var(--spacing))] gap-1.5 rounded-none rounded-r-sm border-l-2 border-hairline-strong py-0.5 pr-1.5 pl-2 text-caption text-muted max-sm:min-h-11 pointer-coarse:min-h-11',
      )}
      onClick={() => onShow(f)}
    >
      <span aria-hidden="true" className="shrink-0">
        ↪
      </span>
      <span className="shrink-0">Follow-up to</span>{' '}
      <SubagentTag id={f.subagent.id} name={name} still className="font-medium text-link" />{' '}
      {from && <span className="shrink-0 whitespace-nowrap">· {from}</span>}
      <span className="flex-1" />
      {f.run.status === 'running' && <StepDots className="text-activity" />}{' '}
      <Took subagent={f.run} className="w-14 text-right" />
      <span aria-hidden="true" className="w-10 shrink-0" />
      <span className="sr-only">, {STATUS_WORD[f.run.status]}. Show where it started</span>
    </button>
  );
}

/**
 * A background command in the sheet's list, read like a subagent row: its
 * state glyph, the `Terminal` glyph in the identity dot's place, the command in mono and
 * "background", its description, and how long it ran; no tokens. A press opens its output in the
 * command output panel, unless the provider keeps none.
 */
export function CommandRow({ command: c }: Readonly<{ command: BackgroundCommand }>) {
  const actions = useActions();
  const sessionId = useScope((d) => d.task.id);
  if (!actions || !sessionId) return null;
  const status: SubagentStatus = commandRunning(c) ? 'running' : (c.status as SubagentStatus);
  const word = STATUS_WORD[status] ?? c.status;
  const readable = !c.output_unreadable;
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">
        <SubagentMark status={status} />
      </span>
      <Terminal aria-hidden="true" className="size-3 shrink-0 text-faint" />
      <span
        className={cn(
          'relative min-w-0 truncate',
          c.description ? 'max-w-[45%] shrink-0 max-sm:max-w-none max-sm:flex-1' : 'flex-1',
        )}
      >
        <code translate="no" className="font-mono text-code-sm text-body">
          {c.command}
        </code>
        <WordGap />
        <span className="ml-1.5 text-caption text-muted">background</span>
      </span>{' '}
      {c.description && (
        <span
          className="min-w-0 flex-1 truncate text-muted max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta"
          title={c.description}
        >
          {c.description}
        </span>
      )}{' '}
      <Took subagent={{ status, started_at: c.started_at, ended_at: c.ended_at }} className="w-14 text-right" />
      <span aria-hidden="true" className="w-10 shrink-0" />
    </>
  );
  const row =
    'flex min-h-7 w-full items-center gap-2 rounded-sm py-0.5 pr-1.5 pl-2 text-left text-caption text-body max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11';
  if (!readable)
    return (
      <div role="group" aria-label={`Background command ${c.description || c.command}, ${word}`} className={row}>
        {body}
      </div>
    );
  return (
    <button
      type="button"
      data-index-row=""
      className={cn(rowClass, row)}
      onClick={() =>
        actions.output({
          id: `shell:${c.id}`,
          name: 'shell',
          title: c.command,
          text: '',
          markdown: false,
          shell: { sessionId, taskId: c.id },
        })
      }
    >
      {body}
      <span className="sr-only">, {word}. Show its output</span>
    </button>
  );
}

/**
 * A Copilot Fusion phase in the sheet's list, read like a subagent row: its
 * state glyph, the `Diamond` glyph in the identity dot's place, the phase and its model and effort in
 * mono, what it does or its verdict, how long it ran and its tokens. A planned phase is faint, with no
 * glyph or time. It opens its reader.
 */
export function FusionPhaseRow({
  phase: p,
  onOpen,
  open = false,
}: Readonly<{ phase: FusionPhase; onOpen: (row: HTMLElement) => void; open?: boolean }>) {
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const mark = phaseStatus(p);
  const caption = phaseCaption(p);
  const model = [p.model ? modelName(meta, provider, p.model) : '', p.effort].filter(Boolean).join(' · ');
  const row = cn(
    'flex min-h-7 w-full items-center gap-2 rounded-sm py-0.5 pr-1.5 pl-2 text-left text-caption text-body max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11',
    !mark && 'text-muted opacity-70',
  );
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">{mark && <SubagentMark status={mark} />}</span>
      <Diamond aria-hidden="true" className="size-3 shrink-0 fill-current text-faint" />
      <span className="relative min-w-0 max-w-[45%] shrink-0 truncate max-sm:max-w-none max-sm:flex-1">
        <span className="font-medium">{fusionStep(p.kind)}</span>
        <WordGap />
        {model && (
          <span translate="no" className="ml-1.5 font-mono text-code-sm text-muted">
            {model}
          </span>
        )}
      </span>{' '}
      <span
        className={cn(
          'min-w-0 flex-1 truncate max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta',
          p.status === 'failed' ? 'text-error' : 'text-muted',
        )}
        title={caption}
      >
        {caption}
      </span>{' '}
      {mark ? (
        <Took subagent={{ status: mark, started_at: p.started_at, ended_at: p.ended_at }} className="w-14 text-right" />
      ) : (
        <span className="w-14 shrink-0" />
      )}{' '}
      <span className="w-10 shrink-0 text-right text-meta tabular-nums text-muted">
        {p.tokens ? <Num value={p.tokens} /> : ''}
      </span>
    </>
  );
  return (
    <button
      type="button"
      data-index-row=""
      aria-haspopup="dialog"
      aria-expanded={open}
      className={cn(rowClass, row, open && 'bg-fill text-ink shadow-highlight-tonal')}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      {body}
      <span className="sr-only">, Fusion step, {p.status}</span>
    </button>
  );
}

/** Whether two messages say the same once spacing is ignored. */
export function sameText(a: string, b: string): boolean {
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  return flat(a) === flat(b);
}

/** The Thread's subagents for the status strip: the list, whether older ones wait in the record; undefined outside a Thread. */
export function useSubagentIndex() {
  const subagents = useScope((d) => d.subagents);
  const before = useScope((d) => d.subagentsBefore);
  return subagents ? { subagents, before } : undefined;
}
