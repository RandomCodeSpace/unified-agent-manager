import { Message, MessageActions, type MessageProps } from '@nodaic/chat';
import { ContextMenu, CopyButton } from '@nodaic/ui';
import { Copy } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import type {
  ChildThread,
  ForkWake,
  Interaction,
  Item,
  SessionSummary,
  Subagent,
  TurnPeer,
  TurnTiming,
} from '../../api';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { gitLabCandidates, type GitLabOrigin } from '../../lib/gitlabRefs';
import type { Entry } from '../../lib/transcript';
import { isRealUserTurn } from '../../lib/turnState';
import { AsideChip, useTurnHasAsides } from '../AskAside';
import { SessionContext, clockTime, dateTime, useMedia } from '../common';
import { Contained } from '../VisualBoundary';
import type { Began } from './news';
import { ActionItems } from '../ui/actions';

export type BranchReply = (userItemId: string, anchor: HTMLElement | null) => void;

export interface ReplyActions {
  threadChanges?: () => void;
  branch?: BranchReply;
  rewind?: BranchReply;
  active: boolean;
  generation: string;
}

/** What the last reply of a turn shows in its foot: when the turn ended and, when known, its timing. */
export interface ReplyEnd {
  at: string;
  timing?: TurnTiming;
  userItemId: string;
  /** The turn's key: its user message's ID, whatever its length. */ turn: string;
}

/** What a wake turn's news is read from: a timing of this Thread, or one a branch inherited. */
export type Wake = Pick<TurnTiming, 'woke'>;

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

export interface RenderContext extends StepContext {
  planVersion?: number;
  planAvailable?: boolean;
  /** For each reasoning item with a recorded end: when it ended. */
  thoughtEnd: Map<string, string>;
}

export const NO_SUBAGENTS: Subagent[] = [];
export const NO_ITEMS: Item[] = [];
export const NO_CHILDREN: ChildThread[] = [];
export const NO_WAKES: ForkWake[] = [];
export const NO_CARDS: ReadonlySet<string> = new Set();
export const NO_TIMINGS: TurnTiming[] = [];
export const NO_STEERED: { id: string; peer: TurnPeer }[] = [];

/** The started Threads that have a card, and the lines of uam's own commands: a note of the same is not drawn (`cardedNote`). */
export const CardedThreads = createContext(NO_CARDS);

/** The Threads this one started, by the call that did: each has its card under that call's step. */
export const StartedThreads = createContext<ReadonlyMap<string, ChildThread>>(new Map());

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

export const sameList = <T,>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** `list`, or the previous one while its entries are the same: a caller that filters anew on every frame keeps caches keyed on it. */
export function useSameList<T>(list: T[]): T[] {
  const [held, setHeld] = useState(list);
  if (held === list || sameList(held, list)) return held;
  setHeld(list);
  return list;
}

/** Two lists of entries for the same items and requests. */
export const sameEntries = (a: Entry[], b: Entry[]) =>
  a.length === b.length && a.every((x, i) => (x.item ?? x.interaction) === (b[i].item ?? b[i].interaction));

/** One transcript entry that fails alone; it draws again when the entry changes. */
export function contained(entry: { id: string }, node: ReactNode): ReactNode {
  return (
    <Contained key={entry.id} what="This message" of={entry}>
      {node}
    </Contained>
  );
}

/** Text that holds a git diff (a `diff --git` header and a hunk), highlighted as one. */
export const isDiff = (text: string) => /^diff --git /m.test(text) && /^@@ /m.test(text);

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

/**
 * Text that somebody wrote, with what the owner can do with it: copy it, and what `action` adds. The actions of an own
 * message take no room: they show with the pointer or the focus, and as a menu after a long press. Without `foot` they are in
 * the right-click menu alone: a reply that ends its turn has its copy on the turn's end line.
 */
export function Copyable({
  text,
  read,
  label,
  className,
  at,
  foot = true,
  children,
  asideTurn,
  action,
  own,
}: Readonly<{
  /** A second control in the foot, beside copy (the owner's Edit). */ action?: ReactNode;
  /** The turn whose asides chip this foot carries (AskAside). */ asideTurn?: string;
  text: string;
  /** Reads the text to copy when `text` is only part of it. */ read?: () => Promise<string>;
  label: string;
  className?: string;
  /** When the message began: its clock time beside the actions, the full date in its tooltip. */ at?: string;
  /** Whether the block has a foot at all. */ foot?: boolean;
  children: ReactNode;
  /** A message of the owner, and what the card says of it. */
  own?: Pick<MessageProps, 'id' | 'author' | 'state' | 'stateLabel' | 'title'> & {
    'data-history-anchor': string;
  };
}>) {
  const [, copy] = useCopied();
  const task = useContext(SessionContext) ?? '';
  const asides = useTurnHasAsides(task, foot ? asideTurn : undefined);
  const touch = useMedia('(pointer: coarse)');
  if (!foot) {
    const run = () => {
      if (read) void read().then(copy, () => {});
      else copy(text);
    };
    const block = <div className={cn('flex flex-col', className)}>{children}</div>;
    // On a phone long press selects text for Quote, Ask aside and Copy. A context menu
    // on the reply would take that press away from the browser.
    return text && !touch ? (
      <ContextMenu trigger={block}>
        <ActionItems items={[{ key: 'copy', label, icon: <Copy />, onSelect: run }]} />
      </ContextMenu>
    ) : (
      block
    );
  }
  if (!own)
    // Text that a press opened. It is no message of the conversation: a screen reader would say each new one in full.
    return (
      <div className={cn('flex flex-col', className)}>
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
          {text && <CopyButton text={read ?? text} label={label} size="tiny" tone="neutral" />}
        </div>
        {asides && <AsideChip task={task} turn={asideTurn!} />}
      </div>
    );
  const message = (
    <Message
      {...own}
      data-history-anchor={undefined}
      from="user"
      title={own.title ?? (at ? `Sent ${dateTime(at)}` : undefined)}
      // The gap of the list is the space between two messages, without the room of the card for its shadow.
      className="-my-1.5"
      actionsPlace="over"
      actions={
        (text || action || (at && !touch)) && (
          <MessageActions>
            {at && (
              <time
                dateTime={at}
                title={dateTime(at)}
                className="hidden px-1 text-meta whitespace-nowrap text-muted tabular-nums @4xl:inline pointer-coarse:hidden"
              >
                {clockTime(at)}
              </time>
            )}
            {text && <CopyButton text={read ?? text} label={label} size="tiny" tone="neutral" />}
            {action}
          </MessageActions>
        )
      }
    >
      {children}
    </Message>
  );
  // The same element with and without its side questions: what is selected in the message stays.
  return (
    <div data-history-anchor={own['data-history-anchor']} className={cn('flex flex-col', className)}>
      {/* It has the width of the conversation: its card finds its own width in it. */}
      {message}
      {asides && (
        <div className="flex justify-end">
          <AsideChip task={task} turn={asideTurn!} />
        </div>
      )}
    </div>
  );
}
