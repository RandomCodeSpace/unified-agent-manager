import { Message, MessageActions, type MessageProps } from '@nodaic/chat';
import { ContextMenu, CopyButton } from '@nodaic/ui';
import { Copy } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { ChildThread, ForkWake, Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { sameList, type StepContext } from '../../lib/transcript/turns';
import { AsideChip, useTurnHasAsides } from '../AskAside';
import { SessionContext, clockTime, dateTime, useMedia } from '../common';
import { plainText } from '../../lib/undrawn';
import { Contained } from '../VisualBoundary';
import { ActionItems } from '../ui/actions';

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

/** `list`, or the previous one while its entries are the same: a caller that filters anew on every frame keeps caches keyed on it. */
export function useSameList<T>(list: T[]): T[] {
  const [held, setHeld] = useState(list);
  if (held === list || sameList(held, list)) return held;
  setHeld(list);
  return list;
}

/** One transcript entry that fails alone; it draws again when the entry changes. */
export function contained(entry: { id: string }, node: ReactNode): ReactNode {
  return (
    <Contained key={entry.id} what="This part" of={entry} text={() => plainText([entry])}>
      {node}
    </Contained>
  );
}

/** Text that holds a git diff (a `diff --git` header and a hunk), highlighted as one. */
export const isDiff = (text: string) => /^diff --git /m.test(text) && /^@@ /m.test(text);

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
                className="hidden px-1 whitespace-nowrap text-muted @4xl:inline pointer-coarse:hidden"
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
