// The turns of a conversation, as data: how each one ended, what it changed, and what its head and its steps read.
import type { Interaction, Item, SessionSummary, Subagent, TurnPeer, TurnTiming } from '../../api';
import { gitLabCandidates, type GitLabOrigin } from '../gitlabRefs.ts';
import { isRealUserTurn } from '../turnState.ts';
import { completedDuration } from './activity.ts';
import type { Entry } from './interactions.ts';
import type { Began } from './news.ts';

export const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Two lists of entries for the same items and requests. */
export const sameEntries = (a: Entry[], b: Entry[]) =>
  a.length === b.length && a.every((x, i) => (x.item ?? x.interaction) === (b[i].item ?? b[i].interaction));

export type BranchReply = (userItemId: string, anchor: HTMLElement | null) => void;

export interface ReplyActions {
  threadChanges?: () => void;
  branch?: BranchReply;
  rewind?: BranchReply;
  active: boolean;
  generation: string;
}

/** What a wake turn's news is read from: a timing of this Thread, or one a branch inherited. */
export type Wake = Pick<TurnTiming, 'woke'>;

/** What the last reply of a turn shows in its foot: when the turn ended and, when known, its timing. */
export interface ReplyEnd {
  at: string;
  timing?: TurnTiming;
  userItemId: string;
  /** The turn's key: its user message's ID, whatever its length. */ turn: string;
}

/** A turn's edits for its Changed chip: the files its edit calls named, their line counts when every call recorded them, whether it is the Thread's latest turn, and the way to the Changes sheet. */
export interface TurnChange {
  files: string[];
  /** How many files changed, when some have no name here. */ count?: number;
  counts: { additions: number; deletions: number } | null;
  latest: boolean;
  onOpen?: (turn: { files: string[]; latest: boolean }) => void;
}

/** What a turn's head and its steps read of the transcript, and all they read: the head's memo compares each field. */
export interface StepContext {
  sessionId?: string;
  replyActions?: ReplyActions;
  live: boolean;
  /** End of earlier work sharing this turn, or NaN when no such boundary exists. */
  liveSince: number;
  /** The item still receiving deltas, if any. */
  streamingId: string | undefined;
  /** Requests by the tool item they sit on, oldest first. */
  approvals: Map<string, Interaction[]>;
  /** The subagent a `task` call spawned, shown in the reply's list instead of its timeline. */
  subagentOf?: (item: Item) => Subagent | undefined;
  /** What stands only in the timeline: short remarks of the agent, and news of UAM and of other agents. */
  notes?: ReadonlySet<Item>;
  /** What began the turn in place of the owner. */
  began?: Began;
  /** The messages of other Threads, by item. */
  peers?: ReadonlyMap<string, TurnPeer>;
  /** A subagent's own transcript. */
  agent?: boolean;
}

/**
 * How the Thread's last turn ended early, said once, on its end line: the word in its tone, the cause and what to do
 * in plain words (`sentence`), and what the provider said (`detail`), in the turn's details.
 */
export interface TurnEnding {
  word: 'Failed' | 'Retrying' | 'Interrupted' | 'Stopped';
  sentence?: string;
  /** The turn is tried again by itself: said after the sentence, counted down (`RetryIn`). */
  retry?: NonNullable<SessionSummary['retry']>;
  detail?: string;
  /** Announce the sentence once (a failure not being retried: a countdown is not read out each second). */
  alert?: boolean;
}

/** The streaming item's id when it is in `entries`; the row only cares about its own. */
export const streamingIn = (entries: Entry[], id: string | undefined) =>
  id && entries.some((e) => e.item?.id === id) ? id : undefined;

/** Each reasoning item's recorded end. */
export function thoughtEnds(items: Item[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const item of items) if (item.kind === 'reasoning' && item.ended_at) m.set(item.id, item.ended_at);
  return m;
}

/** A turn's items that can name GitLab items, kept while they are unchanged, so a memoised turn holds; none is undefined. */
const gitLabCallsOf = new WeakMap<Item, { key: string; items?: Item[] }>();
export function gitLabCallsFor(reply: Item, items: Item[], origin: GitLabOrigin): Item[] | undefined {
  const found = gitLabCandidates(items, origin);
  const key = `${origin.host}/${origin.path}|${found.map((i) => `${i.id}:${i.tool?.status ?? ''}:${i.tool?.input?.length ?? 0}:${i.tool?.output?.length ?? 0}:${i.text?.length ?? 0}`).join('|')}`;
  const held = gitLabCallsOf.get(reply);
  if (held?.key === key) return held.items;
  const kept = found.length ? found : undefined;
  gitLabCallsOf.set(reply, { key, items: kept });
  return kept;
}

/** Each reply's last foot: an unchanged one keeps its identity, so its memoised `Turn` holds while other rows stream. */
const replyEndOf = new WeakMap<Item, ReplyEnd>();

/** The end of each turn, keyed by the turn's last assistant message, so that reply alone carries the foot: the time the turn ended and the whole turn's tokens, from the user's message to the agent stopping. A turn still working has no end yet, so its replies show nothing. `before` is the prompt the first items answer while it is not among them: Branch and Rewind wait for it. */
export function replyEnds(
  items: Item[],
  timings: TurnTiming[],
  working: boolean,
  before?: string,
): ReadonlyMap<string, ReplyEnd> | undefined {
  const lastReply = new Map<string, Item>();
  let turn = before;
  for (const item of items) {
    if (item.agent_id) continue;
    if (isRealUserTurn(item)) turn = item.id;
    else if (item.kind === 'assistant' && turn) lastReply.set(turn, item);
  }
  if (!lastReply.size) return undefined;
  const timingOf = new Map(timings.filter((t) => t.user_item_id).map((t) => [t.user_item_id!, t]));
  const out = new Map<string, ReplyEnd>();
  for (const [userItemId, reply] of lastReply) {
    const timing = timingOf.get(userItemId);
    // Without a recorded timing, only the live last turn can still be working.
    const ended = timing ? timing.state !== 'working' : !(working && userItemId === turn);
    if (!ended) continue;
    const at = timing?.ended_at ?? reply.time;
    const branchUser = userItemId !== before && userItemId.length <= 256 ? userItemId : '';
    let end = replyEndOf.get(reply);
    if (end?.at !== at || end.timing !== timing || end.userItemId !== branchUser || end.turn !== userItemId) {
      end = { at, timing, userItemId: branchUser, turn: userItemId };
      replyEndOf.set(reply, end);
    }
    out.set(reply.id, end);
  }
  return out;
}

/** An unchanged turn's edits keep their identity, so its memoised reply holds while other rows stream. */
const turnChangeOf = new WeakMap<Item, TurnChange>();
export function turnChangeFor(
  owner: Item | undefined,
  files: string[],
  latest: boolean,
  onOpen: TurnChange['onOpen'],
  counts: TurnChange['counts'],
): TurnChange {
  const held = owner && turnChangeOf.get(owner);
  if (
    held &&
    held.latest === latest &&
    held.onOpen === onOpen &&
    held.files.join('\n') === files.join('\n') &&
    held.counts?.additions === counts?.additions &&
    held.counts?.deletions === counts?.deletions
  )
    return held;
  const change = { files, counts, latest, onOpen };
  if (owner) turnChangeOf.set(owner, change);
  return change;
}

/** A turn's length for its end line: "12s", "4m 10s", then whole minutes from ten minutes on ("28m"). */
export function lineDuration(timing: TurnTiming | undefined): string | null {
  const full = completedDuration(timing);
  if (!full) return null;
  return /^[1-9]\d+m \d+s$/.test(full) ? full.replace(/ \d+s$/, '') : full.replace(/m 0s$/, 'm');
}

/** The word for a turn that ended early, and its tone: the owner's stop, uam's restart, the provider's failure. */
export function earlyEnd(timing: TurnTiming | undefined, ending?: TurnEnding): TurnEnding | undefined {
  if (ending) return ending;
  if (timing?.state === 'cancelled') return { word: 'Stopped' };
  if (timing?.state === 'failed') return { word: 'Failed' };
  return undefined;
}

/** The tone of an early end. */
export const EARLY_TONE = {
  Stopped: undefined,
  Interrupted: 'warning',
  Retrying: 'warning',
  Failed: 'danger',
} as const;
/** The most characters of a cause that the line of the turn says itself: it fits a phone in one line. */
const SHORT = 40;
/** Whether the line of the turn has room for the cause. */
export const inLine = (early: TurnEnding) =>
  !early.retry && early.word === 'Failed' && (early.sentence?.length ?? 0) <= SHORT;
