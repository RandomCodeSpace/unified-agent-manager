// What is not said between the owner and the agent, as data: what began a turn that the owner did not start, the ends of
// subagents, messages of other Threads, and what UAM did. Direct messages also stand in the conversation.
import type { Item, SessionSummary, Subagent, TurnPeer, TurnTiming } from '../../api';
import { clockTime } from '../clock.ts';
import { subagentName } from '../subagents.ts';
import { duration } from './activity.ts';
import { runBefore, threadArrival, type ThreadArrival } from './arrivals.ts';
import type { Entry } from './interactions.ts';
import { CHECK_GATE, RESUME_WARNING, isUamNotice, noteParts, tellsFailedSetup, wokeAs } from './notes.ts';
import { firstLine, peerText } from './tools.ts';

/** A prompt uam sent on its own, and when: what it is for and the text the agent got. */
export interface UamPromptTurn {
  id: string;
  at: string;
  kind: NonNullable<TurnTiming['uam_prompt']> | 'check' | 'retry';
  text?: string;
}

/** What uam did before it sent the prompt, after its name; then what it asked the agent: one caption, several folded, and a row of the opened list. */
const RESTARTED = { did: 'restarted' };
export const UAM_PROMPTS: Record<UamPromptTurn['kind'], { did: string; one: string; fold?: string; row?: string }> = {
  resume_answer: {
    ...RESTARTED,
    one: 'asked the agent to repeat its question',
    fold: 'while this question waited · asked again each time',
    row: 'The question was asked again.',
  },
  resume_permission: {
    ...RESTARTED,
    one: 'asked the agent to retry the action that needed permission',
    fold: 'while this permission waited · asked again each time',
    row: 'The action that needed permission was tried again.',
  },
  resume: {
    ...RESTARTED,
    one: 'asked the agent to continue the unfinished work',
    fold: '· asked the agent to continue each time',
    row: 'The agent was asked to continue.',
  },
  wrap: { did: 'stopped the work at the budget', one: 'asked the agent for a handoff' },
  ship: { did: 'ships this thread', one: 'asked the agent to commit, push and open the request' },
  constitution: { did: 'prepared Spec Kit', one: 'asked the agent for the constitution first' },
  check: { did: 'ran the check, and it failed', one: 'sent the failures back' },
  retry: { did: 'tried again', one: 'asked the agent to continue where it stopped' },
};

/** What UAM did and asked, in one line; restarts in a row are one line with their count. */
export function promptWords(turns: readonly UamPromptTurn[]): string {
  const last = turns.at(-1)!;
  const { did, one, fold } = UAM_PROMPTS[last.kind];
  if (turns.length === 1) return `UAM ${did} · ${one}`;
  const same = turns.every((t) => t.kind === last.kind);
  return `UAM ${did} ${turns.length} times ${same ? fold : '· asked the agent to pick up each time'} · last ${clockTime(last.at)}`;
}

/** UAM kept the prompt cache active while the agent waited for its subagents: one line for all the times in a row. */
export const cacheWords = (notes: readonly Item[]) =>
  `UAM kept the cache active${notes.length > 1 ? `, ${notes.length} times · last ${clockTime(notes.at(-1)!.time)}` : ''}`;

/** What a turn that uam started for a merge request or a pipeline tells, in short: "Pipeline #4182 failed". */
export function ciWords(ci: NonNullable<TurnTiming['ci']>): string {
  if (ci.comments) return `${ci.comments} new review ${ci.comments === 1 ? 'comment' : 'comments'}`;
  return ci.why ? `${ci.ref} ${ci.why}` : `Pipeline ${ci.pipeline} failed`;
}

/** The same with what UAM did then. */
export function ciCaption(ci: NonNullable<TurnTiming['ci']>): string {
  if (ci.comments) {
    const one = ci.comments === 1;
    return `${ci.ref} · ${ci.comments} new review ${one ? 'comment' : 'comments'} · UAM sent ${one ? 'it' : 'them'} back`;
  }
  const round = `(${ci.round} of ${ci.of})`;
  if (ci.why) return `${ci.ref} ${ci.why} · UAM asked the agent to solve it ${round}`;
  const jobs = ci.jobs?.length ? ` · ${ci.jobs.join(', ')}` : '';
  return `Pipeline ${ci.pipeline} failed on ${ci.branch}${jobs} · UAM sent the failing log back ${round}`;
}

/** What began a turn in place of the owner: another Thread's message, news of other Threads, UAM's own prompt, a pipeline or a review. `id`: the item of its prompt. */
export type Began = { id: string } & (
  | { peer: TurnPeer; /** The message's side questions show with it: no reply has them. */ asides: boolean }
  | {
      /** Each Thread that woke this one. */ woke: ThreadArrival[];
      /** Those with their line here: another came later. */ lines: ThreadArrival[];
    }
  | { uam: UamPromptTurn[] }
  | { ci: NonNullable<TurnTiming['ci']> }
);

/** The other Thread that asked, when the turn answers one. */
export const askedBy = (began: Began | undefined) =>
  began && 'peer' in began && !began.peer.reply ? began.peer : undefined;

/** What the name of a Thread is read from. */
export type NamedThread = Pick<SessionSummary, 'id' | 'name' | 'title'>;
export type ThreadLookup = (id: string) => NamedThread | undefined;
/** The name of another Thread: its own while the list has it, else the one that was recorded. */
export function threadName(sessions: ThreadLookup, id: string, recorded = ''): string {
  const live = sessions(id);
  return live?.name || live?.title || recorded || 'New thread';
}

/** Another Thread that had news here, and what happened last: "Write the release notes finished". */
export type ThreadNews = Pick<ThreadArrival, 'id' | 'name' | 'did'>;
/** Its words. The reason after the colon is in the details. */
export const threadWords = ({ id, name, did }: ThreadNews, sessions: ThreadLookup) =>
  `${threadName(sessions, id, name)} ${did.split(':')[0]}`;

/** The other Threads that had news in a block, from its turns here and from the records of those `away` on other pages. */
export function threadNews(
  turns: readonly { entries: Entry[]; began?: Began }[],
  away: readonly TurnTiming[],
  peers?: ReadonlyMap<string, TurnPeer>,
): ThreadNews[] {
  const threads = new Map<string, ThreadNews>();
  const add = ({ id, name, did }: ThreadNews) => {
    if (id) threads.set(id, { id, name, did });
  };
  const said = ({ from, from_name = '', reply }: TurnPeer) =>
    add({ id: from, name: from_name, did: reply ? 'answered' : 'asked' });
  for (const { peer, woke } of away) {
    if (peer) said(peer);
    woke?.map(wokeAs).forEach(add);
  }
  for (const { entries, began } of turns) {
    if (began && 'peer' in began) said(began.peer);
    if (began && 'woke' in began) began.woke.forEach(add);
    for (const { item } of entries) {
      const peer = item && peers?.get(item.id);
      if (peer) said(peer);
      else if (isUamNotice(item)) noteParts(item.text ?? '').forEach((part) => add(threadArrival(part) ?? NO_THREAD));
    }
  }
  return [...threads.values()];
}
const NO_THREAD: ThreadNews = { id: '', name: '', did: '' };

/** Why the turn began, for its line: "Write the release notes finished", "UAM restarted", "Pipeline #4182 failed". */
export function beganWords(began: Began, sessions: ThreadLookup): string {
  if ('peer' in began)
    return `${threadName(sessions, began.peer.from, began.peer.from_name)} ${began.peer.reply ? 'answered' : 'asked'}`;
  if ('uam' in began) return `UAM ${UAM_PROMPTS[began.uam.at(-1)!.kind].did}`;
  if ('ci' in began) return ciWords(began.ci);
  const [first, ...more] = began.woke;
  const words = threadWords(first, sessions);
  return more.length ? `${words}, and ${more.length} more` : words;
}

/** A check that still fails, and a setup command that failed, are the owner's to correct. */
const OWNERS = /not sent back|the worktree setup failed/;

/** Whether a row tells what UAM or another agent did, and asks nothing of the owner. */
export function isNews(
  item: Item,
  peers: ReadonlyMap<string, TurnPeer> | undefined,
  began: Began | undefined,
  carded: ReadonlySet<string>,
): boolean {
  if (item.kind === 'user') return item.id === began?.id || !!peers?.has(item.id);
  if (item.kind !== 'notice' || item.subagent_message) return false;
  if (item.subagent_end || item.kept_cache) return true;
  if (isUamNotice(item)) return !tellsFailedSetup(item, carded);
  if (item.plan || item.completion) return false;
  const text = item.text ?? '';
  const check = CHECK_GATE.exec(text);
  return check ? !OWNERS.test(check[2]) : RESUME_WARNING.test(text) || text.startsWith('uam budget: ');
}

/** Something that came from another agent, as one line: who, what came of it with the first words of its text, and how long it took. */
export interface Arrival {
  name: string;
  did: string;
  text?: string;
  /** The words are said to this Thread: they stand in quotes. */
  quote?: boolean;
  failed?: boolean;
  /** A word for a message that waits or did not arrive. */
  note?: { text: string; failed?: boolean };
  took?: string;
}

/** "asked: “Write the preview docs”". */
export function arrivalWords({ did, text, quote }: Arrival): string {
  const words = firstLine(text);
  return did + (words && (quote ? `: “${words}”` : `: ${words}`));
}

/** Another Thread's message, or its answer to this Thread's. */
export function peerArrival(peer: TurnPeer, item: Item, sessions: ThreadLookup): Arrival {
  const steer = item.steer_status;
  return {
    name: threadName(sessions, peer.from, peer.from_name),
    did: peer.reply ? 'answered' : 'asked',
    text: peerText(item.text ?? ''),
    quote: true,
    note:
      steer === 'not_delivered'
        ? { text: 'Not delivered', failed: true }
        : steer === 'accepted'
          ? { text: 'Accepted' }
          : undefined,
  };
}

/** The end of a subagent that the agent took here (`subagent_end`). */
export function agentArrival(item: Item, agent: Subagent | undefined): Arrival {
  const { did, took } = endOf(item, agent);
  const failed = did === 'failed';
  return {
    name: agent ? subagentName(agent) : item.subagent_end!.name || 'Subagent',
    did,
    text: (failed && agent?.error) || item.text,
    failed,
    took: took ?? undefined,
  };
}

/** "6 subagents: 5 finished, 1 failed", for the ends that came together. */
export function endsWords(items: readonly Item[], agents: readonly Subagent[]): { words: string; failed: boolean } {
  const ends = items.map(
    (item) =>
      endOf(
        item,
        agents.find((s) => s.id === item.subagent_end!.id),
      ).did,
  );
  const parts = ['finished', 'failed', 'stopped']
    .map((did) => ({ did, n: ends.filter((e) => e === did).length }))
    .filter((p) => p.n > 0);
  const [only, ...more] = parts;
  return {
    words: more.length
      ? `${items.length} subagents: ${parts.map((p) => `${p.n} ${p.did}`).join(', ')}`
      : `${items.length} subagents ${only.did}`,
    failed: !more.length && only.did === 'failed',
  };
}

/** How the subagent's work that `item` tells of ended, and how long it took. */
function endOf(item: Item, agent: Subagent | undefined) {
  const run = runBefore(agent, item.time);
  const status = item.subagent_end?.failed ? 'failed' : (run?.status ?? 'completed');
  return {
    did: status === 'failed' ? 'failed' : status === 'cancelled' ? 'stopped' : 'finished',
    took: run?.started_at && run.ended_at ? duration(run.started_at, run.ended_at) : null,
  };
}
