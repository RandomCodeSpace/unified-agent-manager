import { Check, Copy } from 'lucide-react';
import { Fragment, createContext, useContext, useState, type ReactNode } from 'react';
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
import { receipts, type Stamp } from '../../lib/receipts';
import type { IdentityTone } from '../../lib/subagents';
import type { Entry } from '../../lib/transcript';
import { isRealUserTurn } from '../../lib/turnState';
import { AsideChip, useTurnHasAsides } from '../AskAside';
import { SessionContext, clockTime, dateTime } from '../common';
import { Contained } from '../VisualBoundary';
import { Button } from '../ui/button';
import { ContextMenu, useLazyContextMenu, type ActionItem } from '../ui/menu';
import type { TurnHooks } from '../../lib/specHooks';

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

/** What a wake caption shows of its turn: a timing of this Thread, or one a branch inherited. */
export type Wake = Pick<TurnTiming, 'woke' | 'started_at'>;

/** A turn's edits for its Changed chip: the files its edit calls named, their line counts when every call recorded them, whether it is the Thread's latest turn, and the way to the Changes sheet. */
export interface TurnChange {
  files: string[];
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
  /** The turn's Spec Kit extension hooks, taken out of its replies (Settings → SDD); absent while off or with none. */
  specHooks?: TurnHooks;
  /** Whole assistant updates folded into the timeline. */
  notes?: ReadonlySet<Item>;
}

export interface RenderContext extends StepContext {
  peers?: ReadonlyMap<string, TurnPeer>;
  planVersion?: number;
  planAvailable?: boolean;
  /** For each reasoning item with a recorded end: when it ended. */
  thoughtEnd: Map<string, string>;
  /** For the last reply of each ended turn: its claims stamped against the turn's record (lib/receipts). */
  receipts?: ReadonlyMap<string, Stamp[]>;
  arrival: (id: string) => string;
}

export const NO_SUBAGENTS: Subagent[] = [];
export const NO_ITEMS: Item[] = [];
export const NO_TONES: ReadonlyMap<string, IdentityTone> = new Map();
export const NO_CHILDREN: ChildThread[] = [];
export const NO_WAKES: ForkWake[] = [];
export const NO_CARDS: ReadonlySet<string> = new Set();
export const NO_TIMINGS: TurnTiming[] = [];
export const NO_STEERED: { id: string; peer: TurnPeer }[] = [];

/** The started Threads that have a card: their `uam thread:` notes are not drawn as lines. */
export const CardedThreads = createContext(NO_CARDS);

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

/** The tones of `subagents` read the same in both maps. */
export const sameTones = (
  a: ReadonlyMap<string, IdentityTone>,
  b: ReadonlyMap<string, IdentityTone>,
  subagents: readonly Subagent[],
) => a === b || subagents.every((s) => a.get(s.id) === b.get(s.id));

/** How props that are built anew on every render compare; the rules of a memo name only these. */
type SameRules<P> = { [K in keyof P]?: (a: P[K], b: P[K]) => boolean };

/** Whether two renders have the same props: each one by its rule, or else by identity, so a prop that nobody thought of draws again rather than shows its old value. */
export const sameProps = <P extends object>(a: P, b: P, rules: SameRules<P>) =>
  (Object.keys({ ...a, ...b }) as (keyof P)[]).every(
    (key) => rules[key]?.(a[key], b[key]) ?? Object.is(a[key], b[key]),
  );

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

/** `nodes` without the empty ones, a faint dot between each. */
export function dotted(nodes: ReactNode[]): ReactNode[] {
  return nodes.filter(Boolean).flatMap((node, i) => [
    ...(i
      ? [
          <span key={`dot-${i}`} aria-hidden="true" className="text-faint">
            ·
          </span>,
        ]
      : []),
    <Fragment key={i}>{node}</Fragment>,
  ]);
}

/** Each reasoning item's recorded end. */
export function thoughtEnds(items: Item[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const item of items) if (item.kind === 'reasoning' && item.ended_at) m.set(item.id, item.ended_at);
  return m;
}

/**
 * A reply's stamps, kept while the reply and the calls they read are unchanged, so a memoised turn holds.
 * `delivered`: the notices uam delivered as the turn began, just before its message; with the turn's own before the reply, its notes.
 */
const stampsOf = new WeakMap<Item, { key: string; stamps: Stamp[] }>();
export function stampsFor(reply: Item, items: Item[], delivered: readonly Item[] = NO_ITEMS): Stamp[] {
  const at = items.indexOf(reply);
  const notes = [...delivered, ...items.slice(0, at < 0 ? items.length : at).filter((i) => i.kind === 'notice')];
  // A call's input and output land after its row (the detail stream sends bodies later): they are part of what was read.
  const key = `${items
    .map((i) =>
      i.kind === 'tool'
        ? `${i.id}:${i.tool?.status}:${i.tool?.exit_code ?? ''}:${i.tool?.tests?.passed ?? ''}:${i.tool?.tests?.failed ?? ''}:${i.tool?.file_edits?.length ?? 0}:${i.tool?.input?.length ?? 0}:${i.tool?.output?.length ?? 0}:${i.tool?.display_arg ?? ''}`
        : '',
    )
    .join('|')}#${notes.map((i) => `${i.id}:${i.text?.length ?? 0}`).join('|')}`;
  const held = stampsOf.get(reply);
  if (held?.key === key) return held.stamps;
  const stamps = receipts(reply.text ?? '', items, notes);
  stampsOf.set(reply, { key, stamps });
  return stamps;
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

/** Keep the hint in the action row so it cannot cover the last line or a table. */
export function CopyButton({
  label,
  copied,
  onClick,
}: Readonly<{ label: string; copied: boolean; onClick: () => void }>) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={copied ? 'Copied' : label}
      className={cn(
        'text-faint transition-colors duration-100 hover:text-ink focus-visible:text-ink @5xl:w-18 @5xl:gap-1 @5xl:text-stamp',
        copied && 'text-success',
      )}
      onClick={onClick}
    >
      {copied ? <Check className="animate-glyph-in" /> : <Copy />}
      <span aria-hidden="true" className="hidden @5xl:inline">
        {copied ? 'Copied' : 'Copy'}
      </span>
    </Button>
  );
}

/** A hover copy button plus a right-click menu around any block of provider or user text; a reply that ends its turn has its copy in the turn card's head (DESIGN.md turn card). */
export function Copyable({
  text,
  read,
  label,
  className,
  side = 'right',
  at,
  foot = true,
  children,
  extra = [],
  asideTurn,
  action,
}: Readonly<{
  /** A second control in the foot, beside copy (the owner's Edit). */ action?: ReactNode;
  /** The turn whose asides chip this foot carries (AskAside). */ asideTurn?: string;
  text: string;
  /** Reads the text to copy when `text` is only part of it. */ read?: () => Promise<string>;
  label: string;
  className?: string;
  /** The user bubble ('left') keeps its actions below the bubble, clear of the message. */ side?: 'right' | 'left';
  /** When the message began: the user's clock time in the foot under the block, the full date in its tooltip. */ at?: string;
  /** Whether the block has a foot at all; without one, copying is in the right-click menu alone. */ foot?: boolean;
  children: ReactNode;
  extra?: ActionItem[];
}>) {
  const [copied, copy] = useCopied();
  const task = useContext(SessionContext) ?? '';
  const asides = useTurnHasAsides(task, foot ? asideTurn : undefined);
  const context = useLazyContextMenu();
  const run = () => {
    if (read) void read().then(copy, () => {});
    else copy(text);
  };
  // Without text there is nothing to copy: the foot keeps its other parts (the owner's Edit, the time).
  const items: ActionItem[] = [...(text ? [{ key: 'copy', label, icon: <Copy />, onSelect: run }] : []), ...extra];
  return (
    <div
      data-foot={foot ? '' : undefined}
      title={side === 'left' && at ? `Sent ${dateTime(at)}` : undefined}
      className={cn(
        'group/copy relative flex flex-col',
        side === 'left' ? 'items-end' : foot && 'not-last:mb-3',
        className,
      )}
      {...(items.length ? context.shell : undefined)}
    >
      {children}
      {/* The actions take no room while hidden: beside the owner's bubble, at its last line; under a reply's block. On
          touch a long press opens them as a menu, so no row stands there for them. */}
      {foot && (
        <div
          data-message-actions=""
          className={cn(
            'z-[1] flex h-6 items-center gap-1 text-stamp tabular-nums text-muted opacity-0 transition-opacity duration-100 group-hover/copy:opacity-100 group-focus-within/copy:opacity-100',
            side === 'left'
              ? cn('absolute right-full bottom-0 mr-1 flex-row-reverse', !asides && 'pointer-coarse:hidden')
              : 'absolute top-full left-0 -mt-1 -ml-1 pointer-coarse:opacity-100',
            (copied || asides) && 'opacity-100',
          )}
        >
          {action}
          {text && <CopyButton label={label} copied={copied} onClick={run} />}
          {at && (
            <time
              dateTime={at}
              title={dateTime(at)}
              className={cn('whitespace-nowrap', side === 'left' && 'hidden @4xl:inline')}
            >
              {clockTime(at)}
            </time>
          )}
          {asides && <AsideChip task={task} turn={asideTurn!} />}
        </div>
      )}
      {items.length > 0 && context.menu(<ContextMenu.Actions items={items} />)}
    </div>
  );
}
