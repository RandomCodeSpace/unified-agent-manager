import { useApi } from '../ApiContext';
import {
  awaitsUser,
  isSubagentCall,
  subagentSummary,
  duration,
  formatMs,
  toolLabel,
  uamCallText,
} from '../lib/transcript';
import { Check, ChevronRight, CornerDownRight, Diamond, Layers, Minus, Terminal, Workflow, X } from 'lucide-react';
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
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
  IDENTITY_LIMIT,
  PAGE_ROWS,
  RUNS_KEPT,
  backgroundCommands,
  commandNoun,
  commandRunning,
  countParts,
  countSubagents,
  families,
  liveCommands,
  type BackgroundCommand,
  followUps,
  liveSet,
  mergeOutline,
  ms,
  parentMap,
  replyIndex,
  subagentName,
  subagentNoun,
  totalTokens,
  type CountPart,
  type FollowUp,
  type IdentityTone,
  type LiveSubagent,
  type Replies,
  type SubagentCounts,
} from '../lib/subagents';
import type { AgentTranscript } from '../state';
import { Num, StepDots, SubagentIdleIcon, clockTime, useApp } from './common';
import { SubagentRetry, liveLine } from './StatusLine';
import { Blocks } from './ui/blocks';
import { Button, rowClass } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';
import type { CommandOutput } from './CommandOutput';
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
 * Where the strip's sheet opens (DESIGN.md subagent sheet): the list, filtered to one reply's
 * subagents with `reply` (its message's id, "start" before any). A subagent opens in the
 * Conversation pane instead (`show`).
 */
export type SheetTo = { reply?: string };

/** The last request to open the strip's sheet (`to`) or close it (null); `n` counts them, so asking twice still opens it. */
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
  replies: Replies;
  /** Each reply's follow-ups (lib/subagents `followUps`). */
  follow: ReadonlyMap<string, FollowUp[]>;
  /** The live set; empty while nothing is at work. */
  live: LiveSubagent[];
  /** The background commands the live rows show beside it (lib/subagents `liveCommands`); empty while nothing is at work. */
  commands: readonly BackgroundCommand[];
  /** How Copilot Fusion runs the turn, while it does. */
  fusion?: Fusion;
  /** The local tool already named above the composer. */
  stripTool?: string;
  /** Every background command the provider reports, for the list. */
  background: readonly BackgroundCommand[];
  liveIds: ReadonlySet<string>;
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
  /** Opens the strip's sheet on the list. */
  open: (to: SheetTo) => void;
  /** Shows a subagent in the Conversation pane, in the Thread's place; the sheet makes way. */
  show: (agentId: string) => void;
  /** Scrolls the open subagent's transcript to a run's first item. */
  seek: (run: Omit<Seek, 'n'>) => void;
  /** Opens a background command's output in the command output panel. */
  output: (output: CommandOutput) => void;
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
/** The subagents the live set shows, while it shows. */
export const useLiveSubagentIds = () => useScope((d) => d.liveIds);
/** The last request to open or close the strip's sheet; undefined outside a Thread. */
export const useSheetRequest = () => useScope((d) => d.sheet);
/** A stop confirmation is open over the sheet. */
export const useStopConfirming = () => useScope((d) => d.confirming) ?? false;

export const NO_COMMANDS: readonly BackgroundCommand[] = [];

/**
 * The Task's subagents for everything that draws them (the reply chips, the live rows, the strip's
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
  const since = session.turn_timings?.at(-1)?.started_at;
  const turnCommands = useMemo(() => liveCommands(session.background_tasks, since), [session.background_tasks, since]);
  const commandsRun = turnCommands.some(commandRunning);
  const live = useMemo(
    () => liveSet(replies.list.at(-1), session.subagents, undefined, follow, commandsRun),
    [replies, session.subagents, follow, commandsRun],
  );
  // The commands show while anything of the rows is at work.
  const commands = commandsRun || live.length ? turnCommands : NO_COMMANDS;
  const fusion = session.turn_activity?.fusion;
  const phase = session.turn_activity?.phase;
  const stripTool = phase?.kind === 'local' ? liveLine(session, !!session.compacting)?.item?.id : undefined;
  const background = useMemo(() => backgroundCommands(session.background_tasks), [session.background_tasks]);
  // A reference row is not the subagent's row: its reply's chip stays.
  const liveIds = useMemo(() => new Set(live.flatMap((x) => (x.ref ? [] : [x.subagent.id]))), [live]);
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
      replies,
      follow,
      live,
      commands,
      fusion,
      stripTool,
      background,
      liveIds,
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
      replies,
      follow,
      live,
      commands,
      fusion,
      stripTool,
      background,
      liveIds,
      stops,
      sheet,
      confirming,
      seek,
    ],
  );
  const [store] = useState(() => new ScopeStore(data));
  useLayoutEffect(() => store.set(data), [store, data]);
  const handlers = useRef({ onLocate, onJumpToReply, onShow, onOutput, ask: stopConfirm.ask });
  useLayoutEffect(() => {
    handlers.current = { onLocate, onJumpToReply, onShow, onOutput, ask: stopConfirm.ask };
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
      } satisfies ScopeActions,
    };
  });
  const stopName = stopConfirm.target ? `“${subagentName(stopConfirm.target)}”` : '';
  return (
    <SubagentContext.Provider value={value}>
      {children}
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

// Identity tones as whole class names, so Tailwind sees them.
export const DOT: Record<IdentityTone, string> = {
  lime: 'bg-badge-lime',
  pink: 'bg-badge-pink',
  cyan: 'bg-badge-cyan',
  amber: 'bg-badge-amber',
  teal: 'bg-badge-teal',
};
/**
 * A subagent wherever uam names it (DESIGN.md Transcript, "A subagent by name"): its identity dot and its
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
  const tone = useSubagentReplies()?.tones.get(id);
  const show = useActions()?.show;
  // A button is one unbreakable box; in prose the tag is an inline span acting as one, so a long name wraps.
  if (prose && show && !still) {
    return (
      <span
        role="button"
        tabIndex={0}
        aria-label={`Open subagent ${name}`}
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
        <span
          aria-hidden="true"
          className={cn('mr-1 inline-block size-1.5 rounded-full align-middle', tone ? DOT[tone] : 'bg-faint')}
        />
        {children ?? name}
      </span>
    );
  }
  const body = (
    <>
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', tone ? DOT[tone] : 'bg-faint')} />
      {children ?? <span className="truncate">{name}</span>}
    </>
  );
  if (still || !show) return <span className={cn('inline-flex min-w-0 items-center gap-1', className)}>{body}</span>;
  return (
    <button
      type="button"
      aria-label={`Open subagent ${name}`}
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
const STATUS_WORD: Record<SubagentStatus, string> = {
  running: 'running',
  idle: 'idle',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'stopped',
};
export const STATUS_LABEL: Record<SubagentStatus, string> = {
  running: 'Running',
  idle: 'Idle',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
};

/** "3 subagents · 2 done · 1 failed", with each count in its tone. */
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

/** The time now, every second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/** How long it (a subagent or one of its runs) took, or, while it runs, how long it has been running (in `activity`). */
export function Took({
  subagent: s,
  className,
}: Readonly<{ subagent: Pick<Subagent, 'status' | 'started_at' | 'ended_at'>; className?: string }>) {
  const running = s.status === 'running';
  const now = useNow(running && !!s.started_at);
  let text = s.started_at && s.ended_at ? duration(s.started_at, s.ended_at) : null;
  // A running clock counts whole seconds, as the strip's live line does (`liveClock`): the two agree on one command.
  if (running && s.started_at) text = formatMs(Math.floor(Math.max(0, now - ms(s.started_at)) / 1000) * 1000);
  return (
    <span className={cn('shrink-0 text-meta tabular-nums', running ? 'text-activity' : 'text-muted', className)}>
      {text ?? ''}
    </span>
  );
}

/**
 * A reply's subagents (DESIGN.md subagent chip): identity dots (the `Workflow` glyph past five
 * calls), then "3 subagents · 1.2M tokens · 2 done · 1 failed", and "2 of 3 loaded" while some of
 * the reply's calls have no subagent here yet. It opens the strip's sheet on their list, filtered
 * to the reply (`reply`; the whole list without one).
 */
export function SubagentChip({
  subagents,
  commands = NO_COMMANDS,
  calls,
  tones,
  reply,
}: Readonly<{
  subagents: Subagent[];
  /** The live rows' background commands, counted beside them. */ commands?: readonly BackgroundCommand[];
  /** The reply's `task` calls, loaded or not. */ calls: number;
  tones: ReadonlyMap<string, IdentityTone>;
  reply?: string;
}>) {
  const actions = useActions();
  const c = countSubagents([
    ...subagents,
    ...commands.map((x) => ({ status: commandRunning(x) ? ('running' as const) : (x.status as SubagentStatus) })),
  ]);
  const total = Math.max(calls, subagents.length);
  const tokens = totalTokens(subagents);
  const lead = [
    subagentNoun(total),
    commands.length ? commandNoun(commands.length) : '',
    tokens ? `${formatCount(tokens)} tokens` : '',
  ]
    .filter(Boolean)
    .join(' · ');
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
      {total <= IDENTITY_LIMIT ? (
        <span aria-hidden="true" className="flex shrink-0 items-center gap-1">
          {subagents.map((s) => {
            const tone = tones.get(s.id);
            return <span key={s.id} className={cn('size-1.5 rounded-full', tone ? DOT[tone] : 'bg-faint')} />;
          })}
        </span>
      ) : (
        <Workflow aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
      )}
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
 * One subagent (DESIGN.md subagent row), the same in the transcript and the sheet's list: its state
 * glyph, identity dot (while its reply has at most five), name, caption (what it is doing now, the
 * first line of its result, or its error, in `error`), duration and tokens; on a phone the caption
 * takes a second line. One spawned by another is indented under it. A press opens it in the
 * Conversation pane, or with `onOpen` (the sheet's list) its reader, `open` while it shows. With
 * `anchor` it carries its `task` call's id, so `locate` lands on it.
 * Memoised: it renders again only when what it shows changes.
 */
export const SubagentRow = memo(function SubagentRow({
  subagent: s,
  tone,
  depth = 0,
  anchor = false,
  onOpen,
  open = false,
}: {
  subagent: Subagent;
  tone?: IdentityTone;
  depth?: number;
  anchor?: boolean;
  onOpen?: (s: Subagent, row: HTMLElement) => void;
  open?: boolean;
}) {
  const actions = useActions();
  const stopError = useScope((d) => d.stops[s.id]?.error) ?? null;
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  if (!actions) return null;
  const name = subagentName(s);
  const text = caption || (s.status === 'cancelled' ? 'Stopped' : '');
  const parentId = s.parent_tool_call_id;
  const runs = (s.runs?.length ?? 0) > 1 ? `${s.runs!.length}${s.runs!.length >= RUNS_KEPT ? '+' : ''} runs` : '';
  // Its own name beside the Utility name, unless they say the same apart from case, spaces, hyphens and underscores.
  const own = s.label && s.name && sameName(s.name) !== sameName(s.label) ? s.name : '';
  return (
    // `--depth` indents the row 18px a level; its notes start under its name, 24px further in.
    <div
      id={anchor && parentId ? `item-${parentId}` : undefined}
      data-subagent-row={s.id}
      className="flex flex-col"
      style={{ '--depth': depth } as CSSProperties}
    >
      <button
        type="button"
        data-subagent-toggle=""
        data-index-row=""
        aria-label={`${name}${own ? ` (${own})` : ''}${s.background ? ' in the background' : ''}, ${STATUS_WORD[s.status]}${runs ? `, ${runs}` : ''}${text ? `: ${s.status === 'running' ? uamCallText(text) : text}` : ''}`}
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
        {tone && <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[tone])} />}
        <span
          className={cn(
            'min-w-0 truncate',
            'text-ink',
            text ? 'max-w-[45%] shrink-0 max-sm:max-w-none max-sm:flex-1' : 'flex-1',
          )}
        >
          {name}
          {own && (
            <span translate="no" className="ml-1.5 font-mono text-code-sm text-muted">
              {own}
            </span>
          )}
          {s.background && (
            <span title="In the background" className="ml-1.5 inline-flex align-middle text-muted">
              <Layers aria-hidden="true" className="size-3" />
            </span>
          )}
        </span>
        {text && (
          <span
            className={cn(
              'min-w-0 flex-1 truncate max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta',
              s.status === 'failed' ? 'text-error' : needsYou(text) ? 'text-warning' : 'text-muted',
            )}
            title={onOpen ? undefined : text}
          >
            {s.status === 'running' ? <ToolText text={text} running={text.startsWith('Running:')} /> : uamText(text)}
          </span>
        )}
        {runs && <Blocks items={[{ key: 'runs', tone: 'none', label: runs, title: runs }]} />}
        <Took subagent={s} className="w-14 text-right" />
        <span className="w-10 shrink-0 text-right text-meta tabular-nums text-muted">
          {s.tokens ? <Num value={s.tokens} /> : ''}
        </span>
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
      aria-label={`Follow-up to ${name}${from ? `, ${from}` : ''}, ${STATUS_WORD[f.run.status]}: show where it started`}
      className={cn(
        rowClass,
        'ml-1 min-h-7 w-[calc(100%-var(--spacing))] gap-1.5 rounded-none rounded-r-sm border-l-2 border-hairline-strong py-0.5 pr-1.5 pl-2 text-caption text-muted max-sm:min-h-11 pointer-coarse:min-h-11',
      )}
      onClick={() => onShow(f)}
    >
      <span aria-hidden="true" className="shrink-0">
        ↪
      </span>
      <span className="shrink-0">Follow-up to</span>
      <SubagentTag id={f.subagent.id} name={name} still className="font-medium text-link" />
      {from && <span className="shrink-0 whitespace-nowrap">· {from}</span>}
      <span className="flex-1" />
      {f.run.status === 'running' && <StepDots className="text-activity" />}
      <Took subagent={f.run} className="w-14 text-right" />
      <span aria-hidden="true" className="w-10 shrink-0" />
    </button>
  );
}

/**
 * A background command in the live rows (DESIGN.md live subagents), read like a subagent row: its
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
          'min-w-0 truncate',
          c.description ? 'max-w-[45%] shrink-0 max-sm:max-w-none max-sm:flex-1' : 'flex-1',
        )}
      >
        <code translate="no" className="font-mono text-code-sm text-body">
          {c.command}
        </code>
        <span className="ml-1.5 text-caption text-muted">background</span>
      </span>
      {c.description && (
        <span
          className="min-w-0 flex-1 truncate text-muted max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta"
          title={c.description}
        >
          {c.description}
        </span>
      )}
      <Took subagent={{ status, started_at: c.started_at, ended_at: c.ended_at }} className="w-14 text-right" />
      <span aria-hidden="true" className="w-10 shrink-0" />
    </>
  );
  const row =
    'flex min-h-7 w-full items-center gap-2 rounded-sm py-0.5 pr-1.5 pl-2 text-left text-caption text-body max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11';
  const label = `Background command ${c.description || c.command}, ${word}`;
  if (!readable)
    return (
      <div role="group" aria-label={label} className={row}>
        {body}
      </div>
    );
  return (
    <button
      type="button"
      data-index-row=""
      aria-label={`${label}: show its output`}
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
    </button>
  );
}

/**
 * A Copilot Fusion phase in the live rows (DESIGN.md live subagents), read like a subagent row: its
 * state glyph, the `Diamond` glyph in the identity dot's place, the phase and its model and effort in
 * mono, what it does or its verdict, how long it ran and its tokens. A planned phase is faint, with no
 * glyph or time. In the live rows it opens nothing; in the sheet's list (`onOpen`) it opens its reader.
 */
export function FusionPhaseRow({
  phase: p,
  onOpen,
  open = false,
}: Readonly<{ phase: FusionPhase; onOpen?: (row: HTMLElement) => void; open?: boolean }>) {
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const mark = phaseStatus(p);
  const caption = phaseCaption(p);
  const model = [p.model ? modelName(meta, provider, p.model) : '', p.effort].filter(Boolean).join(' · ');
  const label = `Fusion ${fusionStep(p.kind)}${model ? ` (${model})` : ''}, ${p.status}: ${caption}`;
  const row = cn(
    'flex min-h-7 w-full items-center gap-2 rounded-sm py-0.5 pr-1.5 pl-2 text-left text-caption text-body max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11',
    !mark && 'text-muted opacity-70',
  );
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">{mark && <SubagentMark status={mark} />}</span>
      <Diamond aria-hidden="true" className="size-3 shrink-0 fill-current text-faint" />
      <span className="min-w-0 max-w-[45%] shrink-0 truncate max-sm:max-w-none max-sm:flex-1">
        <span className="font-medium">{fusionStep(p.kind)}</span>
        {model && (
          <span translate="no" className="ml-1.5 font-mono text-code-sm text-muted">
            {model}
          </span>
        )}
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 truncate max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta',
          p.status === 'failed' ? 'text-error' : 'text-muted',
        )}
        title={caption}
      >
        {caption}
      </span>
      {mark ? (
        <Took subagent={{ status: mark, started_at: p.started_at, ended_at: p.ended_at }} className="w-14 text-right" />
      ) : (
        <span className="w-14 shrink-0" />
      )}
      <span className="w-10 shrink-0 text-right text-meta tabular-nums text-muted">
        {p.tokens ? <Num value={p.tokens} /> : ''}
      </span>
    </>
  );
  if (!onOpen)
    return (
      <div role="group" aria-label={label} className={row}>
        {body}
      </div>
    );
  return (
    <button
      type="button"
      data-index-row=""
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      className={cn(rowClass, row, open && 'bg-fill text-ink shadow-highlight-tonal')}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      {body}
    </button>
  );
}

/** Whether two messages say the same once spacing is ignored. */
export function sameText(a: string, b: string): boolean {
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  return flat(a) === flat(b);
}

const NO_LIVE: LiveSubagent[] = [];

/**
 * The subagents at work (DESIGN.md subagent rows), at the conversation's foot while one of them
 * runs: the latest reply's subagents and any earlier one still or again running, under their chip,
 * as plain rows, running first, then the turn's background commands while any of them runs. No card
 * of their own: they read as the reply's list. A subagent
 * failing is said once, politely.
 */
export function LiveSubagents() {
  const set = useScope((d) => d.live) ?? NO_LIVE;
  const commands = useScope((d) => d.commands) ?? NO_COMMANDS;
  const fusion = useScope((d) => d.fusion);
  // One model's route is the head's alone; with more, each phase is a row.
  const phases = fusion && fusion.pattern !== 'single' ? fusion.phases : [];
  const replies = useScope((d) => d.replies);
  const actions = useActions();
  const [limit, setLimit] = useState(PAGE_ROWS);
  const rows = useMemo(() => families(set.flatMap((x) => (x.ref ? [] : [x.subagent]))).flatMap((f) => f.rows), [set]);
  // Failures said aloud: the ones seen failed already, and the last sentence.
  const failedNow = set
    .filter((x) => x.subagent.status === 'failed')
    .map((x) => x.subagent.id)
    .join(',');
  const [failedSeen, setFailedSeen] = useState(failedNow);
  const [announced, setAnnounced] = useState('');
  if (failedNow !== failedSeen) {
    const fresh = set.find((x) => x.subagent.status === 'failed' && !failedSeen.split(',').includes(x.subagent.id));
    setFailedSeen(failedNow);
    if (fresh) setAnnounced(`Subagent ${subagentName(fresh.subagent)} failed.`);
  }
  // The set left: it comes back at its first page.
  if (!set.length && limit !== PAGE_ROWS) setLimit(PAGE_ROWS);
  const status = (
    <p role="status" className="sr-only">
      {announced}
    </p>
  );
  if ((!set.length && !commands.length && !phases.length) || !replies) return status;
  const subagents = set.flatMap((x) => (x.ref ? [] : [x.subagent]));
  const refs = set.flatMap((x) => (x.ref ? [x.ref] : []));
  // Only the latest reply's: the chip opens its list; with earlier ones running too, the whole list.
  const latest = set.some((x) => x.earlier && !x.ref) ? undefined : replies.list.at(-1);
  return (
    <>
      {status}
      <section
        aria-label={set.length ? 'Subagents at work' : phases.length ? 'Fusion at work' : 'Background commands at work'}
        className="flex flex-col gap-1"
      >
        {subagents.length > 0 && (
          <div className="flex px-2">
            <SubagentChip
              subagents={subagents}
              commands={commands}
              calls={latest?.calls.length ?? subagents.length}
              tones={replies.tones}
              reply={latest?.key}
            />
          </div>
        )}
        <ul className="flex min-w-0 flex-col">
          {phases.map((p, i) => (
            <li key={`phase-${p.id || i}`}>
              <FusionPhaseRow phase={p} />
            </li>
          ))}
          {refs.map((f) => (
            <li key={`ref-${f.subagent.id}`}>
              <FollowUpRow
                f={f}
                onShow={(x) => x.subagent.parent_tool_call_id && actions?.locate(x.subagent.parent_tool_call_id)}
              />
            </li>
          ))}
          {rows.slice(0, limit).map(({ subagent, depth }) => (
            <li key={subagent.id}>
              <SubagentRow subagent={subagent} tone={replies.tones.get(subagent.id)} depth={depth} anchor />
            </li>
          ))}
          {commands.map((c) => (
            <li key={`command-${c.id}`}>
              <CommandRow command={c} />
            </li>
          ))}
        </ul>
        {rows.length > limit && (
          <Button variant="link" className="h-7 w-fit px-2" onClick={() => setLimit(limit + PAGE_ROWS)}>
            Show {Math.min(PAGE_ROWS, rows.length - limit)} more
          </Button>
        )}
      </section>
    </>
  );
}

/** The Thread's subagents for the status strip: the list, whether older ones wait in the record; undefined outside a Thread. */
export function useSubagentIndex() {
  const subagents = useScope((d) => d.subagents);
  const before = useScope((d) => d.subagentsBefore);
  return subagents ? { subagents, before } : undefined;
}
