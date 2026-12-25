// What the records of the turns say together (`turn_timings`): the turns of one block, and those that the provider began on
// its own after a turn.
import type { Item, Subagent, TurnTiming } from '../../api';
import { isRealUserTurn } from '../turnState.ts';
import { followUp, workedMs } from './activity.ts';

const sum = (
  parts: TurnTiming[],
  key:
    | 'paused_ms'
    | 'input_tokens'
    | 'output_tokens'
    | 'generation_ms'
    | 'cache_read_tokens'
    | 'calls'
    | 'nano_aiu'
    | 'premium_cost',
) => parts.reduce((n, t) => n + (t[key] ?? 0), 0) || undefined;

/**
 * Turns as one: from the start of the first of `ends` to the end of its last one, with the sums of `all`. The same
 * object comes back while nothing changed, so memoized rows keep their props.
 */
function joiner(paused: (ends: TurnTiming[]) => number | undefined) {
  const joined = new WeakMap<TurnTiming, { all: TurnTiming[]; out: TurnTiming }>();
  return (all: TurnTiming[], ends = all): TurnTiming => {
    const kept = joined.get(all[0]);
    if (kept && kept.all.length === all.length && kept.all.every((t, i) => t === all[i])) return kept.out;
    const last = ends.at(-1)!;
    const out: TurnTiming = {
      ...all[0],
      started_at: ends[0].started_at,
      ended_at: last.ended_at,
      paused_at: last.paused_at,
      state: last.state,
      paused_ms: paused(ends),
      input_tokens: sum(all, 'input_tokens'),
      output_tokens: sum(all, 'output_tokens'),
      generation_ms: sum(all, 'generation_ms'),
      cache_read_tokens: sum(all, 'cache_read_tokens'),
      calls: sum(all, 'calls'),
      nano_aiu: sum(all, 'nano_aiu'),
      premium_cost: sum(all, 'premium_cost'),
      model: all[0].model || last.model,
      todo: all.filter((t) => t.todo?.total).at(-1)?.todo,
    };
    joined.set(all[0], { all, out });
    return out;
  };
}
const withTail = joiner((ends) => sum(ends, 'paused_ms'));

/**
 * A prompt's turn with the ended turns the provider began on its own after it (a background subagent's result: no
 * user message, so the same visible turn) folded in: its end, pauses and model calls run to the last of them, so its
 * duration is the time the owner waited, and its todo list is the last they kept. One still working is not folded until it ends.
 */
export function turnWithFollowUps(
  timings: TurnTiming[],
  timing: TurnTiming | undefined,
  from = timing ? timings.indexOf(timing) : -1,
): TurnTiming | undefined {
  if (from < 0) return timing;
  const tail: TurnTiming[] = [];
  for (let i = from + 1; i < timings.length && followUp(timings[i]) && timings[i].ended_at; i++) tail.push(timings[i]);
  return tail.length && timing!.ended_at ? withTail([timing!, ...tail]) : timing;
}

/** What the records say of one turn. */
export interface TurnRecord {
  own: TurnTiming;
  /** With its follow-ups. */
  timing: TurnTiming;
  /** The turns between one message of the owner and the next, this one among them, and all of them as one. */
  block: { turns: TurnRecord[]; timing?: TurnTiming };
}

/**
 * The records of all turns, by the message that began each: read once, whatever is drawn of them. `owners` tells a turn
 * that begins a block; the others belong to the block before them.
 */
export function turnRecords(
  timings: TurnTiming[],
  owners: (t: TurnTiming) => boolean,
): ReadonlyMap<string, TurnRecord> {
  const records = new Map<string, TurnRecord>();
  const blocks: TurnRecord['block'][] = [];
  timings.forEach((own, i) => {
    if (!i || owners(own)) blocks.push({ turns: [] });
    else if (followUp(own)) return;
    const block = blocks.at(-1)!;
    const record = { own, timing: turnWithFollowUps(timings, own, i)!, block };
    block.turns.push(record);
    if (own.user_item_id) records.set(own.user_item_id, record);
  });
  for (const block of blocks) block.timing = blockTiming(block.turns.map((t) => t.timing));
  return records;
}

/**
 * Tells the turns that begin a block: those of the owner's messages, all but `others`. After a message of the owner that
 * has no record, the next turn that has one begins the block in its place, so no turn is counted in the block before too.
 */
export function blockOwners(
  items: readonly Item[],
  timings: readonly TurnTiming[],
  others: ReadonlySet<string>,
): (t: TurnTiming) => boolean {
  const recorded = new Set(timings.map((t) => t.user_item_id));
  const inPlace = new Set<string>();
  let lost = false;
  for (const { id } of items.filter(isRealUserTurn)) {
    if (!others.has(id)) lost = !recorded.has(id);
    else if (lost && recorded.has(id)) {
      inPlace.add(id);
      lost = false;
    }
  }
  return ({ user_item_id: id }) => !!id && (!others.has(id) || inPlace.has(id));
}

/**
 * What a part of a turn outside the window can change, so it is read from the index: the turns that the owner wrote in
 * while they ran (`steered`), and those whose last call came after their last text, so that no answer ended them
 * (`acted`). `last`: the latest turn. `peers`: the messages of other Threads; `before`: the prompt that the first items answer.
 */
export function turnMarks(items: readonly Item[], peers: ReadonlyMap<string, unknown>, before = 'start') {
  const [steered, acted] = [new Set<string>(), new Set<string>()];
  let turn = before;
  for (const item of items) {
    if (item.agent_id) continue;
    if (isRealUserTurn(item)) turn = item.id;
    else if (item.kind === 'user' && !peers.has(item.id)) steered.add(turn);
    else if (item.kind === 'tool') acted.add(turn);
    else if (item.kind === 'assistant') acted.delete(turn);
  }
  return { steered, acted, last: turn };
}

/** Whether a subagent that the agent started since `from` was at work at `at`. What is not recorded does not count. */
const waitedOn = (agents: readonly Subagent[], from: number, at: number) =>
  agents.some((s) =>
    (s.runs?.length ? s.runs : [{ ...s, trigger: 'spawn' }]).some((run) => {
      const [start, end] = [Date.parse(run.started_at ?? ''), Date.parse(run.ended_at ?? '')];
      return run.trigger !== 'user' && start >= from && start <= at && (run.status === 'running' || end > at);
    }),
  );

/**
 * The last text of each turn that was over when the provider later went on by itself after it (`followUp`), by ID: an
 * answer, also when a background command that ends brings another text. While a subagent that the block started was
 * still at work, the agent only waited for it, and the turn goes on. `items` are in order; `owners`: as in `turnRecords`.
 */
export function answersBefore(
  items: readonly Item[],
  timings: readonly TurnTiming[],
  owners: (t: TurnTiming) => boolean,
  agents: readonly Subagent[],
): Set<string> {
  const answers = new Set<string>();
  if (!timings.some(followUp)) return answers;
  const texts = items.flatMap((item) =>
    item.kind === 'assistant' && !item.agent_id ? [{ id: item.id, time: Date.parse(item.time) }] : [],
  );
  let [at, block] = [0, Number.NaN];
  timings.forEach((t, i) => {
    if (!i || owners(t)) block = Date.parse(t.started_at);
    const end = Date.parse(t.ended_at ?? '');
    const first = at;
    while (at < texts.length && texts[at].time < end) at++;
    if (at > first && i + 1 < timings.length && followUp(timings[i + 1]) && !waitedOn(agents, block, end))
      answers.add(texts[at - 1].id);
  });
  return answers;
}

const asOne = joiner((ends) => {
  const worked = ends.reduce((ms, t) => ms + (workedMs(t) ?? 0), 0);
  const last = ends.at(-1)!;
  return Date.parse(last.paused_at || last.ended_at!) - Date.parse(ends[0].started_at) - worked || undefined;
});
/** The turns of a block as one: its time is the time they worked, so what lies between them counts as a pause. None until one ended. */
function blockTiming(turns: TurnTiming[]): TurnTiming | undefined {
  const ended = turns.filter((t) => workedMs(t) !== undefined);
  if (ended.length < 2 && turns.length < 2) return turns[0];
  return ended.length ? asOne(turns, ended) : undefined;
}

/**
 * The prompt of the turn that `items` begins inside, while that prompt is on an earlier page: the last one recorded
 * before the first item, when the item is in its turn. None when a prompt comes first or the turn was not recorded.
 */
export function promptBefore(timings: TurnTiming[], items: Item[]): string | undefined {
  const first = items[0];
  if (!first || isRealUserTurn(first)) return undefined;
  const at = Date.parse(first.time);
  const own = timings.filter((t) => !!t.user_item_id && Date.parse(t.started_at) <= at).at(-1);
  const end = turnWithFollowUps(timings, own)?.ended_at;
  return end && Date.parse(end) < at ? undefined : own?.user_item_id;
}
