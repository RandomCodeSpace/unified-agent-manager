import { useApi } from '../ApiContext';
import { flushSync } from 'react-dom';
import { HistoryAnchor } from './HistoryAnchor';
import { awaitsUser, isSubagentCall, subagentSummary, duration, formatMs, toolLabel, windowInteractions } from '../lib/transcript';
import { BodyNotice, useDetailAgent, useItemBody } from './Details';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Copy, CornerDownRight, CornerUpLeft, Diamond, Minus, Square, Terminal, Workflow, X } from 'lucide-react';
import { createContext, memo, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { describeError, modelName, readOnly, type Fusion, type FusionPhase, type Interaction, type Item, type OutlineItem, type SessionDetail, type Subagent, type SubagentStatus } from '../api';
import { fusionLevel, fusionRoute, fusionStep, phaseCaption, phaseStatus, reviews } from '../lib/fusion';
import { useCopied } from '../lib/clipboard';
import { cn } from '../lib/cn';
import { historyPage } from '../lib/historyArchive';
import { isRealUserTurn } from '../lib/turnState';
import { formatCount } from '../lib/cost';
import { EXIT_MS } from './ui/collapse';
import { IDENTITY_LIMIT, PAGE_ROWS, RUNS_KEPT, backgroundCommands, commandNoun, commandRunning, countParts, countSubagents, families, liveCommands, type BackgroundCommand, followUps, inFilter, indexGroups, liveSet, matches, mergeOutline, ms, parentMap, replyIndex, subagentName, subagentNoun, totalTokens, type CountPart, type FollowUp, type IdentityTone, type IndexFilter, type LiveSubagent, type Replies, type SubagentCounts } from '../lib/subagents';
import { useResizable } from '../lib/useResizable';
import type { AgentTranscript } from '../state';
import { useFileHintItems } from './FileReferences';
import { BADGE_TEXT, Markdown, Note, Num, Skeleton, Spinner, StepDots, SubagentIdleIcon, clockTime, useApp } from './common';
import { AgentItems } from './Transcript';
import { SubagentRetry } from './StatusLine';
import { Blocks } from './ui/blocks';
import { Button, rowClass } from './ui/button';
import { AlertDialog, Sheet, useConfirm } from './ui/dialog';
import { Input } from './ui/input';
import { PanelFoot, PanelHead, PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { Tip } from './ui/tooltip';
import { Key } from './InlinePicker';
import type { CommandOutput } from './CommandOutput';

/** A stop request for one subagent; the provider's SSE still owns its terminal status. */
interface StopState {
  busy: boolean;
  requested: boolean;
  error: string | null;
}
export const NOT_STOPPING: StopState = { busy: false, requested: false, error: null };

/** One record of stop requests per Task, so every row of a subagent agrees. */
function useStops(sessionId: string, subagents: readonly Subagent[]): [Record<string, StopState>, (agentId: string) => void] {
  const api = useApi();
  const [stops, setStops] = useState<Record<string, StopState>>({});
  // A request (or its failure) belongs to the run it was for: once the subagent no longer runs it
  // goes, so a later run can be stopped again.
  const over = Object.keys(stops).filter((agentId) => !stops[agentId].busy && subagents.find((x) => x.id === agentId)?.status !== 'running');
  if (over.length) setStops((all) => Object.fromEntries(Object.entries(all).filter(([agentId]) => !over.includes(agentId))));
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
const clock = (iso?: string) => {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) ? clockTime(at) : '';
};

/** Distance from the bottom, in px, under which the view counts as "at the bottom". */
const BOTTOM_SLACK = 32;
const NO_ITEMS: Item[] = [];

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
 * A side panel: inline beside the column at ≥1280px with a draggable inner edge (width
 * remembered per panel), an overlay sheet from the right at 960–1279, a full-screen sheet
 * below. The overlay is a Base UI dialog (focus trap, Esc, backdrop) that slides in and
 * out. Inline, the column commits its width at once and the panel slides over the space it
 * left; closing slides it out, then `onClosed` lets the owner unmount it.
 */
export function SidePanel({ id, inline, open, onClose, onClosed, label, children, className, defaultWidth = 440, preferWidth = 0 }: Readonly<{ id: string; inline: boolean; open: boolean; onClose: () => void; onClosed: () => void; label: string; children: ReactNode; className?: string; defaultWidth?: number; /** Widens the inline panel to at least this much while set, as far as the row allows (a wide view inside it). */ preferWidth?: number }>) {
  const { narrow } = useApp();
  const { panelRef, handleProps } = useResizable(id, defaultWidth, undefined, undefined, preferWidth);
  // The slide starts one frame after mount, so the first paint is off-screen.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!inline) return;
    const frame = requestAnimationFrame(() => setShown(open));
    return () => cancelAnimationFrame(frame);
  }, [inline, open]);
  const closed = useEffectEvent(onClosed);
  useEffect(() => {
    if (!inline || open) return;
    const timer = window.setTimeout(closed, EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [inline, open]);
  if (!inline) {
    return (
      <Sheet open={open} onOpenChange={(o) => !o && onClose()} onClosed={onClosed} side="right" label={label} className={cn('w-full max-w-none bg-canvas', !narrow && 'w-[min(var(--spacing-panel),100vw)]', className)}>
        {children}
      </Sheet>
    );
  }
  return (
    <aside ref={panelRef} aria-label={label} className={cn('relative flex w-(--panel-w) shrink-0 flex-col bg-canvas', className)}>
      <div className={cn('flex min-h-0 flex-1 flex-col transition-transform duration-240 ease-app', shown && open ? 'translate-x-0' : 'translate-x-full')} inert={!open}>
        <div
          {...handleProps}
          className="group/handle absolute inset-y-0 -left-1 z-10 flex w-2 cursor-col-resize items-center justify-center outline-hidden focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus"
          title="Drag to resize · double-click to reset"
        >
          <span aria-hidden="true" className="fade-rule-y h-full w-px flex-none transition-[background-color,scale] duration-100 group-hover/handle:scale-x-200 group-hover/handle:bg-accent group-hover/handle:bg-none group-focus-visible/handle:scale-x-200 group-focus-visible/handle:bg-accent group-focus-visible/handle:bg-none group-active/handle:bg-accent group-active/handle:bg-none" />
        </div>
        {children}
      </div>
    </aside>
  );
}

export function PanelHeader({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  return <div className={cn('pane-header flex h-header shrink-0 items-center gap-1.5 pr-2 pl-3', className)}>{children}</div>;
}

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
type TaskInfo = Pick<SessionDetail, 'id' | 'provider' | 'workdir' | 'interactions' | 'stage' | 'state'>;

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
  return useSyncExternalStore(scope?.store.subscribe ?? NO_SUBSCRIBE, () => (scope ? select(scope.store.data) : undefined));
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

const NO_COMMANDS: readonly BackgroundCommand[] = [];

/**
 * The Task's subagents for everything that draws them (the reply chips, the live rows, the strip's
 * sheet): the session, the transcripts held, the requests to open the sheet, stop requests and their
 * one confirmation, and `locate`.
 */
export function SubagentScope({ session, agents, agentSteps, snapshotSeq, onLocate, onJumpToReply, onShow, onOutput, children }: Readonly<{ session: SessionDetail; agents: Record<string, AgentTranscript>; agentSteps: Record<string, Item>; snapshotSeq: number; onLocate: (toolCallId: string) => void; onJumpToReply: (key: string) => void; onShow: (agentId: string) => void; onOutput?: (output: CommandOutput) => void; children: ReactNode }>) {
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
  const outline = useKept(mergeOutline(session.outline, (session.history_index ?? session.items).filter((item) => isRealUserTurn(item) || isSubagentCall(item) || byParent.has(item.id))));
  const callMap = useMemo(() => new Map(calls.map((item) => [item.id, item])), [calls]);
  const replies = useMemo(() => replyIndex(outline, session.subagents, session.turn_timings), [outline, session.subagents, session.turn_timings]);
  const summaries = useMemo<Summaries>(() => ({ agents, agentSteps, calls: callMap }), [agents, agentSteps, callMap]);
  const { id, provider, workdir, interactions, stage, state } = session;
  const task = useMemo<TaskInfo>(() => ({ id, provider, workdir, interactions, stage, state }), [id, provider, workdir, interactions, stage, state]);
  const follow = useMemo(() => followUps(replies), [replies]);
  const since = session.turn_timings?.at(-1)?.started_at;
  const turnCommands = useMemo(() => liveCommands(session.background_tasks, since), [session.background_tasks, since]);
  const commandsRun = turnCommands.some(commandRunning);
  const live = useMemo(() => liveSet(replies.list.at(-1), session.subagents, undefined, follow, commandsRun), [replies, session.subagents, follow, commandsRun]);
  // The commands show while anything of the rows is at work.
  const commands = commandsRun || live.length ? turnCommands : NO_COMMANDS;
  const fusion = session.turn_activity?.fusion;
  const background = useMemo(() => backgroundCommands(session.background_tasks), [session.background_tasks]);
  // A reference row is not the subagent's row: its reply's chip stays.
  const liveIds = useMemo(() => new Set(live.flatMap((x) => (x.ref ? [] : [x.subagent.id]))), [live]);
  const confirming = stopConfirm.target !== null;
  const data = useMemo<ScopeData>(
    () => ({ task, subagents: session.subagents, subagentsBefore: session.subagents_before, agents, snapshotSeq, summaries, outline, messages, replies, follow, live, commands, fusion, background, liveIds, stops, sheet, confirming, seek }),
    [task, session.subagents, session.subagents_before, agents, snapshotSeq, summaries, outline, messages, replies, follow, live, commands, fusion, background, liveIds, stops, sheet, confirming, seek],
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
  const stopName = stopConfirm.target ? `“${stopConfirm.target.name}”` : '';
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
export const DOT: Record<IdentityTone, string> = { violet: 'bg-badge-violet', pink: 'bg-badge-pink', cyan: 'bg-badge-cyan', amber: 'bg-badge-amber', teal: 'bg-badge-teal' };
/**
 * A subagent wherever uam names it (DESIGN.md Transcript, "A subagent by name"): its identity dot and its
 * name (`children`, else `name`). Where the Thread can show it, a button that opens it in the
 * Conversation pane; `still` inside another control, never a button.
 */
export function SubagentTag({ id, name, still = false, prose = false, className, children }: Readonly<{ id: string; name: string; still?: boolean; /** In running text: an inline box that wraps like the words around it. */ prose?: boolean; className?: string; children?: ReactNode }>) {
  const tone = useSubagentReplies()?.tones.get(id);
  const show = useActions()?.show;
  // A button is one unbreakable box; in prose the tag is an inline span acting as one, so a long name wraps.
  if (prose && show && !still) {
    return (
      <span role="button" tabIndex={0} aria-label={`Open subagent ${name}`} onClick={() => show(id)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(id); } }}
        className={cn('cursor-pointer rounded-sm [box-decoration-break:clone] hover:bg-fill-hover active:bg-fill-strong pointer-coarse:py-3', className)}>
        <span aria-hidden="true" className={cn('mr-1 inline-block size-1.5 rounded-full align-middle', tone ? DOT[tone] : 'bg-faint')} />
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
    <button type="button" aria-label={`Open subagent ${name}`} onClick={() => show(id)} className={cn("relative -mx-0.5 inline-flex min-w-0 items-center gap-1 rounded-sm px-0.5 after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] hover:bg-fill-hover active:bg-fill-strong pointer-coarse:after:-inset-y-3", className)}>
      {body}
    </button>
  );
}
export const PART_TONE: Record<CountPart['tone'], string> = { muted: 'text-muted', success: 'text-success', error: 'text-error', accent: 'text-accent' };
const STATUS_WORD: Record<SubagentStatus, string> = { running: 'running', idle: 'idle', completed: 'completed', failed: 'failed', cancelled: 'stopped' };
export const STATUS_LABEL: Record<SubagentStatus, string> = { running: 'Running', idle: 'Idle', completed: 'Done', failed: 'Failed', cancelled: 'Stopped' };

/** "3 subagents · 2 done · 1 failed", with each count in its tone. */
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

/**
 * A subagent's state as a glyph (AgentChip's, without the word): the step dots while it runs
 * (`StepDots`, the running tool step's mark), a check, a cross, the idle glyph, a dash.
 */
export function SubagentMark({ status }: Readonly<{ status: SubagentStatus }>) {
  switch (status) {
    case 'running':
      return <StepDots />;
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
function rowSummary(d: Summaries, s: Subagent, interactions: readonly Interaction[]): string {
  const steps = d.agents[s.id]?.items ?? (d.agentSteps[s.id] ? [d.agentSteps[s.id]] : undefined);
  const ask = s.status === 'running' ? interactions.find((i) => i.agent_id === s.id && awaitsUser(i)) : undefined;
  const call = ask && steps?.find((item) => item.id === ask.tool_call_id)?.tool;
  if (ask?.kind === 'permission') return `Needs permission: ${call ? toolLabel(call).name : ask.title}`;
  if (ask) return 'Needs answer';
  return subagentSummary(s, steps, d.calls.get(s.parent_tool_call_id ?? '')?.tool);
}
const needsYou = (caption: string) => caption.startsWith('Needs ');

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

/** How long it (a subagent or one of its runs) took, or, while it runs, how long it has been running (in `accent`). */
export function Took({ subagent: s, className }: Readonly<{ subagent: Pick<Subagent, 'status' | 'started_at' | 'ended_at'>; className?: string }>) {
  const running = s.status === 'running';
  const now = useNow(running && !!s.started_at);
  let text = s.started_at && s.ended_at ? duration(s.started_at, s.ended_at) : null;
  // A running clock counts whole seconds, as the strip's live line does (`liveClock`): the two agree on one command.
  if (running && s.started_at) text = formatMs(Math.floor(Math.max(0, now - ms(s.started_at)) / 1000) * 1000);
  return <span className={cn('shrink-0 text-meta tabular-nums', running ? 'text-accent' : 'text-muted', className)}>{text ?? ''}</span>;
}

/**
 * A reply's subagents (DESIGN.md subagent chip): identity dots (the `Workflow` glyph past five
 * calls), then "3 subagents · 1.2M tokens · 2 done · 1 failed", and "2 of 3 loaded" while some of
 * the reply's calls have no subagent here yet. It opens the strip's sheet on their list, filtered
 * to the reply (`reply`; the whole list without one).
 */
export function SubagentChip({ subagents, commands = NO_COMMANDS, calls, tones, reply }: Readonly<{ subagents: Subagent[]; /** The live rows' background commands, counted beside them. */ commands?: readonly BackgroundCommand[]; /** The reply's `task` calls, loaded or not. */ calls: number; tones: ReadonlyMap<string, IdentityTone>; reply?: string }>) {
  const actions = useActions();
  const c = countSubagents([...subagents, ...commands.map((x) => ({ status: commandRunning(x) ? 'running' as const : x.status as SubagentStatus }))]);
  const total = Math.max(calls, subagents.length);
  const tokens = totalTokens(subagents);
  const lead = [subagentNoun(total), commands.length ? commandNoun(commands.length) : '', tokens ? `${formatCount(tokens)} tokens` : ''].filter(Boolean).join(' · ');
  const partial = subagents.length < total ? `${subagents.length} of ${total} loaded` : '';
  return (
    <Button
      variant="ghost"
      size="xs"
      data-subagent-items={JSON.stringify(subagents.flatMap((s) => (s.parent_tool_call_id ? [s.parent_tool_call_id] : [])))}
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
        <Counts c={c} lead={partial ? <>{lead} · <span className="text-muted">{partial}</span></> : lead} />
      </span>
      <ChevronRight aria-hidden="true" className="size-3! shrink-0 text-faint" />
    </Button>
  );
}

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
export const SubagentRow = memo(function SubagentRow({ subagent: s, tone, depth = 0, anchor = false, onOpen, open = false }: { subagent: Subagent; tone?: IdentityTone; depth?: number; anchor?: boolean; onOpen?: (s: Subagent, row: HTMLElement) => void; open?: boolean }) {
  const actions = useActions();
  const stopError = useScope((d) => d.stops[s.id]?.error) ?? null;
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  if (!actions) return null;
  const name = subagentName(s);
  const text = caption || (s.status === 'cancelled' ? 'Stopped' : '');
  const parentId = s.parent_tool_call_id;
  const runs = (s.runs?.length ?? 0) > 1 ? `${s.runs!.length}${s.runs!.length >= RUNS_KEPT ? '+' : ''} runs` : '';
  // Its own name beside the Utility name, unless they say the same.
  const own = s.label && s.name && s.name.trim().toLowerCase() !== s.label.trim().toLowerCase() ? s.name : '';
  const tag = [own, s.background && 'background'].filter(Boolean).join(' · ');
  return (
    // `--depth` indents the row 18px a level; its notes start under its name, 24px further in.
    <div id={anchor && parentId ? `item-${parentId}` : undefined} data-subagent-row={s.id} className="flex flex-col" style={{ '--depth': depth } as CSSProperties}>
      <button
        type="button"
        data-subagent-toggle=""
        data-index-row=""
        aria-label={`${name}${own ? ` (${own})` : ''}${s.background ? ' in the background' : ''}, ${STATUS_WORD[s.status]}${runs ? `, ${runs}` : ''}${text ? `: ${text}` : ''}`}
        aria-haspopup={onOpen ? 'dialog' : undefined}
        aria-expanded={onOpen ? open : undefined}
        className={cn(rowClass, 'min-h-7 py-0.5 pr-1.5 text-caption max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11 pl-[calc(var(--spacing)*(2+var(--depth)*4.5))]', open && 'bg-fill text-ink shadow-highlight-tonal')}
        onClick={(e) => (onOpen ? onOpen(s, e.currentTarget) : actions.show(s.id))}
      >
        {depth > 0 && <CornerDownRight aria-hidden="true" className="-ml-1 size-3 shrink-0 text-faint" />}
        <span className="flex size-4 shrink-0 items-center justify-center">
          <SubagentMark status={s.status} />
        </span>
        {tone && <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[tone])} />}
        <span className={cn('min-w-0 truncate', tone && BADGE_TEXT[tone], text ? 'max-w-[45%] shrink-0 max-sm:max-w-none max-sm:flex-1' : 'flex-1')}>
          {name}
          {tag && <span translate="no" className="ml-1.5 font-mono text-code-sm text-muted">{tag}</span>}
        </span>
        {text && (
          <span className={cn('min-w-0 flex-1 truncate max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta', s.status === 'failed' ? 'text-error' : needsYou(text) ? 'text-warning' : 'text-muted')} title={onOpen ? undefined : text}>
            {text}
          </span>
        )}
        {runs && <Blocks items={[{ key: 'runs', tone: 'none', label: runs, title: runs }]} />}
        <Took subagent={s} className="w-14 text-right" />
        <span className="w-10 shrink-0 text-right text-meta tabular-nums text-muted">{s.tokens ? <Num value={s.tokens} /> : ''}</span>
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
function FollowUpRow({ f, onShow }: Readonly<{ f: FollowUp; onShow: (f: FollowUp) => void }>) {
  const name = subagentName(f.subagent);
  const from = f.turn ? `from turn ${f.turn}` : '';
  return (
    <button
      type="button"
      data-index-row=""
      aria-label={`Follow-up to ${name}${from ? `, ${from}` : ''}, ${STATUS_WORD[f.run.status]}: show where it started`}
      className={cn(rowClass, 'ml-1 min-h-7 w-[calc(100%-var(--spacing))] gap-1.5 rounded-none rounded-r-sm border-l-2 border-hairline-strong py-0.5 pr-1.5 pl-2 text-caption text-muted max-sm:min-h-11 pointer-coarse:min-h-11')}
      onClick={() => onShow(f)}
    >
      <span aria-hidden="true" className="shrink-0">↪</span>
      <span className="shrink-0">Follow-up to</span>
      <SubagentTag id={f.subagent.id} name={name} still className="font-medium text-link" />
      {from && <span className="shrink-0 whitespace-nowrap">· {from}</span>}
      <span className="flex-1" />
      {f.run.status === 'running' && <StepDots />}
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
function CommandRow({ command: c }: Readonly<{ command: BackgroundCommand }>) {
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
      <span className={cn('min-w-0 truncate', c.description ? 'max-w-[45%] shrink-0 max-sm:max-w-none max-sm:flex-1' : 'flex-1')}>
        <code translate="no" className="font-mono text-code-sm text-body">{c.command}</code>
        <span className="ml-1.5 font-mono text-code-sm text-muted">background</span>
      </span>
      {c.description && <span className="min-w-0 flex-1 truncate text-muted max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta" title={c.description}>{c.description}</span>}
      <Took subagent={{ status, started_at: c.started_at, ended_at: c.ended_at }} className="w-14 text-right" />
      <span aria-hidden="true" className="w-10 shrink-0" />
    </>
  );
  const row = 'flex min-h-7 w-full items-center gap-2 rounded-sm py-0.5 pr-1.5 pl-2 text-left text-caption text-body max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11';
  const label = `Background command ${c.description || c.command}, ${word}`;
  if (!readable) return <div role="group" aria-label={label} className={row}>{body}</div>;
  return (
    <button
      type="button"
      data-index-row=""
      aria-label={`${label}: show its output`}
      className={cn(rowClass, row)}
      onClick={() => actions.output({ id: `shell:${c.id}`, name: 'shell', title: c.command, text: '', markdown: false, shell: { sessionId, taskId: c.id } })}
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
function FusionPhaseRow({ phase: p, onOpen, open = false }: Readonly<{ phase: FusionPhase; onOpen?: (row: HTMLElement) => void; open?: boolean }>) {
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const mark = phaseStatus(p);
  const caption = phaseCaption(p);
  const model = [p.model ? modelName(meta, provider, p.model) : '', p.effort].filter(Boolean).join(' · ');
  const label = `Fusion ${fusionStep(p.kind)}${model ? ` (${model})` : ''}, ${p.status}: ${caption}`;
  const row = cn('flex min-h-7 w-full items-center gap-2 rounded-sm py-0.5 pr-1.5 pl-2 text-left text-caption text-body max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-0 pointer-coarse:min-h-11', !mark && 'text-muted opacity-70');
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">{mark && <SubagentMark status={mark} />}</span>
      <Diamond aria-hidden="true" className="size-3 shrink-0 fill-current text-faint" />
      <span className="min-w-0 max-w-[45%] shrink-0 truncate max-sm:max-w-none max-sm:flex-1">
        <span className="font-medium">{fusionStep(p.kind)}</span>
        {model && <span translate="no" className="ml-1.5 font-mono text-code-sm text-muted">{model}</span>}
      </span>
      <span className={cn('min-w-0 flex-1 truncate max-sm:order-last max-sm:basis-full max-sm:pl-6 max-sm:text-meta', p.status === 'failed' ? 'text-error' : 'text-muted')} title={caption}>{caption}</span>
      {mark ? <Took subagent={{ status: mark, started_at: p.started_at, ended_at: p.ended_at }} className="w-14 text-right" /> : <span className="w-14 shrink-0" />}
      <span className="w-10 shrink-0 text-right text-meta tabular-nums text-muted">{p.tokens ? <Num value={p.tokens} /> : ''}</span>
    </>
  );
  if (!onOpen) return <div role="group" aria-label={label} className={row}>{body}</div>;
  return (
    <button type="button" data-index-row="" aria-label={label} aria-haspopup="dialog" aria-expanded={open} className={cn(rowClass, row, open && 'bg-fill text-ink shadow-highlight-tonal')} onClick={(e) => onOpen(e.currentTarget)}>
      {body}
    </button>
  );
}

/**
 * A Fusion phase's reader (DESIGN.md subagent sheet), beside the list like a subagent's: its state, the
 * phase and model, the route's level and how long, how many tokens and AI units it took; then a
 * reviewer's verdict, feedback and the defect it found, or that a working phase's thinking, messages and
 * steps are the conversation's; "Show in conversation" jumps to its turn (`turn`, the group's key).
 */
function FusionPhaseReader({ fusion, phase: p, turn, row, sheet, open, onClose, onClosed, onBack }: Readonly<{ fusion: Fusion; phase: FusionPhase; turn: string; row: HTMLElement; sheet: HTMLElement | null; open: boolean; onClose: () => void; onClosed: () => void; onBack: () => void }>) {
  const actions = useActions();
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useRef(false);
  if (!actions) return null;
  const status = phaseStatus(p);
  const step = fusionStep(p.kind);
  const name = p.model ? `${step} · ${modelName(meta, provider, p.model)}` : step;
  const units = p.nano_aiu ? `${(p.nano_aiu / 1e9).toFixed(2)} AI units` : '';
  const facts = [status ? STATUS_LABEL[status] : 'Planned', `${fusionLevel(fusion.level)} ${step.toLowerCase()}`, p.effort, p.tokens ? `${formatCount(p.tokens)} tokens` : '', units].filter(Boolean).join(' · ');
  let outcome: ReactNode;
  if (p.status === 'failed') outcome = <p className="text-ui text-error">{p.note || 'Failed.'}</p>;
  else if (!status) outcome = <Note>{phaseCaption(p)}.</Note>;
  else if (!reviews(p)) outcome = <Note>Its thinking, messages and steps are the conversation's.</Note>;
  else if (p.status === 'running') outcome = <p className="text-ui text-body">Reviewing the draft…</p>;
  else outcome = (
    <div className="flex flex-col gap-2 text-ui text-body">
      <p className="font-medium text-ink">{phaseCaption({ ...p, note: undefined })}</p>
      {p.note && <Markdown text={p.note} />}
      {p.defect && <p><span className="font-medium text-ink">Defect: </span>{p.defect}</p>}
    </div>
  );
  const content = (close: ReactNode, lead?: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pr-3 pb-2', lead ? 'pl-2' : 'pl-4')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          {lead}
          <span className="flex size-4 shrink-0 items-center justify-center">{status && <SubagentMark status={status} />}</span>
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">{name}</h2>
          {close}
        </div>
        <p className={cn('flex items-center gap-1 text-caption tabular-nums text-muted', lead ? 'pl-[3.75rem]' : 'pl-6')}>
          {facts}
          {status && p.started_at && <><span aria-hidden="true">·</span><Took subagent={{ status, started_at: p.started_at, ended_at: p.ended_at }} className="text-caption" /></>}
        </p>
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-3 [overflow-wrap:anywhere]">
        {outcome}
        {fusion.hint && <p className="pt-3 text-caption text-muted">{fusion.hint}</p>}
      </div>
      {turn && (
        <div className="flex shrink-0 items-center gap-2 px-4 pb-3">
          <Button size="sm" variant="secondary" onClick={() => { leaving.current = true; actions.jumpToReply(turn); }}>Show in conversation</Button>
        </div>
      )}
    </div>
  );
  return <ListReader label={name} row={row} sheet={sheet} open={open} heading={heading} leaving={leaving} onClose={onClose} onClosed={onClosed} onBack={onBack}>{content}</ListReader>;
}

/** Whether two messages say the same once spacing is ignored. */
function sameText(a: string, b: string): boolean {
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
  const failedNow = set.filter((x) => x.subagent.status === 'failed').map((x) => x.subagent.id).join(',');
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
      <section aria-label={set.length ? 'Subagents at work' : phases.length ? 'Fusion at work' : 'Background commands at work'} className="flex flex-col gap-1">
        {subagents.length > 0 && (
          <div className="flex px-2">
            <SubagentChip subagents={subagents} commands={commands} calls={latest?.calls.length ?? subagents.length} tones={replies.tones} reply={latest?.key} />
          </div>
        )}
        <ul className="flex max-w-2xl flex-col">
          {phases.map((p, i) => (
            <li key={`phase-${p.id || i}`}>
              <FusionPhaseRow phase={p} />
            </li>
          ))}
          {refs.map((f) => (
            <li key={`ref-${f.subagent.id}`}>
              <FollowUpRow f={f} onShow={(x) => x.subagent.parent_tool_call_id && actions?.locate(x.subagent.parent_tool_call_id)} />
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

/** The kinds of row the list holds; a chip shows only one kind, and pressed again all. */
type RowKind = 'all' | 'fusion' | 'subagents' | 'commands';
const KINDS: { key: Exclude<RowKind, 'all'>; label: string }[] = [
  { key: 'fusion', label: 'Fusion' },
  { key: 'subagents', label: 'Subagents' },
  { key: 'commands', label: 'Commands' },
];
const NO_FUSIONS: readonly Fusion[] = [];
/** A Fusion turn's key in the list: its route's ID, else when it routed. */
const fusionKey = (f: Fusion) => f.id ?? f.started_at ?? '';
/** A phase's and a command's state as the status filters and counts read a subagent's; a planned phase has none. */
const phaseState = (p: FusionPhase) => { const status = phaseStatus(p); return status ? [{ status }] : []; };
const commandState = (c: BackgroundCommand) => ({ status: commandRunning(c) ? 'running' as const : (c.status as SubagentStatus) });

const FILTERS: { key: IndexFilter; label: string; tone: string }[] = [
  { key: 'all', label: 'All', tone: 'text-body' },
  { key: 'running', label: 'Running', tone: 'text-accent' },
  { key: 'failed', label: 'Failed', tone: 'text-error' },
  { key: 'done', label: 'Done', tone: 'text-body' },
  { key: 'stopped', label: 'Stopped', tone: 'text-muted' },
];
/** An older message's group shows this many rows before "N more · Show all"; one with a row more shows them all. */
const GROUP_ROWS = 3;
/** A filter chip: a ghost `xs` Button in a capsule; pressed is the ghost's own `aria-pressed` fill. */
const CHIP = 'rounded-full px-2 font-normal tabular-nums pointer-coarse:min-h-11';

/** The Thread's subagents for the status strip: the list, whether older ones wait in the record; undefined outside a Thread. */
export function useSubagentIndex() {
  const subagents = useScope((d) => d.subagents);
  const before = useScope((d) => d.subagentsBefore);
  return subagents ? { subagents, before } : undefined;
}

/**
 * The strip sheet's Subagents tab (DESIGN.md subagent sheet): the list, the index of the Thread's
 * subagents, in the one fixed box. `to` is where it opened. The list: search, status chips, and the
 * subagents grouped by the message that started their reply, newest first, each with its clock and
 * Jump; older messages show three rows, then "N more · Show all"; then the ones not placed and the
 * older ones from the record. Opened from a reply's chip it shows that reply's group alone, until
 * "From <time> ×" lifts the filter. It opens with focus on the first row. A row opens the subagent's
 * reader beside the sheet, or in the list's place where there is no room beside it (SubagentReader); its
 * "Open as conversation" shows it in the Conversation pane.
 */
export function SubagentSheetBody({ to, error, phone }: Readonly<{ to: SheetTo | null; error?: string; phone: boolean }>) {
  const actions = useActions();
  const input = useRef<HTMLInputElement>(null);
  const taskId = useScope((d) => d.task.id);
  const subagents = useScope((d) => d.subagents);
  const before = useScope((d) => d.subagentsBefore);
  const outline = useScope((d) => d.outline);
  const messages = useScope((d) => d.messages);
  const summaries = useScope((d) => d.summaries);
  const tones = useScope((d) => d.replies.tones);
  const turns = useScope((d) => d.replies.turns);
  const follow = useScope((d) => d.follow);
  const interactions = useScope((d) => d.task.interactions);
  const confirming = useScope((d) => d.confirming);
  const provider = useScope((d) => d.task.provider) ?? '';
  const background = useScope((d) => d.background) ?? NO_COMMANDS;
  const live = useScope((d) => d.fusion);
  const api = useApi();
  const { meta } = useApp();
  // Fusion's recorded turns, read again when the live one ends: it is recorded then.
  const [recorded, setRecorded] = useState<readonly Fusion[]>(NO_FUSIONS);
  const liveId = live?.id;
  useEffect(() => {
    if (!taskId) return;
    const stop = new AbortController();
    api.fusionTurns(taskId, stop.signal).then((r) => setRecorded(r.turns), () => {});
    return () => stop.abort();
  }, [api, taskId, liveId]);
  const fusions = useMemo(() => [...recorded.filter((f) => f.id !== liveId), ...(live ? [live] : [])], [recorded, live, liveId]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<IndexFilter>('all');
  const [kind, setKind] = useState<RowKind>('all');
  const [reply, setReply] = useState(to?.reply ?? null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const list = useRef<HTMLDivElement>(null);
  // The row whose reader is open (`row` takes the focus back) and the sheet it opens beside, null when
  // the room left of the sheet is too narrow (or on a phone): then it reads in the list's place. Kept through its exit, then dropped.
  // A Fusion phase's reader names its turn by the route's ID (or start) and its place in the plan.
  const [peek, setPeek] = useState<{ id: string; phase?: { fusion: string; at: number; turn: string }; row: HTMLElement; sheet: HTMLElement | null; open: boolean } | null>(null);
  const beside = useCallback((row: HTMLElement) => {
    const sheet = phone ? null : row.closest<HTMLElement>('[data-popup]');
    return sheet && sheet.getBoundingClientRect().left >= READER_ROOM ? sheet : null;
  }, [phone]);
  const openPeek = useCallback((s: Subagent, row: HTMLElement) => setPeek({ id: s.id, row, sheet: beside(row), open: true }), [beside]);
  const groups = useMemo(() => (outline && messages && subagents ? indexGroups(outline, messages, subagents, follow, { commands: background, fusions }) : []), [outline, messages, subagents, follow, background, fusions]);
  if (!taskId || !subagents || !summaries || !tones || !turns || !actions || !interactions) return null;
  const peeked = peek && !peek.phase ? subagents.find((s) => s.id === peek.id) : undefined;
  const peekedFusion = peek?.phase && fusions.find((f) => fusionKey(f) === peek.phase!.fusion);
  const peekedPhase = peekedFusion?.phases[peek!.phase!.at];
  const inline = !!(peek && (peeked || peekedPhase) && !peek.sheet);
  // Back from the reader in the list's place: the list returns and its row takes the focus.
  const back = () => {
    const row = peek?.row;
    flushSync(() => setPeek(null));
    row?.focus();
  };
  const pool = reply === null ? groups : groups.filter((g) => g.key === reply);
  const all = pool.flatMap((g) => g.subagents);
  const hit = (s: Subagent) => !query || matches(s, rowSummary(summaries, s, interactions), query);
  const q = query.trim().toLowerCase();
  const says = (...parts: (string | undefined)[]) => !q || parts.join(' ').toLowerCase().includes(q);
  // The chips and the groups count what the search finds.
  const found = new Set(all.filter(hit));
  const foundPhases = new Set(pool.flatMap((g) => g.fusions.flatMap((f) => f.phases)).filter((p) => says(fusionStep(p.kind), p.model && modelName(meta, provider, p.model), p.effort, phaseCaption(p))));
  const foundCommands = new Set(pool.flatMap((g) => g.commands).filter((x) => says(x.command, x.description)));
  const kinds: Record<RowKind, number> = { all: found.size + foundPhases.size + foundCommands.size, fusion: foundPhases.size, subagents: found.size, commands: foundCommands.size };
  // Kind chips only where the list holds more than one kind.
  const mixed = [kinds.fusion, kinds.subagents, kinds.commands].filter(Boolean).length > 1;
  const showsKind = (k: RowKind) => kind === 'all' || kind === k;
  const c = countSubagents([...(showsKind('subagents') ? found : []), ...(showsKind('fusion') ? [...foundPhases].flatMap(phaseState) : []), ...(showsKind('commands') ? [...foundCommands].map(commandState) : [])]);
  const planned = showsKind('fusion') ? [...foundPhases].filter((p) => !phaseStatus(p)).length : 0;
  const counts: Record<IndexFilter, number> = { all: c.total + planned, running: c.running, failed: c.failed, done: c.done, stopped: c.stopped };
  const shown = pool
    .flatMap((g) => {
      const matched = showsKind('subagents') ? g.subagents.filter((s) => inFilter(s, filter) && found.has(s)) : [];
      // Each under the one that spawned it, running first, as in the conversation.
      const rows = families(matched).flatMap((f) => f.rows);
      const refs = showsKind('subagents') ? g.refs.filter((f) => inFilter(f.subagent, filter) && hit(f.subagent)) : [];
      const phases = showsKind('fusion') ? g.fusions.flatMap((f) => f.phases.flatMap((p, at) => (foundPhases.has(p) && (filter === 'all' || phaseState(p).some((x) => inFilter(x, filter))) ? [{ fusion: f, phase: p, at }] : []))) : [];
      const cmds = showsKind('commands') ? g.commands.filter((x) => foundCommands.has(x) && inFilter(commandState(x), filter)) : [];
      return rows.length || refs.length || phases.length || cmds.length ? [{ ...g, matched, rows, refs, phases, cmds }] : [];
    })
    // Caps defer: the newest message shown (after the search and filters) shows all its rows, older ones three until "Show all".
    .map((g, at) => ({ ...g, cap: reply !== null || at === 0 || g.rows.length <= GROUP_ROWS + 1 || expanded.has(g.key) ? g.rows.length : GROUP_ROWS }));
  const from = reply === null ? undefined : groups.find((g) => g.key === reply);
  // A reference row shows the subagent's own row in its first reply's group, lifting what hides it there, and flashes it.
  const showOriginal = (f: FollowUp) => {
    const home = groups.find((g) => g.subagents.includes(f.subagent));
    if (!home) return;
    flushSync(() => {
      if (reply !== null && reply !== home.key) setReply(null);
      setExpanded((e) => new Set([...e, home.key]));
    });
    const view = list.current;
    const row = view?.querySelector<HTMLElement>(`[data-subagent-row="${CSS.escape(f.subagent.id)}"]`);
    if (!view || !row) return;
    view.scrollTo({ top: view.scrollTop + row.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight / 4 });
    row.classList.add('animate-flash');
    window.setTimeout(() => row.classList.remove('animate-flash'), 1400);
    row.querySelector<HTMLElement>('[data-subagent-toggle]')?.focus({ preventScroll: true });
  };
  // ArrowDown from the search box enters the rows; the arrows move between them, ArrowUp from the first goes back.
  const rowButtons = () => [...(list.current?.querySelectorAll<HTMLElement>('[data-index-row]') ?? [])];
  const onArrow = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = rowButtons();
    const at = rows.indexOf(e.target as HTMLElement);
    if (e.target === input.current) {
      if (e.key !== 'ArrowDown' || !rows.length) return;
      rows[0].focus();
    } else if (at < 0) return;
    else if (e.key === 'ArrowDown') rows[Math.min(at + 1, rows.length - 1)].focus();
    else if (at === 0) input.current?.focus();
    else rows[at - 1].focus();
    e.preventDefault();
  };
  return (
    <>
      <div hidden={inline} className="flex min-h-0 flex-1 animate-fade-in flex-col gap-1.5 px-3 pt-0.5">
        {error && (
          <Note tone="warn" role="alert">
            {error}
          </Note>
        )}
        <Input ref={input} size="md" type="search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onArrow} aria-label="Search agents and commands" placeholder={mixed || !all.length ? `Search ${kinds.all} ${kinds.all === 1 ? 'item' : 'items'}` : `Search ${subagentNoun(all.length)}`} />
        <div role="group" aria-label="Show by status" className="flex flex-wrap items-center gap-1">
          {FILTERS.filter((f) => f.key === 'all' || f.key === filter || counts[f.key]).map((f) => (
            <Button key={f.key} variant="ghost" size="xs" aria-pressed={filter === f.key} className={cn(CHIP, filter !== f.key && (counts[f.key] ? f.tone : 'text-muted'))} onClick={() => setFilter(f.key)}>
              {f.label} {counts[f.key]}
            </Button>
          ))}
          {mixed && (
            <span role="group" aria-label="Show by kind" className="contents">
              <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-hairline" />
              {KINDS.filter((k) => kinds[k.key]).map((k) => (
                <Button key={k.key} variant="ghost" size="xs" aria-pressed={kind === k.key} className={CHIP} onClick={() => setKind(kind === k.key ? 'all' : k.key)}>
                  {k.label} {kinds[k.key]}
                </Button>
              ))}
            </span>
          )}
          {reply !== null && (
            <>
              <span className="flex-1" />
              <Button variant="secondary" size="xs" title="Show every message's subagents" className={cn(CHIP, 'gap-1 text-body [&_svg]:size-3')} onClick={() => setReply(null)}>
                From {from?.time ? clock(from.time) : 'this reply'}
                <X aria-hidden="true" className="text-muted" />
                <span className="sr-only">, show every message's subagents</span>
              </Button>
            </>
          )}
        </div>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Arrow keys move between the row buttons inside. */}
        <div ref={list} onKeyDown={onArrow} className="-mx-1.5 min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-1.5 pb-2">
          {shown.map((g) => {
            const title = indexTitle(g.key, g.text);
            return (
              <section key={g.key} aria-label={title} className="flex flex-col py-0.5">
                <div className="flex h-8 items-center gap-2 px-2">
                  {turns.has(g.key) && <span className="shrink-0 text-eyebrow whitespace-nowrap text-muted uppercase">Turn {turns.get(g.key)}</span>}
                  <span className="min-w-0 truncate text-ui text-ink" title={g.text || undefined}>{title}</span>
                  {g.time && <span className="shrink-0 text-meta tabular-nums text-muted">{clock(g.time)}</span>}
                  <span className="flex-1" />
                  {/* "48 · 2 failed · 15 running": what still needs a look, so the message keeps the room. */}
                  {g.matched.length + g.phases.length + g.cmds.length > 0 && (
                    <span className="shrink-0 text-meta whitespace-nowrap tabular-nums text-muted">
                      <Counts c={{ ...countSubagents([...g.matched, ...g.phases.flatMap((x) => phaseState(x.phase)), ...g.cmds.map(commandState)]), done: 0, stopped: 0 }} lead={`${g.matched.length + g.phases.length + g.cmds.length}`} />
                    </span>
                  )}
                  {g.key && (
                    <Button variant="link" aria-label={`Jump to the subagents of ${title}`} onClick={() => actions.jumpToReply(g.key)}>
                      Jump
                    </Button>
                  )}
                </div>
                <ul className="flex flex-col">
                  {g.phases.map(({ fusion: f, phase: p, at }) => {
                    const key = fusionKey(f);
                    const open = peek?.open === true && peek.phase?.fusion === key && peek.phase.at === at;
                    return (
                      <li key={`phase-${key}-${at}`}>
                        <FusionPhaseRow phase={p} open={open} onOpen={(row) => setPeek({ id: '', phase: { fusion: key, at, turn: g.key }, row, sheet: beside(row), open: true })} />
                      </li>
                    );
                  })}
                  {g.refs.map((f) => (
                    <li key={`ref-${f.subagent.id}`}>
                      <FollowUpRow f={f} onShow={showOriginal} />
                    </li>
                  ))}
                  {g.rows.slice(0, g.cap).map(({ subagent: s, depth }) => (
                    <li key={s.id}>
                      <SubagentRow subagent={s} tone={tones.get(s.id)} depth={depth} onOpen={openPeek} open={peek?.open === true && peek.id === s.id} />
                    </li>
                  ))}
                  {g.cmds.map((x) => (
                    <li key={`command-${x.id}`}>
                      <CommandRow command={x} />
                    </li>
                  ))}
                  {g.cap < g.rows.length && (
                    <li>
                      <button type="button" className={cn(rowClass, 'h-7 gap-1.5 py-0 pr-0 pl-8 text-caption text-muted pointer-coarse:min-h-11')} onClick={() => setExpanded((e) => new Set([...e, g.key]))}>
                        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
                        {g.rows.length - g.cap} more · <span className="text-accent">Show all {g.rows.length}</span>
                      </button>
                    </li>
                  )}
                </ul>
              </section>
            );
          })}
          {!shown.length && <p className="px-2 py-2 text-caption text-muted">{query ? `Nothing matches “${query}”.` : 'Nothing in this state.'}</p>}
          {/* Older pages join no reply here, so a reply's list would drop them: only the whole list reads them. */}
          {before && reply === null && <OlderSubagents key={`${taskId}:${before}`} sessionId={taskId} before={before} />}
        </div>
      </div>
      {peek && peeked && <SubagentReader subagent={peeked} row={peek.row} sheet={peek.sheet} open={peek.open} onClose={() => !confirming && setPeek((p) => p && { ...p, open: false })} onClosed={() => setPeek(null)} onBack={back} />}
      {peek && peekedFusion && peekedPhase && <FusionPhaseReader fusion={peekedFusion} phase={peekedPhase} turn={peek.phase!.turn} row={peek.row} sheet={peek.sheet} open={peek.open} onClose={() => setPeek((p) => p && { ...p, open: false })} onClosed={() => setPeek(null)} onBack={back} />}
      {!phone && !inline && (
        <PanelFoot>
          <span className="flex items-center gap-1.5"><Key>Esc</Key>close</span>
          <span className="flex items-center gap-1.5"><Key>↑</Key><Key>↓</Key>move</span>
          <span className="flex items-center gap-1.5"><Key>↵</Key>open</span>
          {shown.some((g) => g.matched.some((s) => s.label)) && <span className="ml-auto">Names from each prompt, Utility model</span>}
        </PanelFoot>
      )}
    </>
  );
}

const NO_CALL: Item = { id: '', kind: 'tool', time: '' };
/** The room a reader needs left of the sheet: its 440px, its 10px offset and the 12px collision padding. */
const READER_ROOM = 440 + 22;

/**
 * A subagent's quick read (DESIGN.md subagent sheet): its state, type, time and tokens, then what it
 * is doing or waits on, its result or its error, whole. "Open as conversation" shows its transcript
 * in the Conversation pane; Stop while it runs. With `sheet` it is an anchored reader left of the
 * sheet, level with its row, over the sheet's own dim; Esc, the close button or a press outside close
 * it. Without, it takes the list's place in the sheet behind a Back control (`onBack`), which Esc also
 * presses. Either way the focus goes to its heading and back to the row.
 */
function SubagentReader({ subagent: s, row, sheet, open, onClose, onClosed, onBack }: Readonly<{ subagent: Subagent; row: HTMLElement; sheet: HTMLElement | null; open: boolean; onClose: () => void; onClosed: () => void; onBack: () => void }>) {
  const actions = useActions();
  const task = useScope((d) => d.task);
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  const call = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? ''));
  const stopping = useScope((d) => d.stops[s.id]) ?? NOT_STOPPING;
  const heading = useRef<HTMLHeadingElement>(null);
  // Opening the conversation hands the focus to its transcript, not back to the row.
  const leaving = useRef(false);
  const finished = s.status === 'completed' || s.status === 'idle';
  // A background launch's call only acknowledges the launch, so its body is not read.
  const reads = open && finished && !s.background && !!call;
  const { item, body, attach, retry } = useItemBody(call ?? NO_CALL, reads);
  if (!actions || !task) return null;
  const name = subagentName(s);
  const result = (reads && item?.tool?.output) || s.result_summary || (finished ? caption : '');
  let outcome: ReactNode;
  if (s.status === 'failed') outcome = <p className="text-ui text-error">{s.error || 'Failed.'}</p>;
  else if (s.status === 'cancelled') outcome = <Note>{s.error || 'Stopped before it finished.'}</Note>;
  else if (s.status === 'running') outcome = <p className={cn('text-ui', needsYou(caption) ? 'text-warning' : 'text-body')}>{caption || 'Working…'}</p>;
  else if (result) outcome = <div className="text-ui text-body"><Markdown text={result} /></div>;
  else outcome = <Note>No result recorded.</Note>;
  const facts = [needsYou(caption) ? caption.split(':')[0] : STATUS_LABEL[s.status], s.type, s.tokens ? `${formatCount(s.tokens)} tokens` : ''].filter(Boolean).join(' · ');
  const content = (close: ReactNode, lead?: ReactNode) => (
        <div className="flex min-h-0 flex-1 flex-col">
          <PanelHead className={cn('gap-1 pt-2 pr-3 pb-2', lead ? 'pl-2' : 'pl-4')}>
            <div className="flex min-h-7 min-w-0 items-center gap-2">
              {lead}
              <span className="flex size-4 shrink-0 items-center justify-center"><SubagentMark status={s.status} /></span>
              <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">{name}</h2>
              {close}
            </div>
            <p className={cn('flex items-center gap-1 text-caption tabular-nums text-muted', lead ? 'pl-[3.75rem]' : 'pl-6')}>
              {facts}
              {s.started_at && <><span aria-hidden="true">·</span><Took subagent={s} className="text-caption" /></>}
            </p>
          </PanelHead>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-3 [overflow-wrap:anywhere]">
            {outcome}
            {reads && body && <div ref={attach}><BodyNotice body={body} retry={retry} /></div>}
          </div>
          <div className="flex shrink-0 items-center gap-2 px-4 pb-3">
            <Button size="sm" variant="secondary" onClick={() => { leaving.current = true; actions.show(s.id); }}>Open as conversation</Button>
            <span className="flex-1" />
            <StopSubagent session={task} subagent={s} stopping={stopping} onStop={() => actions.stop(s)} />
          </div>
        </div>
  );
  return <ListReader label={name} row={row} sheet={sheet} open={open} heading={heading} leaving={leaving} onClose={onClose} onClosed={onClosed} onBack={onBack}>{content}</ListReader>;
}

/**
 * Where a row of the sheet's list reads (SubagentReader, FusionPhaseReader): beside the sheet, level with
 * the row and flush with the sheet's left edge, never over the list; with no `sheet` (no room beside it, or
 * a phone) in the list's place, with a way back to the list that Esc presses from anywhere inside.
 */
function ListReader({ label, row, sheet, open, heading, leaving, onClose, onClosed, onBack, children }: Readonly<{
  label: string;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  /** Set when a press leaves for the conversation: the focus goes there, not back to the row. */
  leaving: RefObject<boolean>;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
  children: (close: ReactNode, lead?: ReactNode) => ReactNode;
}>) {
  const id = useId();
  useLayoutEffect(() => {
    if (!sheet) heading.current?.focus();
  }, [sheet, heading]);
  if (!sheet) {
    const backButton = (
      <Button size="icon-sm" aria-label="Back to the list" className="shrink-0 text-muted" onClick={onBack}>
        <ArrowLeft />
      </Button>
    );
    return (
      // In the sheet, Esc goes back to the list rather than closing the sheet.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Esc presses Back from anywhere inside.
      <section aria-label={label} className="flex min-h-0 flex-1 animate-fade-in flex-col" onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        onBack();
      }}>
        {children(null, backButton)}
      </section>
    );
  }
  const anchor = {
    getBoundingClientRect: () => {
      const edge = sheet.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      return DOMRect.fromRect({ x: edge.left, y: at.top, width: edge.width, height: at.height });
    },
  };
  return (
    <AnchoredReader id={id} open={open} sheet={false} anchor={anchor} side="left" label={label} className="w-[440px]" backdrop={false} initialFocus={heading} finalFocus={() => (leaving.current || !row.isConnected ? false : row)} onClose={onClose} onClosed={onClosed}>
      {(close) => children(close)}
    </AnchoredReader>
  );
}

/** A group's title in the list: the message quoted (its turn number stands before it). */
function indexTitle(key: string, text: string): string {
  if (!key) return 'Earlier in the conversation';
  if (key === 'start') return 'Before the first message';
  return text ? `“${text}”` : 'An earlier message';
}

/** Subagents only Copilot's record still lists: read a page at a time, only when asked, and merged into the groups above. */
function OlderSubagents({ sessionId, before }: Readonly<{ sessionId: string; before: string }>) {
  const api = useApi();
  const { dispatch } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    setBusy(true);
    setError(null);
    try {
      const page = await api.olderSubagents(sessionId, before);
      dispatch({ type: 'subagents_older', sessionId, before, page });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-1 px-2 pt-1">
      <Button size="sm" loading={busy} onClick={() => void load()}>Show older subagents</Button>
      {error && <Note tone="error" role="alert">Could not load older subagents: {error}</Note>}
    </div>
  );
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
  // A running one follows its output; a finished one opens at the top of what is held.
  const atBottom = useRef(live);
  const [attempt, setAttempt] = useState(0);
  const detail = useDetailAgent(subagent.id, open);
  const transcript = detail.compact ? detail.agent : legacyTranscript;
  const finished = subagent.status === 'completed' || subagent.status === 'idle';
  // One another subagent spawned has its call in that subagent's transcript.
  const parentItem: Item = parent ?? { id: subagent.parent_tool_call_id ?? '', agent_id: subagent.parent_agent_id, kind: 'tool', time: '', compact: { has_text: false, has_reasoning: false } };
  // A background launch's call only acknowledges the launch, so its body is not read.
  const readsParent = open && !!subagent.parent_tool_call_id && finished && !subagent.background;
  const { item: parentFullItem, body: parentBody, attach: parentAttach, retry: parentRetry } = useItemBody(parentItem, readsParent);
  const pageRead = useRef<{ token: number; controller: AbortController } | null>(null);
  const pageToken = useRef(0);
  const retryAfter = useRef(0);
  const [windowReset, setWindowReset] = useState(0);
  useEffect(() => () => { pageRead.current?.controller.abort(); pageRead.current = null; }, [sessionId, subagent.id, open, detail.agent?.seq]);

  useEffect(() => {
    if (detail.compact || !open) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    dispatch({ type: 'agent_loading', sessionId, agentId: subagent.id });
    api
      .subagent(sessionId, subagent.id, controller.signal)
      .then((d) => !cancelled && dispatch({ type: 'agent_loaded', sessionId, agentId: subagent.id, ...d }))
      .catch((e: unknown) => !cancelled && dispatch({ type: 'agent_failed', sessionId, agentId: subagent.id, error: describeError(e) }));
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
  if (subagent.background) result = finished && !detail.agent?.after ? [...items].reverse().find((item) => item.kind === 'assistant' && item.text?.trim())?.text : undefined;
  // Read as a conversation: what it was asked (its first message, once the window reaches the start),
  // its work, then the result. Its last message is the result when it says the same (always, for a
  // background launch), so it is drawn once, under Result.
  const atStart = !detail.agent?.before;
  const prompt = atStart && items[0]?.kind === 'user' ? items[0] : undefined;
  const last = finished && !detail.agent?.after ? [...items].reverse().find((item) => item.kind === 'assistant' && item.text?.trim()) : undefined;
  const lastIsResult = !!last && !!result && (subagent.background || sameText(result, last.text ?? ''));
  const work = useMemo(() => items.filter((item) => !(lastIsResult && item === last)), [items, lastIsResult, last]);
  useFileHintItems(subagent.id, items, open);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom.current && !detail.agent?.after) el.scrollTop = el.scrollHeight;
  }, [items, detail.agent?.after]);

  function loadOlder(direction: 'older' | 'newer' = 'older') {
    const agent = detail.agent, store = detail.store;
    const before = direction === 'older' ? agent?.before : agent?.after;
    if (Date.now() < retryAfter.current || !detail.compact || !open || !agent || !before || agent.loading || agent.page || pageRead.current || !store) return;
    const controller = new AbortController(), token = ++pageToken.current;
    pageRead.current = { token, controller };
    store.action({ type: 'page_start', agentId: subagent.id, before, token, direction });
    const timer = window.setTimeout(() => {
      if (pageRead.current?.token !== token) return;
      retryAfter.current = Date.now() + 1000;
      store.action({ type: 'page_failed', agentId: subagent.id, token, error: 'Loading earlier messages timed out. Scroll up to retry.' });
      controller.abort();
    }, 10000);
    void historyPage(api.cacheKey(sessionId), subagent.id, before, direction, store.value.epoch, () => api.subagentHistory(sessionId, subagent.id, before, controller.signal, direction)).then(page => {
      if (controller.signal.aborted || pageRead.current?.token !== token || store.value.agent?.page?.token !== token) return;
      atBottom.current = false;
      store.action({ type: 'page_done', agentId: subagent.id, before, token, page });
    }).catch(error => {
      if (pageRead.current?.token === token && !controller.signal.aborted) { retryAfter.current = Date.now() + 1000; store.action({ type: 'page_failed', agentId: subagent.id, token, error: describeError(error) }); }
    }).finally(() => { window.clearTimeout(timer); if (pageRead.current?.token === token) pageRead.current = null; });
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
    const start = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? 0; touching.current = true; userAt.current = performance.now(); };
    const end = (event: TouchEvent) => { touching.current = event.touches.length > 0; };
    const move = (event: TouchEvent) => {
      userAt.current = performance.now();
      const y = event.touches[0]?.clientY ?? touchY;
      if (y > touchY && nearEdge(el, 'older')) loadOnDemand();
      if (y < touchY && nearEdge(el, 'newer')) loadOnDemand('newer');
      touchY = y;
    };
    el.addEventListener('keydown', key); el.addEventListener('touchstart', start, { passive: true }); el.addEventListener('touchmove', move, { passive: true }); el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    return () => { el.removeEventListener('keydown', key); el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end); };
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
    if (transcript.error || detail.agent?.pageError || touching.current || userAt.current > seekStart.current) return setSeeking(null);
    const more = detail.compact && open;
    const before = more && detail.agent?.before, after = more && detail.agent?.after;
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
    const row = id ? (el.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(id)}"], #${CSS.escape(`item-${id}`)}`) ?? [...el.querySelectorAll<HTMLElement>('[data-history-items]')].find((node) => (JSON.parse(node.dataset.historyItems ?? '[]') as string[]).includes(id))) : undefined;
    if (!row) return setLost(true);
    atBottom.current = false;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
  });
  useEffect(() => {
    if (seeking === null) return;
    const frame = requestAnimationFrame(seekNow);
    return () => cancelAnimationFrame(frame);
  }, [seeking, items, transcript?.loading, transcript?.error, detail.agent?.page, detail.agent?.pageError]);

  const visibleInteractions = detail.compact ? windowInteractions(items, interactions, 0, !!detail.agent?.before, !!detail.agent?.after) : interactions;
  function latest() {
    pageRead.current?.controller.abort(); pageRead.current = null;
    flushSync(() => { detail.store?.action({ type: 'latest', agentId: subagent.id }); setWindowReset(value => value + 1); });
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
        <Button size="sm" variant="secondary" onClick={() => { if (detail.compact) detail.retry?.(); else setAttempt((n) => n + 1); }}>
          Retry
        </Button>
      </Note>
    );
  } else {
    body = (
      <>
        <HistoryAnchor scroller={scroller} firstItem={items[0]?.id ?? ''} lastItem={items.at(-1)?.id} itemIds={detail.compact ? items.map(item => item.id) : undefined} knownIds={detail.agent?.index?.map(item => item.id)} resetKey={`${detail.store?.value.epoch}:${windowReset}`} className="flex flex-col gap-4">
          <AgentItems sessionId={sessionId} provider={provider} workdir={workdir} agentId={subagent.id} items={work} identityItems={detail.agent?.index} historyItemSeq={detail.agent?.itemSeq} interactions={visibleInteractions} live={live && !detail.agent?.after} />
        </HistoryAnchor>
        {items.length === 0 && <Note>Nothing recorded yet.</Note>}
      </>
    );
  }

  // Result: what went back, or how it ended without one; a failure's error is said here once, under Error.
  let outcome: ReactNode = null;
  if (subagent.status === 'failed') outcome = <p className="text-ui text-error">{subagent.error || 'Failed.'}</p>;
  else if (subagent.status === 'cancelled') outcome = <Note>{subagent.error || 'Stopped before it finished.'}</Note>;
  else if (result) outcome = <div className="text-ui text-body"><Markdown text={result} /></div>;
  // The notice belongs to a body on its way: a call never read (a background launch, a run not finished) has none.
  const parentNotice = detail.compact && readsParent && parentBody && <div ref={parentAttach}><BodyNotice body={parentBody} retry={parentRetry} /></div>;
  const ended = clock(subagent.ended_at);

  return (
    // Sideways it never scrolls: wide content scrolls in its own box; a touch hit area at the edge must not widen it.
    // Its foot clears the dock's 40px overlap and the switcher floating above it.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The transcript scroll region accepts keyboard paging at both boundaries.
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-4 pb-28 [overflow-wrap:anywhere] sm:px-4 md:px-6 pointer-coarse:pb-32" ref={scroller} onScroll={onScroll} role="region" aria-label={`Transcript of ${name}`} tabIndex={0} aria-busy={(!transcript || transcript.loading) && items.length === 0 ? true : undefined} onWheelCapture={event => {
      if (event.ctrlKey) return;
      userAt.current = performance.now();
      if (event.deltaY < 0 && nearEdge(event.currentTarget, 'older')) loadOlder();
      if (event.deltaY > 0 && nearEdge(event.currentTarget, 'newer')) loadOlder('newer');
    }}>
      {detail.agent?.page && <Note role="status"><Spinner /> Loading {detail.agent.page.direction === 'newer' ? 'newer' : 'earlier'} messages…</Note>}
      {detail.agent?.after && <Button className="sticky top-0 z-10 self-center" size="sm" variant="secondary" onClick={latest}>Jump to latest</Button>}
      {detail.agent?.pageError && <Note tone="error">{detail.agent.pageError}</Note>}
      {lost && <Note role="status">That run is not in the retained transcript.</Note>}
      {prompt && <p className="-mb-4 self-end text-caption text-muted">Asked by {spawner}{clock(prompt.time) && ` · ${clock(prompt.time)}`}</p>}
      {body}
      {live && !detail.agent?.after && <p className="text-caption text-accent">Working · follows its end</p>}
      {(outcome || parentNotice) && (
        <PanelSection label={subagent.status === 'failed' ? 'Error' : 'Result'} icon={<CornerUpLeft aria-hidden="true" className="size-3.5 text-muted" />} meta={subagent.status === 'cancelled' ? ended : [`${subagent.status === 'failed' ? 'to' : 'returned to'} ${spawner}`, ended].filter(Boolean).join(' · ')} action={result && <CopyText text={result} label="Copy result" />} className="rounded-md bg-tint-well px-4 pt-2 pb-3">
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
        {copied ? <Check /> : <Copy />}
      </Button>
    </Tip>
  );
}

/** Cancellation requests never invent a terminal status; the provider's SSE owns it. */
export function StopSubagent({ session, subagent, stopping, onStop }: Readonly<{ session: TaskInfo; subagent: Subagent; stopping: StopState; onStop: () => void }>) {
  const { busy, requested, error } = stopping;
  if (subagent.status !== 'running') return null;
  return (
    <Tip label={error ?? (requested ? 'Stop requested' : 'Stop this subagent')}>
      <Button size="sm" variant="secondary" aria-label={`Stop subagent ${subagent.name}`} loading={busy} disabled={requested || readOnly(session)} onClick={onStop}>
        <Square className="!size-3" fill="currentColor" />
        {requested ? 'Requested' : 'Stop'}
      </Button>
    </Tip>
  );
}
