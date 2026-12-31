import type { Interaction, Item, Subagent, TurnTiming } from '../../api';
import { plural } from '../plural.ts';
import { isRealUserTurn, openCall } from '../turnState.ts';
import { askedOn, awaitsUser, isWork, todoSql, type Entry } from './interactions.ts';
import {
  BUDGET_STOPPED,
  CHANGE_TOOLS,
  changePaths,
  firstErrorLine,
  isSubagentCall,
  mainArgument,
  stepResult,
  toolKind,
  toolLabel,
} from './tools.ts';
import { questionOf, type AskedQuestion } from './asked.ts';
import { isUamCall } from './uamCalls.ts';

/** "12s", "1m 4s" or "<1s" between two ISO timestamps; null when they are not in order. */
export function duration(from: string, to: string): string | null {
  return formatMs(new Date(to).getTime() - new Date(from).getTime());
}

/** How long a tool call or thought took, from its recorded start and end; null while it runs or when unrecorded. */
export function itemTook(item: Item): string | null {
  return item.ended_at ? duration(item.time, item.ended_at) : null;
}

/** From one moment to another, in milliseconds since 1970. */
export type Span = readonly [from: number, to: number];

/**
 * When requests waited: from each request to its decision, in order. Waits at the same time are one span, and one that
 * still waits for the owner goes on to `now`.
 */
export function waitSpans(interactions: readonly Interaction[] | undefined, now = Number.NaN): Span[] {
  const spans = (interactions ?? [])
    .map((ix): Span => {
      const to = ix.state === 'pending' ? (awaitsUser(ix) ? now : Number.NaN) : Date.parse(ix.decided_at ?? '');
      return [Date.parse(ix.time), to];
    })
    .filter(([from, to]) => to > from)
    .sort(([a], [b]) => a - b);
  return spans.reduce<Span[]>((all, [from, to]) => {
    const last = all.at(-1);
    if (last && from <= last[1]) all[all.length - 1] = [last[0], Math.max(last[1], to)];
    else all.push([from, to]);
    return all;
  }, []);
}
/** The parts of spans that lie between two moments. */
export const spansWithin = (spans: readonly Span[], start: number, end: number): Span[] =>
  spans.map(([from, to]): Span => [Math.max(from, start), Math.min(to, end)]).filter(([from, to]) => to > from);
export const spansMs = (spans: readonly Span[]): number => spans.reduce((ms, [from, to]) => ms + to - from, 0);

/**
 * A call's time on its row: "waited 36s for you · <1s" when its requests waited for the owner a second or more, so
 * the wait is not taken for the call's own work; else what `itemTook` says. Null while it runs or when unrecorded.
 */
export function callTook(item: Item, approvals: readonly Interaction[] | undefined): string | null {
  if (!item.ended_at) return null;
  const [start, end] = [Date.parse(item.time), Date.parse(item.ended_at)];
  const waited = spansMs(spansWithin(waitSpans(approvals), start, end));
  if (!(waited >= 1000)) return itemTook(item);
  return `waited ${formatMs(waited)} for you · ${formatMs(end - start - waited)}`;
}

/** A span in milliseconds as "12s", "1m 4s", "1h 15m" or "<1s"; null when it is not a span. */
export function formatMs(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return '<1s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** A run's tone: a failure first, then a call waiting for the user, else quiet. */
function activityTone(failed: number, waiting: boolean): 'muted' | 'error' | 'attention' {
  if (failed) return 'error';
  return waiting ? 'attention' : 'muted';
}

/** The current turn includes every segment across steer messages. */
export function foregroundItems(items: Item[]): Item[] {
  for (let i = items.length - 1; i >= 0; i--) {
    if (isRealUserTurn(items[i])) return items.slice(i);
  }
  return items;
}

/** Link the recorded interval to the ordinary user message that began its turn. */
export function timingForTurn(timings: TurnTiming[], userItemId: string | undefined): TurnTiming | undefined {
  if (!userItemId) return undefined;
  for (let i = timings.length - 1; i >= 0; i--) if (timings[i].user_item_id === userItemId) return timings[i];
  return undefined;
}

/** A wake, pipeline delivery or peer starts its own turn, even before its prompt arrives. */
export const followUp = (t: TurnTiming) => !t.user_item_id && !t.woke && !t.ci && !t.peer && !t.uam_prompt;

/**
 * A stopped clock requires both observed boundaries and a terminal outcome. It rounds like the
 * turn's steps (formatMs), so a thought never reads longer than the turn that holds it.
 */
export function completedDuration(timing: TurnTiming | undefined): string | null {
  const ms = workedMs(timing);
  return ms === undefined ? null : formatMs(ms);
}
/** How long the agent worked in it, in milliseconds. */
export function workedMs(timing: TurnTiming | undefined): number | undefined {
  if (!timing?.ended_at || !['completed', 'cancelled', 'failed'].includes(timing.state)) return undefined;
  const end = Date.parse(timing.paused_at || timing.ended_at);
  const ms = end - (timing.paused_ms ?? 0) - Date.parse(timing.started_at);
  return ms >= 0 ? ms : undefined;
}

/** Recorded manual waits never count as foreground work, including after reload. */
export function turnElapsed(timing: TurnTiming | undefined, now: number): string | null {
  if (!timing || timing.state === 'unknown') return null;
  const end = timing.paused_at ? Date.parse(timing.paused_at) : now;
  return elapsedSince(timing.started_at, end - (timing.paused_ms ?? 0));
}

/** A recorded empty reply still has a duration when the next ordinary prompt arrives. */
export function showTurnEnd(
  timing: TurnTiming | undefined,
  { hasContent, last, live }: { hasContent: boolean; last: boolean; live: boolean },
): boolean {
  return (!last || !live) && (hasContent || completedDuration(timing) !== null);
}

/** Never use session.updated_at as turn time: it also changes for unrelated updates. */
export function elapsedSince(start: string | undefined, now: number): string | null {
  if (!start) return null;
  const ms = now - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return '<1s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

// ---------------------------------------------------------------------------------------
// The compact activity model (DESIGN.md Transcript, "Turn line"): one line per turn instead
// of one activity row per run of work. How a turn's thoughts and tool calls are counted for
// its head row, which entries still stand in the answer (promotion) and the current step for
// the live foot line.

export interface ActivityContext {
  /** The provider still holds the turn: an open call may still report. */
  live: boolean;
  /** The item still receiving deltas, if any. */
  streamingId?: string;
  /** Requests by the tool item they sit on. */
  approvals?: Map<string, Interaction[]>;
  /** The Task's scratch plan file (`scratchPlan`): editing it changes no file of the Task. */
  scratch?: (path: string) => boolean;
  /** What stands only in the turn's details: short remarks of the agent, and news of UAM and of other agents. */
  notes?: ReadonlySet<Item>;
  /** A subagent's own transcript, whose running UAM tool has a row. */
  agent?: boolean;
  /** A task call can fail before a subagent is created. Only a known agent has its own row. */
  subagentOf?: (item: Item) => Subagent | undefined;
  liveSince?: number;
}

/** Whether a changed path is exactly the provider's scratch plan file: a relative path is in `workdir`, as the service compares it. */
export function scratchPlan(planPath: string | undefined, workdir: string): ((path: string) => boolean) | undefined {
  if (!planPath) return undefined;
  const clean = (path: string) =>
    path
      .split('/')
      .filter((part, i) => part !== '.' && (part !== '' || i === 0))
      .join('/');
  return (path) => clean(path.startsWith('/') ? path : `${workdir}/${path}`) === clean(planPath);
}

/** A background continuation must not restart calls left unfinished by its earlier turn. */
export function itemLive(item: Item, ctx: Pick<ActivityContext, 'live' | 'liveSince'>): boolean {
  return ctx.live && (ctx.liveSince === undefined || !(Date.parse(item.time) < ctx.liveSince));
}

export interface SummaryPart {
  /** "5 thoughts (42s)", "3 commands", "2 files read", "1 failed"… */
  text: string;
  /** `error` for the failures; the rest stay `muted`. */
  tone: 'muted' | 'error';
  /** The files-changed count, which the turn card's change chip states instead when it shows. */
  kind?: 'changed';
  /** The failures: what the last failed call said broke (`firstErrorLine`), when its output is here. */
  reason?: string;
}

export interface TurnSummary {
  /** The counts in order; empty when the turn folded nothing. */
  parts: SummaryPart[];
  /** The parts joined by " · ". */
  label: string;
  /** `error` when a call failed; `attention` while a call waits for the user's permission or answer. */
  tone: 'muted' | 'error' | 'attention';
  /** How many entries the line stands for. */
  count: number;
}

/**
 * The turn line's counts (DESIGN.md turn line), counts only (the durations are on the steps): finished thoughts, then
 * what the tools did by kind (commands, files changed and read by distinct path, searches,
 * other tools), the questions answered or declined and the requests decided, then what stays
 * explicit: failures, calls a stop cut, calls without a result, questions without an answer and images returned.
 * A call still running and thinking still streaming are not counted: the live foot line names
 * them. An identified subagent is counted by its own chip. Failed launches without an agent remain here.
 */
export function summarizeTurn(entries: Entry[], ctx: ActivityContext): TurnSummary {
  let count = 0,
    thoughts = 0,
    commands = 0,
    searches = 0,
    other = 0,
    failed = 0,
    noResult = 0,
    stopped = 0,
    decided = 0,
    images = 0,
    budgetStopped = 0;
  const changed = new Set<string>();
  const read = new Set<string>();
  const outcomes: AskedQuestion['outcome'][] = [];
  let waiting = false;
  let reason = '';
  for (const entry of entries) {
    // A subagent's call is not counted here: the reply's subagent chip counts its subagents.
    if (!isWork(entry)) continue;
    if (entry.item && isSubagentCall(entry.item) && (!ctx.subagentOf || ctx.subagentOf(entry.item))) continue;
    count++;
    if (entry.interaction) {
      if (entry.interaction.kind === 'question')
        outcomes.push(questionOf(undefined, entry.interaction, ctx.live)!.outcome);
      else decided++;
      continue;
    }
    const item = entry.item;
    if (item.kind === 'reasoning') {
      if (item.id === ctx.streamingId || (!item.text?.trim() && !item.compact?.has_reasoning)) continue;
      thoughts++;
      continue;
    }
    const t = item.tool;
    images += item.images?.length ?? 0;
    const live = itemLive(item, ctx);
    const asked = askedOn(item, ctx.approvals, live);
    if (asked && asked.outcome !== 'pending') {
      outcomes.push(asked.outcome);
      continue;
    }
    if (t?.budget_stopped) {
      budgetStopped++;
      continue;
    }
    // A call the owner denied failed by their choice: it is a decided request, not a failure.
    if (t?.status === 'failed' && ctx.approvals?.get(item.id)?.at(-1)?.state === 'rejected') {
      decided++;
      continue;
    }
    // A completed call that exited non-zero failed all the same, as its step says. A test run with failing
    // tests stays a command: the sign-off's check (checkReceipt) says it failed, as its step leaves out the exit.
    if (t?.status === 'failed' || (t?.status === 'completed' && t.exit_code && stepResult(t)?.kind !== 'tests')) {
      failed++;
      reason = firstErrorLine(t.output) || reason;
      continue;
    }
    if (t?.status === 'stopped') {
      stopped++;
      continue;
    }
    if (t?.status !== 'completed') {
      if (live) waiting ||= !!ctx.approvals?.get(item.id)?.some(awaitsUser);
      else noResult++;
      continue;
    }
    // The todo card reports successful updates. Their original results remain steps.
    if (todoSql(item)) continue;
    const name = t.name.toLowerCase();
    switch (toolKind(name)) {
      case 'command':
        commands++;
        break;
      case 'file': {
        if (CHANGE_TOOLS.includes(name)) {
          const paths = changePaths(t);
          for (const p of paths.length ? paths : [item.id]) if (!ctx.scratch?.(p)) changed.add(p);
        } else read.add(t.path ?? (mainArgument(name, t.input) || item.id));
        break;
      }
      case 'search':
        searches++;
        break;
      default:
        other++;
    }
  }
  count += ctx.notes?.size ?? 0;
  const notes = [...(ctx.notes ?? [])].filter((item) => item.kind === 'assistant').length;
  const asked = (outcome: AskedQuestion['outcome']) => outcomes.filter((o) => o === outcome).length;
  failed += asked('failed');
  const quiet = (text: string | 0, kind?: SummaryPart['kind']): SummaryPart | null =>
    text ? { text, tone: 'muted', ...(kind && { kind }) } : null;
  const parts = [
    quiet(thoughts && plural(thoughts, 'thought')),
    quiet(commands && plural(commands, 'command')),
    quiet(changed.size && `${plural(changed.size, 'file')} changed`, 'changed'),
    quiet(read.size && `${plural(read.size, 'file')} read`),
    quiet(searches && plural(searches, 'search', 'searches')),
    quiet(other && plural(other, 'tool')),
    quiet(asked('answered') && `${plural(asked('answered'), 'question')} answered`),
    quiet(asked('declined') && `${plural(asked('declined'), 'question')} declined`),
    quiet(asked('cancelled') && `${plural(asked('cancelled'), 'question')} cancelled`),
    quiet(decided && `${plural(decided, 'request')} decided`),
    failed && { text: `${failed} failed`, tone: 'error' as const, ...(reason && { reason }) },
    quiet(stopped && `${stopped} stopped`),
    quiet(noResult && `${noResult} without a result`),
    quiet(budgetStopped && `${budgetStopped} ${BUDGET_STOPPED}`),
    quiet(asked('none') && `${plural(asked('none'), 'question')} not answered`),
    quiet(images && plural(images, 'image')),
    quiet(notes && (notes === 1 ? 'Progress update' : `${notes} progress updates`)),
  ].filter(Boolean) as SummaryPart[];
  return { parts, label: parts.map((p) => p.text).join(' · '), tone: activityTone(failed, waiting), count };
}

/**
 * The turn head's "local" figure: how long the turn's own tool calls ran, overlapping calls
 * counted once, less `pausedMs`, the time the turn waited on the user (a call that asks for
 * approval runs while it waits). A subagent's `task` call is not local work, its time is the
 * subagent's own, and a question call is waiting on the user. Calls without a recorded end add nothing.
 */
export function localToolMs(entries: readonly Entry[], pausedMs = 0): number {
  const spans: [number, number][] = [];
  for (const { item } of entries) {
    if (
      item?.kind !== 'tool' ||
      !item.ended_at ||
      isSubagentCall(item) ||
      toolKind(item.tool?.name ?? '') === 'question'
    )
      continue;
    spans.push([Date.parse(item.time), Date.parse(item.ended_at)]);
  }
  return Math.max(0, spanMs(spans) - pausedMs);
}

/** The time `spans` cover together: thoughts recorded in parallel (several summaries of one model call) count once. */
function spanMs(spans: [number, number][]): number {
  let total = 0,
    end = -Infinity;
  for (const [from, to] of spans.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue;
    total += to - Math.max(from, end);
    end = to;
  }
  return total;
}

export interface Step {
  /** "Thinking…", "Running: bash npm test", "Waiting for your approval: bash rm -rf build". */
  label: string;
  tone: 'muted' | 'attention';
  /** The label is a state word that shimmers, not a command to read. */
  shimmer: boolean;
  /** The thought streaming or the call running, which the foot shows unfolded (DESIGN.md live step); absent for a call that waits for the user or asks a question. */
  item?: Item;
}

/**
 * What the live foot line names while a turn runs: thinking that still streams, or the last
 * call still open (by name and argument), waiting for the user when its request does. Null
 * when the agent is between steps or prose streams, so the line falls back to its verb. A
 * call `own` claims (a chart) and a subagent's call (the live subagent card
 * shows it) are never a step. A streaming thought and a running call carry their item, which
 * the foot shows unfolded until it folds into the counts.
 */
export function currentStep(items: readonly Item[], ctx: ActivityContext, own?: (item: Item) => boolean): Step | null {
  const last = items.at(-1);
  if (!last) return null;
  if (last.kind === 'reasoning')
    return last.id === ctx.streamingId ? { label: 'Thinking…', tone: 'muted', shimmer: true, item: last } : null;
  if (last.kind !== 'tool' || own?.(last) || isSubagentCall(last)) return null;
  const status = last.tool?.status;
  if (!ctx.live || (status !== 'pending' && status !== 'running')) return null;
  const { name, arg } = toolLabel(last.tool);
  const call = arg ? `${name} ${arg}` : name;
  const pending = ctx.approvals?.get(last.id)?.find(awaitsUser);
  if (pending)
    return {
      label: `Waiting for your ${pending.kind === 'question' ? 'answer' : 'approval'}: ${call}`,
      tone: 'attention',
      shimmer: false,
    };
  return {
    label: `Running: ${call}`,
    tone: 'muted',
    shimmer: false,
    item: toolKind(name) === 'question' ? undefined : last,
  };
}

/**
 * Whether an entry stands in the answer at its place (DESIGN.md promotion) rather than folding
 * into the turn line: prose, notices and steer bubbles, unless they are `notes`; a question that no longer waits;
 * a call whose result returned images (the images do, while the call folds, see `callProduct`);
 * a call `own` takes over (a chart); a question request.
 * In a subagent's own transcript a live UAM action has its row until it finishes or an approval card takes over.
 */
export function promoted(entry: Entry, ctx: ActivityContext, own?: (item: Item) => boolean): boolean {
  if (entry.interaction) return entry.interaction.kind === 'question';
  const item = entry.item;
  if (item.kind === 'reasoning' || ctx.notes?.has(item)) return false;
  if (item.kind !== 'tool') return true;
  if (own?.(item)) return true;
  const live = itemLive(item, ctx);
  if (ctx.agent && live && openCall(item.tool?.status) && isUamCall(item.tool))
    return !ctx.approvals?.get(item.id)?.some(awaitsUser);
  if ((item.images?.length ?? 0) > 0 || !!item.images_note) return true;
  const asked = askedOn(item, ctx.approvals, live);
  return !!asked && asked.outcome !== 'pending';
}

/**
 * The line counts of a turn's edits from its edit calls' own recorded patches, for its Changed
 * chip when no capture of the turn's changes was kept; null unless every completed edit call
 * (the scratch plan's aside) recorded counts for each file it touched.
 */
export function editCounts(
  entries: Entry[],
  scratch?: (path: string) => boolean,
): { additions: number; deletions: number } | null {
  let additions = 0,
    deletions = 0,
    any = false;
  for (const { item } of entries) {
    const t = item?.tool;
    if (item?.kind !== 'tool' || t?.status !== 'completed' || !CHANGE_TOOLS.includes(t.name.toLowerCase())) continue;
    const paths = changePaths(t);
    if (paths.length && paths.every((path) => scratch?.(path))) continue;
    const edits = t.file_edits ?? [];
    if (!edits.length || t.file_edits_truncated || edits.some((e) => e.diff_status !== 'available')) return null;
    for (const e of edits) {
      additions += e.additions ?? 0;
      deletions += e.deletions ?? 0;
    }
    any = true;
  }
  return any ? { additions, deletions } : null;
}

/** The distinct paths the turn's completed edit, write, create and apply_patch calls named, in order, but the scratch plan. */
export function changedFiles(entries: Entry[], scratch?: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const { item } of entries) {
    const t = item?.tool;
    if (item?.kind !== 'tool' || t?.status !== 'completed' || !CHANGE_TOOLS.includes(t.name.toLowerCase())) continue;
    for (const path of changePaths(t)) if (!out.includes(path) && !scratch?.(path)) out.push(path);
  }
  return out;
}
