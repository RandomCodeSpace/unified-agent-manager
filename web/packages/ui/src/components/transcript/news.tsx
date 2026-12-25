// What is not said between the owner and the agent, and stands only in the details of the turn (DESIGN.md turn end): what
// began a turn that the owner did not start, the ends of subagents, messages of other Threads, and UAM's own notes.
import {
  GitPullRequest,
  ListChecks,
  MessageSquare,
  Reply,
  Timer,
  TriangleAlert,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Item, SessionSummary, TurnPeer, TurnTiming } from '../../api';
import { endsOf, threadArrival, type Entry, type ThreadArrival } from '../../lib/transcript';
import { UamMark } from '../ui/uam';
import { PeerLine, SubagentEnds, ThreadLine, threadName } from './arrivals';
import { CICaption, KeptCacheCaption, UAM_PROMPTS, UamPromptCaption, ciWords, type UamPromptTurn } from './captions';
import { Turn } from './messages';
import {
  CHECK_GATE,
  CheckGateNote,
  RESUME_WARNING,
  ResumeWarning,
  UamNotes,
  isUamNotice,
  noteParts,
  tellsFailedSetup,
  wokeAs,
} from './notes';
import { contained } from './shared';
import { StepFrame, type Edge } from './stepFrame';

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

/** Another Thread that had news here, and what happened last: "Write the release notes finished". */
export type ThreadNews = Pick<ThreadArrival, 'id' | 'name' | 'did'>;
/** Its words. The reason after the colon is in the details. */
export const threadWords = ({ id, name, did }: ThreadNews, sessions: readonly SessionSummary[]) =>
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
export function beganWords(began: Began, sessions: readonly SessionSummary[]): string {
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
  if (item.kind !== 'notice') return false;
  if (item.subagent_end || item.kept_cache) return true;
  if (isUamNotice(item)) return !tellsFailedSetup(item, carded);
  if (item.plan || item.completion) return false;
  const text = item.text ?? '';
  const check = CHECK_GATE.exec(text);
  return check ? !OWNERS.test(check[2]) : RESUME_WARNING.test(text) || text.startsWith('uam budget: ');
}

/** The glyph and the lines of a step that is news. */
function step(item: Item, peers?: ReadonlyMap<string, TurnPeer>, began?: Began): [LucideIcon | null, ReactNode] {
  if (began?.id === item.id) {
    if ('uam' in began) return [UAM_PROMPTS[began.uam.at(-1)!.kind].icon, <UamPromptCaption turns={began.uam} />];
    if ('ci' in began) return [GitPullRequest, <CICaption ci={began.ci} text={item.text} />];
    if ('woke' in began)
      return [MessageSquare, began.lines.map((arrival, i) => <ThreadLine key={i} arrival={arrival} />)];
  }
  const peer = peers?.get(item.id);
  if (peer) {
    const asides = !!began && 'peer' in began && began.asides;
    return [
      peer.reply ? Reply : MessageSquare,
      <PeerLine peer={peer} item={item} asideTurn={asides ? item.id : undefined} />,
    ];
  }
  const text = item.text ?? '';
  if (item.subagent_end) return [Workflow, <SubagentEnds items={endsOf(item)} step />];
  if (item.kept_cache) return [Timer, <KeptCacheCaption notes={endsOf(item)} />];
  if (CHECK_GATE.test(text)) return [ListChecks, <CheckGateNote text={text} />];
  if (RESUME_WARNING.test(text)) return [TriangleAlert, <ResumeWarning text={text} />];
  if (!isUamNotice(item)) return [TriangleAlert, <Turn item={item} streaming={false} />];
  return [threadArrival(text) ? MessageSquare : null, <UamNotes text={text} />];
}

/** News as a step of the turn's details, at its own time. */
export function NewsStep({
  item,
  peers,
  began,
  edge,
  end,
  under,
}: Readonly<{
  item: Item;
  peers?: ReadonlyMap<string, TurnPeer>;
  began?: Began;
  edge: Edge;
  /** What stands at the end of the row, and under it, when it is the head of its turn. */ end?: ReactNode;
  under?: ReactNode;
}>) {
  const [Icon, lines] = step(item, peers, began);
  // Ends that came together each have a line of their own under it.
  const ids = endsOf(item).map((one) => one.id);
  return (
    <StepFrame
      data-history-anchor={ids.length > 1 ? undefined : item.id}
      data-history-items={ids.length > 1 ? JSON.stringify(ids) : undefined}
      at={item.time}
      icon={Icon ? <Icon aria-hidden="true" /> : <UamMark mono />}
      iconClass="text-muted"
      edge={edge}
      dur={end}
      under={under}
    >
      {contained(item, lines)}
    </StepFrame>
  );
}
