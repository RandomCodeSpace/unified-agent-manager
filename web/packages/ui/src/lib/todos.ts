// The agents' todo list (DESIGN.md Status line and Todo reader): what the status line says of
// it, the reader's sections, and what the live region announces. The service counts the rows
// and picks the one the work is at; this only words them.

import type { Todo, TodoCounts, TodoHistory, TodoStatus, TodoView, TurnTiming, TurnTodos } from '../api';
import { followUp } from './transcript/activity.ts';

/** The stages in the order every surface gives them: the counts of the page, and those on the line and a reply's foot. */
const STAGES: readonly TodoStatus[] = ['in_progress', 'blocked', 'pending', 'done'];

const WORD: Record<TodoStatus, string> = {
  in_progress: 'In progress',
  blocked: 'Blocked',
  pending: 'To do',
  done: 'Done',
};

/** A stage's name: a row's state as words for those who cannot see its glyph. */
export const todoWord = (status: TodoStatus) => WORD[status];

/** One open stage and its rows. */
export interface StageCount {
  status: TodoStatus;
  n: number;
}

/**
 * How far a list got: done of total, then the open stages with rows (in progress, blocked, to do)
 * and `open`, the rows counts kept before uam split in progress from to do say only were one or
 * the other.
 */
export interface TodoTally {
  done: number;
  total: number;
  stages: StageCount[];
  open: number;
}

export function todoTally(counts: TodoCounts): TodoTally {
  const { done = 0, total = 0, in_progress = 0, blocked = 0, pending = 0, open = 0 } = counts;
  const rows: Partial<Record<TodoStatus, number>> = { in_progress, blocked, pending };
  const stages = STAGES.flatMap((status) => (rows[status] ? [{ status, n: rows[status] }] : []));
  return { done, total, stages, open: Math.max(0, open - in_progress - pending) };
}

/** "2 of 7 done, 1 in progress, 1 blocked, 3 to do"; a count that was not split reads "open". */
export function tallyWords(tally: TodoTally): string {
  const rest = [
    ...tally.stages.map((s) => `${s.n} ${WORD[s.status].toLowerCase()}`),
    tally.open ? `${tally.open} open` : '',
  ].filter(Boolean);
  return [`${tally.done} of ${tally.total} done`, ...rest].join(', ');
}

/** One announcement: spoken once per key. */
export interface TodoCue {
  key: string;
  words: string;
}

/**
 * The latest change this turn made that is news: a row turning blocked ("Blocked: …") or done
 * ("3 of 7 done, 1 in progress, 3 to do"). Rows changed together share a time; a blocked one wins.
 */
export function todoCue(view: TodoView, since?: string): TodoCue | undefined {
  const from = since ? Date.parse(since) : -Infinity;
  let last: Todo | undefined;
  let at = -Infinity;
  for (const t of view.todos) {
    if ((t.status !== 'done' && t.status !== 'blocked') || !t.changed_at) continue;
    const when = Date.parse(t.changed_at);
    if (!(when >= from)) continue;
    if (when > at || (when === at && t.status === 'blocked' && last?.status !== 'blocked')) [last, at] = [t, when];
  }
  if (!last) return undefined;
  if (last.status === 'blocked') return { key: `blocked ${last.id}`, words: `Blocked: ${last.title}` };
  return { key: `done ${view.counts.done ?? 0}`, words: tallyWords(todoTally(view.counts)) };
}

/** A row of the page Todos: its latest state, when its status last changed (`at`) and in which turn (`turn`, 1-based among the Thread's timings; none for the running turn's change), and whether the agents removed it from the live list. */
export interface LedgerRow {
  todo: Todo & { agent?: string };
  at?: string;
  turn?: number;
  removed: boolean;
}

/**
 * Every row the Thread's turns kept, merged by id: `turns` oldest to newest, each row keeping the
 * latest status, title, note and agent, with `at` (the row's `changed_at`, else the record's end)
 * and `turn` from the record that last changed its status or first saw it; then the live list,
 * the newest state, whose rows no record holds stamp without a turn (the running turn has no
 * record yet). `removed`: the live list is known, whole, and the row is not in it. Rows come in the
 * live list's order, then the rows only the records hold.
 */
export function todoLedger(history: TodoHistory, timings: readonly TurnTiming[] = []): LedgerRow[] {
  const rows = new Map<string, LedgerRow>();
  // A row a record or the live list shows open after an earlier one showed it done was reopened between
  // them; uam's own count (`reopened`) also has reopens within a turn, so the larger one stands.
  const take = (t: Todo & { agent?: string }, at?: string, turn?: number) => {
    const was = rows.get(t.id);
    const reopened =
      Math.max(
        t.reopened ?? 0,
        (was?.todo.reopened ?? 0) + (was?.todo.status === 'done' && t.status !== 'done' ? 1 : 0),
      ) || undefined;
    if (was && was.todo.status === t.status) was.todo = { ...was.todo, ...t, reopened };
    else
      rows.set(t.id, {
        todo: { ...was?.todo, ...t, reopened },
        at,
        turn,
        removed: false,
      });
  };
  for (const rec of history.turns) {
    const turn = timings.findIndex((t) => t.id === rec.timing_id) + 1 || undefined;
    for (const t of rec.todos) take(t, t.changed_at ?? rec.ended_at, turn);
  }
  const live = history.live;
  if (live?.known) {
    for (const t of live.todos) take(t, t.changed_at);
    // The live list holds its first 100 rows: past them a row absent from it may still be there.
    if (!live.omitted) {
      const kept = new Set(live.todos.map((t) => t.id));
      for (const row of rows.values()) row.removed = !kept.has(row.todo.id);
    }
    const order = new Map(live.todos.map((t, i) => [t.id, i]));
    const last = live.todos.length;
    return [...rows.values()].sort((a, b) => (order.get(a.todo.id) ?? last) - (order.get(b.todo.id) ?? last));
  }
  return [...rows.values()];
}

/** The turn that added a row: its 1-based number among the Thread's timings (none without timings), its timing and the record uam kept for it. */
export interface TurnOrigin {
  key: string;
  turn?: number;
  timing?: TurnTiming;
  record?: TurnTodos;
}

/**
 * Each row's turn of origin, from recorded data only: the first record holding its id; a row no
 * record holds yet belongs to the latest turn (the running one, which has no record until it ends).
 */
export function todoOrigins(history: TodoHistory, timings: readonly TurnTiming[]): (id: string) => TurnOrigin {
  const of = (timing?: TurnTiming, record?: TurnTodos): TurnOrigin => {
    const i = timing ? timings.indexOf(timing) : -1;
    return {
      key: timing?.id ?? record?.timing_id ?? '',
      turn: i >= 0 ? i + 1 : undefined,
      timing,
      record: record ?? history.turns.find((r) => r.timing_id === timing?.id),
    };
  };
  const first = new Map<string, TurnOrigin>();
  for (const rec of history.turns) {
    const origin = of(
      timings.find((t) => t.id === rec.timing_id),
      rec,
    );
    for (const t of rec.todos) if (!first.has(t.id)) first.set(t.id, origin);
  }
  const latest = of(timings.at(-1));
  return (id) => first.get(id) ?? latest;
}

/** One turn's part of the page: the rows it added, in the order given. */
export interface TurnSection extends TurnOrigin {
  rows: LedgerRow[];
}

/** `rows` grouped by the turn that added each (`origin`), newest turn first, each keeping the rows' order. */
export function turnSections(rows: readonly LedgerRow[], origin: (id: string) => TurnOrigin): TurnSection[] {
  const sections = new Map<string, TurnSection>();
  for (const row of rows) {
    const o = origin(row.todo.id);
    const s = sections.get(o.key) ?? { ...o, rows: [] };
    s.rows.push(row);
    sections.set(o.key, s);
  }
  // A record whose timing is no longer held is older than every held turn; rows with no timing at all are the newest.
  const rank = (s: TurnSection) => s.turn ?? (s.record ? 0 : Infinity);
  return [...sections.values()].sort((a, b) => rank(b) - rank(a));
}

/** The timings of the turns that changed the todo list, in order. */
export const changedTurns = (timings?: readonly TurnTiming[]) => (timings ?? []).filter((t) => t.todo?.total);

/** A turn of the conversation that changed the todo list: its prompt's timing, and `kept`, the timing uam kept its list with. */
export interface TodoTurn {
  timing: TurnTiming;
  kept: TurnTiming;
}

/**
 * The turns that changed the todo list, in order, as the conversation shows them: a turn the provider began on its own
 * after a prompt (a background subagent's result) is the prompt's, and the list it kept is the whole turn's.
 */
export function todoTurns(timings: readonly TurnTiming[] = []): TodoTurn[] {
  const turns: TodoTurn[] = [];
  let timing: TurnTiming | undefined;
  for (const kept of timings) {
    if (!timing || !followUp(kept)) timing = kept;
    if (!kept.todo?.total) continue;
    if (turns.at(-1)?.timing === timing) turns.pop();
    turns.push({ timing, kept });
  }
  return turns;
}

/** The first line of a prompt, or undefined for none. */
export const firstLine = (text?: string) => text?.trim().split('\n', 1)[0].trim() || undefined;

const STEP: Record<TodoStatus, string> = {
  done: 'done',
  in_progress: 'in progress',
  blocked: 'waits',
  pending: 'added',
};

/** One step of a row's history: what happened ("added", "in progress", "waits", "done", "opened again", "to do") and when, as far as the records say. */
export interface RowStep {
  word: string;
  at?: string;
}

/** A row's detail: the rows it waits on and the rows waiting on it (both among `rows`), and its history from the turn records, then the live list. */
export interface RowDetail {
  waits: Todo[];
  unblocks: Todo[];
  history: RowStep[];
}

export function todoDetail(todo: Todo, rows: readonly Todo[], history?: TodoHistory | null): RowDetail {
  const byId = new Map(rows.map((t) => [t.id, t]));
  const waits = (todo.depends_on ?? []).flatMap((id) => (id !== todo.id && byId.has(id) ? [byId.get(id)!] : []));
  const unblocks = rows.filter((t) => t.id !== todo.id && t.depends_on?.includes(todo.id));
  const steps: RowStep[] = [];
  let was: TodoStatus | undefined;
  const take = (t: Todo | undefined, at?: string) => {
    if (!t || t.status === was) return;
    const word =
      t.status === 'pending'
        ? was === undefined
          ? 'added'
          : was === 'done'
            ? 'opened again'
            : 'to do'
        : STEP[t.status];
    // The provider's creation time, when it gives one, over the time uam first saw the row.
    steps.push({ word, at: (word === 'added' && (todo.created_at ?? t.created_at)) || at });
    was = t.status;
  };
  for (const rec of history?.turns ?? []) {
    const t = rec.todos.find((r) => r.id === todo.id);
    take(t, t?.changed_at ?? rec.ended_at);
  }
  const live = history?.live?.known ? history.live.todos.find((t) => t.id === todo.id) : undefined;
  take(live ?? todo, (live ?? todo).changed_at);
  return { waits, unblocks, history: steps };
}

/** "Added 9:45 AM, in progress 9:50 AM, waits since 10:00 AM": a step that still holds since its time. */
export function stepsText(steps: readonly RowStep[], clock: (at: string) => string): string {
  const said = steps.map(({ word, at }, i) => {
    const holds = i === steps.length - 1 && (word === 'waits' || word === 'in progress');
    return at ? `${word}${holds ? ' since' : ''} ${clock(at)}` : word;
  });
  const text = said.join(', ');
  return text && text[0].toUpperCase() + text.slice(1);
}
