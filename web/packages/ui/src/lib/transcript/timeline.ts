import type { Interaction, Item, Subagent, ToolCall } from '../../api';
import { itemLive, type ActivityContext } from './activity.ts';
import { lineCountsText } from '../cost.ts';
import { plural } from '../plural.ts';
import { openCall } from '../turnState.ts';
import { approvalMark, isWork, type Entry } from './interactions.ts';
import {
  BUDGET_STOPPED,
  CHANGE_TOOLS,
  COMMAND_TOOLS,
  READ_TOOLS,
  SEARCH_TOOLS,
  firstErrorLine,
  stepResult,
  toolLabel,
} from './tools.ts';
import { ASK_TOOL, questionOf } from './asked.ts';
import { isUamCall, uamToolWord } from './uamCalls.ts';

// ---------------------------------------------------------------------------------------
// The step timeline (DESIGN.md steps): one clock-stamped row per thought, call or decided
// request, same-kind runs folded, the time between steps over 30s on the rail, a cap that defers.

/** Which Lucide glyph a step wears; the component maps it. */
export type StepIcon =
  | 'thought'
  | 'skill'
  | 'read'
  | 'image'
  | 'search'
  | 'find'
  | 'fetch'
  | 'tool'
  | 'edit'
  | 'create'
  | 'files'
  | 'intent'
  | 'command'
  | 'question'
  | 'subagent';
export type WordTone = 'muted' | 'error';
export interface StepWords {
  icon: StepIcon;
  /** The step in plain words: "Read redraw.go", "Ran go test ./...", "Searched “1004”". */
  label: string;
  /** What it got, from what the call recorded: "ok · 12 passed", "exit 1", the first error line, "auto-approved". */
  result: { text: string; tone: WordTone; lines?: { additions: number; deletions: number } }[];
  tone: WordTone;
  /** A provider's stated intent (report_intent): a muted italic step without a clock. */
  intent?: boolean;
  /** Runs of the same key fold into one step. */
  fold?: 'read' | 'search' | 'edit' | 'command';
  /** The subagent an agent tool's call acts on, named after `label`: "Read result · ‹name›". */
  agent?: Subagent;
  /** A call of UAM's own tool: its name, the word drawn after the Direction mark (`uamToolWord`) and the argument after it; `label` reads the same in plain text. */
  uam?: { name: string; word: string; arg: string };
}

/** The tools that act on one subagent by its `agent_id`, and what their step says before its name. */
const AGENT_TOOLS: Record<string, string> = { read_agent: 'Read result', write_agent: 'Messaged' };

/** The subagent id an agent tool's call names (`read_agent`, `write_agent`: its `agent_id`, the row's argument in either view), else ''. */
export function agentIdOf(tool: ToolCall | undefined): string {
  return tool && AGENT_TOOLS[tool.name.toLowerCase()] ? toolLabel(tool).arg : '';
}

/**
 * Text uam writes for the agent ("uam budget: …") is not an error of the owner's: say what happened in plain words, or
 * nothing.
 */
function ownerReason(reason: string): string {
  if (/^uam budget:/i.test(reason)) return 'the thread reached its budget, so UAM held the call';
  return /^uam [\w-]+:/i.test(reason) ? '' : reason;
}

const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1) || path;

/**
 * A tool call as a step: its glyph, its label in plain words and its result words. `live`: the provider still holds the turn.
 * `agent`: the Thread's subagent an agent tool's call names (`agentIdOf`); only an exact id match names it.
 */
export function callWords(item: Item, live: boolean, approvals?: Interaction[], agent?: Subagent): StepWords {
  const t = item.tool;
  const { name, arg } = toolLabel(t);
  const n = name.toLowerCase();
  const running = live && openCall(t?.status);
  const words = (icon: StepIcon, label: string, fold?: StepWords['fold']) => ({ icon, label, fold });
  let w: ReturnType<typeof words> & Pick<StepWords, 'agent' | 'uam'>;
  const uam = uamToolWord(t?.name?.trim() ?? '', arg);
  if (uam) {
    // A load of the uam skill says so in its word: its argument would repeat it.
    const rest = n === 'skill' ? '' : arg;
    w = {
      ...words(n === 'skill' ? 'skill' : 'tool', rest ? `${uam} · ${rest}` : uam),
      uam: { name, word: uam, arg: rest },
    };
  } else if (COMMAND_TOOLS.has(n))
    w = words(
      'command',
      `${!running ? 'Ran' : t?.status === 'pending' ? 'Pending' : 'Running'} ${arg || name}`,
      'command',
    );
  else if (READ_TOOLS.has(n))
    w = IMAGE_FILE.test(arg)
      ? words('image', `Viewed ${baseName(arg)}`)
      : words('read', `${n === 'list' ? 'Listed' : 'Read'} ${baseName(arg) || name}`, 'read');
  else if (n === 'create') w = words('create', `Created ${baseName(arg) || name}`);
  else if (CHANGE_TOOLS.includes(n))
    w = words('edit', `Edited ${(n === 'apply_patch' ? arg : baseName(arg)) || name}`, 'edit');
  else if (n === 'grep') {
    // A title standing in for the input ("Search "x" in src") already says what was searched.
    const what = arg.replace(/^search(?:ing|ed)?\s+/i, '');
    w = words('search', `Searched ${/["“]/.test(what) ? what : `“${what}”`}`, 'search');
  } else if (n === 'glob') w = words('find', `Found ${arg}`, 'search');
  else if (n === 'web_search' || n === 'websearch') w = words('search', `Searched the web for “${arg}”`);
  else if (SEARCH_TOOLS.has(n)) w = words('fetch', `Fetched ${arg.replace(/^https?:\/\//, '')}`);
  else if (n === 'skill') w = words('skill', `Loaded skill ${arg}`);
  else if (n === 'report_intent')
    return { icon: 'intent', label: arg || 'Intent', result: [], tone: 'muted', intent: true };
  else if (n === 'task') w = words('subagent', arg || 'Subagent');
  else if (agent && AGENT_TOOLS[n] && agent.id === agentIdOf(t)) w = { ...words('subagent', AGENT_TOOLS[n]), agent };
  else if (n === ASK_TOOL) w = words('question', arg || 'Asked a question');
  else w = words('tool', arg ? `${name} · ${arg}` : name);
  const result: StepWords['result'] = [];
  const decided = approvals?.filter((ix) => ix.kind !== 'question' && ix.state !== 'pending').at(-1);
  // A call the owner denied failed by their choice: its mark says so, never a failure.
  const denied = t?.status === 'failed' && decided?.state === 'rejected';
  const r = denied ? null : stepResult(t);
  if (r?.kind === 'tests')
    result.push(
      ...(r.failed
        ? ([
            // First what matters: a narrow row cuts the end.
            { text: `${r.failed} failed`, tone: 'error' },
            { text: `${r.passed} passed`, tone: 'muted' },
          ] as const)
        : ([{ text: `ok · ${r.passed} passed`, tone: 'muted' }] as const)),
    );
  else if (r?.kind === 'diff')
    result.push({
      text: lineCountsText(r.additions, r.deletions),
      tone: 'muted',
      lines: { additions: r.additions, deletions: r.deletions },
    });
  else if (r?.kind === 'exit')
    result.push({ text: r.code === 0 ? 'ok' : `exit ${r.code}`, tone: r.code === 0 ? 'muted' : 'error' });
  else if (r?.kind === 'piped') result.push({ text: 'exit 0', tone: 'muted' }, { text: 'piped', tone: 'muted' });
  else if (r?.kind === 'failed') result.push({ text: 'failed', tone: 'error' });
  else if (r?.kind === 'budget') result.push({ text: BUDGET_STOPPED, tone: 'muted' });
  // A completed call that exited non-zero failed all the same (stepResult leaves its code out).
  if (t?.status === 'completed' && t.exit_code && r?.kind !== 'tests')
    result.push({ text: `exit ${t.exit_code}`, tone: 'error' });
  const failed =
    !denied &&
    !t?.budget_stopped &&
    (t?.status === 'failed' || !!t?.exit_code || result.some((x) => x.tone === 'error'));
  const why = failed ? ownerReason(firstErrorLine(t?.output)) : '';
  if (why) result.push({ text: why, tone: 'error' });
  const asked = n === ASK_TOOL ? questionOf(t, undefined, live)?.outcome : undefined;
  if (asked && asked !== 'pending') result.push({ text: asked === 'none' ? 'not answered' : asked, tone: 'muted' });
  else if (t?.status === 'stopped') result.push({ text: 'stopped', tone: 'muted' });
  else if (!live && openCall(t?.status)) result.push({ text: 'no result', tone: 'muted' });
  const mark = decided && approvalMark(decided);
  const machine = mark?.word === 'auto' || mark?.word === 'reviewed';
  if (mark)
    result.push({
      text: machine ? `${mark.word === 'auto' ? 'auto' : 'review'}-approved` : mark.word,
      // Decided, so it asks nothing any more: `attention` is for what waits on you.
      tone: 'muted',
    });
  // A call a person decided on, one that failed or one that returned images stands alone: its words are its own.
  const fold = w.fold && t?.status === 'completed' && !failed && !mark && !item.images?.length ? w.fold : undefined;
  return { ...w, fold, result, tone: failed ? 'error' : 'muted' };
}

/** How the step of a call stands. One that is still open after the turn ended never reported a result (`lost`). */
export function callState(
  { tool }: Item,
  live: boolean,
  { tone }: Pick<StepWords, 'tone'>,
): 'running' | 'waiting' | 'lost' | 'failed' | 'done' {
  if (openCall(tool?.status)) {
    if (!live) return 'lost';
    return tool?.status === 'running' ? 'running' : 'waiting';
  }
  return tone === 'error' ? 'failed' : 'done';
}
/** The result words of a step, without those that its state, or the reason after them, says already. */
export const saidResult = ({ result }: StepWords): StepWords['result'] =>
  result.length === 1 && result[0].text === 'no result'
    ? []
    : result.filter(({ text }, i) => text !== 'failed' || (i > 0 && result.length > 1));

/** A step of the timeline (its `end` not finite when unrecorded): one entry, a folded run of same-kind calls, subagents that started one after the other, the time between two steps, or the cap's "N earlier steps". */
export type TimelineRow =
  | { type: 'entry'; key: string; entry: Entry; start: number; end: number }
  | { type: 'fold'; key: string; items: Item[]; fold: NonNullable<StepWords['fold']>; start: number; end: number }
  | { type: 'agents'; key: string; agents: { item: Item; agent: Subagent }[]; start: number; end: number }
  | { type: 'gap'; key: string; ms: number; you: boolean }
  | { type: 'more'; key: string; hidden: number; calls: number };

/** Gaps between two steps longer than this show on the rail. */
export const GAP_MS = 30_000;
/** Timelines with more steps than this show the first, "N earlier steps", and the last `CAP_TAIL`. */
export const STEP_CAP = 20;
const CAP_TAIL = 12;

const FOLD_LABEL: Record<NonNullable<StepWords['fold']>, (n: number) => string> = {
  read: (n) => `Read ${plural(n, 'file')}`,
  search: (n) => `Searched ${n} times`,
  edit: (n) => `Edited ${plural(n, 'file')}`,
  command: (n) => `Ran ${plural(n, 'command')}`,
};
export const foldLabel = (fold: NonNullable<StepWords['fold']>, n: number) => FOLD_LABEL[fold](n);
/** What a folded run worked with, each thing once: "post.html, base.html". */
export function foldNames(fold: NonNullable<StepWords['fold']>, items: readonly Item[]): string {
  const names = items.map(({ tool }) => {
    const { arg } = toolLabel(tool);
    return fold === 'read' || fold === 'edit' ? baseName(arg) : arg;
  });
  return [...new Set(names.filter(Boolean))].join(', ');
}

/**
 * A turn's work as timeline rows (DESIGN.md steps): each thought with something in it, each call
 * (`subagentOf` names the subagent that a call started: those one after the other are one row) and each decided
 * request; consecutive completed calls of one kind fold; a gap over 30s between one step's end and
 * the next one's start is its own row, "waiting on you" when the turn asked the person within it (or right after a decided request). Over
 * `STEP_CAP` steps, unless `all`, the first, a "N earlier steps" row and the last 12. What stands only here (`notes`) has
 * its row too; no gap leads to news, which the model did not work on.
 */
export function timelineRows(
  entries: readonly Entry[],
  {
    live,
    liveSince,
    approvals,
    subagentOf,
    all = false,
    notes,
    agent = false,
  }: {
    live: boolean;
    liveSince?: number;
    approvals?: Map<string, Interaction[]>;
    subagentOf?: (item: Item) => Subagent | undefined;
    all?: boolean;
    notes?: ReadonlySet<Item>;
    agent?: boolean;
  },
): TimelineRow[] {
  type Step = Extract<TimelineRow, { type: 'entry' | 'fold' | 'agents' }>;
  const steps: Step[] = [];
  const foldOf = (step: Step | undefined) =>
    step?.type === 'fold'
      ? step.fold
      : step?.type === 'entry' && step.entry.item?.kind === 'tool'
        ? callWords(step.entry.item, live, approvals?.get(step.entry.item.id)).fold
        : undefined;
  for (const entry of entries) {
    if (!isWork(entry) && !(entry.item && notes?.has(entry.item))) continue;
    if (entry.interaction) {
      const at = Date.parse(entry.interaction.time);
      steps.push({ type: 'entry', key: entry.interaction.id, entry, start: at, end: at });
      continue;
    }
    const item = entry.item;
    if (item.kind === 'reasoning' && !item.text?.trim() && !item.compact?.has_reasoning) continue;
    // A subagent's live UAM calls have a row in its transcript or an approval card.
    if (agent && itemLive(item, { live, liveSince }) && openCall(item.tool?.status) && isUamCall(item.tool)) continue;
    const start = Date.parse(item.time);
    // No recorded end, no gap after it: nothing is inferred from what followed.
    const end = item.ended_at ? Date.parse(item.ended_at) : Number.NaN;
    const prev = steps.at(-1);
    const agentStarted = subagentOf?.(item);
    if (agentStarted) {
      const agents = [...(prev?.type === 'agents' ? prev.agents : []), { item, agent: agentStarted }];
      if (prev?.type === 'agents') steps[steps.length - 1] = { ...prev, agents, end: Math.max(prev.end, end) };
      else steps.push({ type: 'agents', key: `agents:${item.id}`, agents, start, end });
      continue;
    }
    const words = item.kind === 'tool' ? callWords(item, live, approvals?.get(item.id)) : undefined;
    if (words?.fold && prev && foldOf(prev) === words.fold) {
      const items = [...(prev.type === 'fold' ? prev.items : prev.type === 'entry' ? [prev.entry.item!] : []), item];
      steps[steps.length - 1] = {
        type: 'fold',
        key: items[0].id,
        items,
        fold: words.fold,
        start: prev.start,
        // Not a number when one of them has no recorded end: then the end of all is not known.
        end: Math.max(prev.end, end),
      };
      continue;
    }
    steps.push({ type: 'entry', key: item.id, entry, start, end });
  }
  // When the turn asked the person: a gap holding one of those moments was theirs, any other is the model's.
  const asks = entries
    .flatMap((e) => (e.item ? (approvals?.get(e.item.id) ?? []) : []))
    .filter((ix) => ix.state !== 'pending' && !['auto', 'reviewed'].includes(approvalMark(ix).word))
    .map((ix) => Date.parse(ix.time));
  const rows: TimelineRow[] = [];
  steps.forEach((step, i) => {
    rows.push(step);
    const next = steps[i + 1];
    const news =
      next?.type === 'entry' && !!next.entry.item && !isWork(next.entry) && next.entry.item.kind !== 'assistant';
    const ms = next && !news ? next.start - step.end : 0;
    if (Number.isFinite(ms) && ms > GAP_MS)
      rows.push({
        type: 'gap',
        key: `gap-${step.key}`,
        ms,
        you: (step.type === 'entry' && !!step.entry.interaction) || asks.some((t) => t > step.end && t < next.start),
      });
  });
  return all ? rows : cappedRows(rows);
}

/** The rows of a long timeline: the first step, how many came after it, and the last ones. */
export function cappedRows(rows: TimelineRow[]): TimelineRow[] {
  const steps = rows.filter((row) => row.type !== 'gap' && row.type !== 'more');
  if (steps.length <= STEP_CAP) return rows;
  const calls = steps.reduce((n, s) => n + (s.type === 'fold' ? s.items.length : 1), 0);
  const tail = rows.slice(rows.indexOf(steps[steps.length - CAP_TAIL]));
  return [rows[0], { type: 'more', key: 'more', hidden: steps.length - 1 - CAP_TAIL, calls }, ...tail];
}

/** Whether a step failed, as its line says: of subagents that started together, all of them. */
export function stepFailed(row: TimelineRow, ctx: ActivityContext): boolean {
  if (row.type === 'agents') return row.agents.every(({ agent }) => agent.status === 'failed');
  const item = row.type === 'entry' ? row.entry.item : undefined;
  if (item?.kind !== 'tool') return false;
  const live = itemLive(item, ctx);
  return callState(item, live, callWords(item, live, ctx.approvals?.get(item.id))) === 'failed';
}
