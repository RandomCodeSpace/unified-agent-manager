import { ConfirmDialog, Count, Dot, Link, StateIcon, type Tone } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { awaitsUser, isSubagentCall, subagentSummary, duration, formatMs, toolLabel } from '../lib/transcript';
import { ChevronRight, Workflow } from 'lucide-react';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  LIVE,
  describeError,
  modelName,
  type Fusion,
  type Interaction,
  type Item,
  type OutlineItem,
  type SessionDetail,
  type Subagent,
  type SubagentStatus,
} from '../api';
import { fusionRoute } from '../lib/fusion';
import { cn } from '../lib/cn';
import { isRealUserTurn } from '../lib/turnState';
import { formatCount } from '../lib/cost';
import {
  backgroundCommands,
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
import { ModelIcon } from './ModelIcon';
import { clockTime, useApp, useSecond } from './common';
import { Button } from './ui/button';
import { useConfirm } from './ui/confirm';
import { type CommandOutput } from '../lib/commandOutput';
import type { WorkPage } from '../lib/workPages';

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

/** A run picked in the row of its subagent: its transcript shows the run's first item. `n` counts the picks. */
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
  /** The subagent in the place of the conversation, while the work is beside it. */
  shown?: string;
  /** The last run picked to scroll its subagent's transcript to. */
  seek: Seek | null;
}

/** Stable for the life of the scope, so rows never render for a new callback. */
interface ScopeActions {
  /** Scroll to the row of the subagent a call spawned (else the chip holding it). */
  locate: (toolCallId: string) => void;
  /** Scroll to the reply a user message started and flash its turn line. */
  jumpToReply: (key: string) => void;
  /** Asks to confirm, then stops. */
  stop: (s: Subagent) => void;
  /** Opens a page of the work column. */
  /** `from`: what gets the focus back, if it is not what has the focus now. */
  open: (page: WorkPage, from?: HTMLElement | null) => void;
  /** Shows a subagent in the Conversation pane, or the Thread again for null. */
  show: (agentId: string | null) => void;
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
 * The Task's subagents for everything that draws them (the reply chips, the work column and its pages): the session, the
 * transcripts held, stop requests and their one confirmation, and `locate`.
 */
export function SubagentScope({
  session,
  agents,
  agentSteps,
  snapshotSeq,
  shown,
  onLocate,
  onJumpToReply,
  onShow,
  onOutput,
  onOpen,
  children,
}: Readonly<{
  session: SessionDetail;
  agents: Record<string, AgentTranscript>;
  agentSteps: Record<string, Item>;
  snapshotSeq: number;
  shown?: string;
  onLocate: (toolCallId: string) => void;
  onJumpToReply: (key: string) => void;
  onShow: (agentId: string | null) => void;
  onOutput?: (output: CommandOutput) => void;
  onOpen?: ScopeActions['open'];
  children: ReactNode;
}>) {
  const [stops, stopNow] = useStops(session.id, session.subagents);
  // Stopping a subagent ends its work for good, so it is confirmed first (DESIGN.md Confirmations).
  const stopConfirm = useConfirm<Subagent>();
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
      shown,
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
      shown,
      seek,
    ],
  );
  const [store] = useState(() => new ScopeStore(data));
  useLayoutEffect(() => store.set(data), [store, data]);
  const handlers = useRef({ onLocate, onJumpToReply, onShow, onOutput, onOpen, ask: stopConfirm.ask });
  useLayoutEffect(() => {
    handlers.current = { onLocate, onJumpToReply, onShow, onOutput, onOpen, ask: stopConfirm.ask };
  });
  const [value] = useState(() => {
    return {
      store,
      actions: {
        locate: (to: string) => handlers.current.onLocate(to),
        jumpToReply: (key: string) => handlers.current.onJumpToReply(key),
        stop: (s: Subagent) => handlers.current.ask(s),
        open: (...asked: Parameters<ScopeActions['open']>) => handlers.current.onOpen?.(...asked),
        show: (agentId: string | null) => handlers.current.onShow(agentId),
        seek: (run: Omit<Seek, 'n'>) => setSeek((x) => ({ ...run, n: (x?.n ?? 0) + 1 })),
        output: (output: CommandOutput) => handlers.current.onOutput?.(output),
      } satisfies ScopeActions,
    };
  });
  const stopName = stopConfirm.target ? `“${subagentName(stopConfirm.target)}”` : '';
  return (
    <SubagentContext.Provider value={value}>
      {children}
      <FailuresSaid subagents={session.subagents} busy={LIVE.includes(session.state)} />
      <ConfirmDialog
        {...stopConfirm.props}
        title={`Stop subagent ${stopName}?`}
        description="It stops where it is. What it has done so far stays in its transcript; the main agent gets no result from it."
        confirmLabel="Stop subagent"
        variant="danger"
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
export function PlaceMark({ id, className }: Readonly<{ id: string; className?: string }>) {
  const place = useSubagentReplies()?.places.get(id);
  if (!place) return <Dot className={className} />;
  return (
    <Count
      aria-hidden="true"
      data-subagent-place=""
      label={false}
      variant="quiet"
      count={place}
      className={cn('shrink-0', className)}
    />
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
  const show = useActions()?.show;
  const body = (
    <>
      <PlaceMark id={id} className={prose ? 'mr-1 align-middle' : undefined} />
      {children ?? (prose ? name : <span className="truncate">{name}</span>)}
    </>
  );
  // In prose a long name breaks with the text around it.
  const box = prose ? cn('font-medium', className) : cn('inline-flex min-w-0 items-center gap-1', className);
  if (still || !show) return <span className={box}>{body}</span>;
  // The target reaches past the words, and past a dot alone, to 24px and more on touch.
  const reach = prose
    ? 'pointer-coarse:py-3'
    : "relative after:absolute after:-inset-x-2 after:-inset-y-1 after:content-[''] pointer-coarse:after:-inset-x-4 pointer-coarse:after:-inset-y-3";
  return (
    <Link quiet tone="neutral" title={`Open the subagent ${name}`} onClick={() => show(id)} className={cn(reach, box)}>
      {body}
    </Link>
  );
}
const PART_TONE: Record<CountPart['tone'], string> = {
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
function Counts({ c, lead }: Readonly<{ c: SubagentCounts; lead?: ReactNode }>) {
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

const MARK_TONE: Record<SubagentStatus, Tone> = {
  running: 'work',
  completed: 'success',
  idle: 'success',
  failed: 'danger',
  cancelled: 'neutral',
};

/**
 * Who works, and how it stands: the logo of the subagent's model with a still badge, in the colour of work while it runs,
 * green once it is done, red when it failed, orange while it waits on the owner. The words beside it say the same.
 */
export function SubagentMark({
  status,
  model = '',
  waits = false,
}: Readonly<{ status: SubagentStatus; model?: string; waits?: boolean }>) {
  return (
    <StateIcon
      data-agent-mark=""
      tone={waits ? 'attention' : MARK_TONE[status]}
      icon={<ModelIcon model={model} className="size-4" fallback={<Workflow className="size-4 text-muted" />} />}
    />
  );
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
  plain = false,
  className,
}: Readonly<{
  subagent: Pick<Subagent, 'status' | 'started_at' | 'ended_at'>;
  /** As the quiet words beside it, also while it runs. */
  plain?: boolean;
  className?: string;
}>) {
  const running = s.status === 'running';
  const now = useSecond(running && !!s.started_at);
  let text = s.started_at && s.ended_at ? duration(s.started_at, s.ended_at) : null;
  // A running clock counts whole seconds, as the strip's live line does (`liveClock`): the two agree on one command.
  if (running && s.started_at) text = formatMs(Math.floor(Math.max(0, now - ms(s.started_at)) / 1000) * 1000);
  return (
    // A running clock is out of its row's name: a screen reader would read the row in focus again each second.
    <span
      aria-hidden={running || undefined}
      className={cn(
        'shrink-0 tabular-nums',
        plain ? 'text-caption' : 'text-meta',
        running && !plain ? 'text-activity' : 'text-muted',
        className,
      )}
    >
      {text ?? ''}
    </span>
  );
}

/**
 * A reply's subagents (DESIGN.md subagent chip): the `Workflow` glyph, then "3 subagents · 1.2M tokens · 2 done · 1 failed", and "2 of 3 loaded" while some of
 * the reply's calls have no subagent here yet. It opens the page Agents at them (`reply`; at its start without one).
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
      title={[lead, partial, ...countParts(c).map((p) => p.text)].filter(Boolean).join(' · ')}
      className="-mx-1.5 flex min-w-0 max-w-full justify-start"
      tone="neutral"
      onClick={() => actions?.open({ kind: 'agents', message: reply })}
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

/** Whether two messages say the same once spacing is ignored. */
export function sameText(a: string, b: string): boolean {
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  return flat(a) === flat(b);
}
