// The entries that only UAM knows: a card of the owner's, a plan, and what a call made for the person.
import { Message } from '@nodaic/chat';
import { Bot, MessagesSquare } from 'lucide-react';
import { createContext, use, useContext, useState } from 'react';
import { parseCardPress } from '../../lib/cardPress';
import { rerunShown } from '../../lib/transcript';
import type { AppEntry, ConversationEntry, UndrawnEntry } from '../../state/entries';
import type { IncomingEntry } from '../../state/entryNews';
import { CardPressChip } from '../CardPressChip';
import { SessionContext, clockTime } from '../common';
import { InterruptedCard } from '../Handoff';
import { PlanNotice } from '../Plan';
import { useActions } from '../Subagents';
import { projectTile } from '../common/status';
import { TaskList, useTaskActions } from '../taskActions';
import { UndrawnPart } from '../Undrawn';
import { Contained } from '../VisualBoundary';
import { CallProduct } from './tools';

/** The plan of the Thread as it is now, for the notices of its versions. */
export const PlanContext = createContext<{ version?: number; available?: boolean }>({});

function OwnContent({ what, item }: Readonly<AppEntry>) {
  const sessionId = useContext(SessionContext);
  const plan = use(PlanContext);
  if (what === 'plan')
    return <PlanNotice item={item} sessionId={sessionId} planVersion={plan.version} draftAvailable={plan.available} />;
  if (what !== 'message') return <CallProduct item={item} sessionId={sessionId} />;
  // An interrupted card's Run again: the card again, marked as run, in place of the request it sent.
  const rerun = rerunShown(item.text ?? '');
  if (rerun !== null) return <InterruptedCard ranAgain={clockTime(item.time)} call={{ text: rerun, waiting: false }} />;
  const press = parseCardPress(item.text ?? '');
  return press && <Message from="user">{<CardPressChip press={press} />}</Message>;
}

/** The symbol of who wrote a message, and what opens them while they are there. */
export function useSender() {
  const { select } = useTaskActions();
  const show = useActions()?.show;
  const sessionId = useContext(SessionContext);
  const { sessions, projects } = use(TaskList);
  return ({ from, target }: Pick<IncomingEntry, 'from' | 'target'>) => {
    const thread = from === 'Thread' && sessions.find((s) => s.id === target);
    const badge = thread ? projects.find((p) => p.id === thread.project_id)?.badge : undefined;
    const open = from === 'Subagent' ? show : target === sessionId && show ? () => show(null) : select;
    return {
      badge,
      icon: from === 'Subagent' ? <Bot /> : ((badge && projectTile(badge).icon) ?? <MessagesSquare />),
      open: target && open ? () => open(target) : undefined,
    };
  };
}

/**
 * The entries with the symbol of each sender. A message stays the same object while its sender looks the same, and the list
 * while all its entries do: Nodaic draws again only what is new.
 */
export function useSenders(entries: readonly ConversationEntry[]): readonly ConversationEntry[] {
  const senderOf = useSender();
  const [made] = useState(() => new WeakMap<IncomingEntry, { badge: unknown; entry: IncomingEntry }>());
  const [lists] = useState(() => new WeakMap<object, readonly ConversationEntry[]>());
  if (!entries.some(({ kind }) => kind === 'incoming')) return entries;
  const next = entries.map((entry) => {
    if (entry.kind !== 'incoming') return entry;
    const { badge, icon, open } = senderOf(entry);
    const old = made.get(entry);
    if (old && old.badge === badge && old.entry.sender.opens === !!open) return old.entry;
    const own = { ...entry, sender: { ...entry.sender, icon, opens: !!open } };
    made.set(entry, { badge, entry: own });
    return own;
  });
  const last = lists.get(entries);
  if (last?.every((entry, at) => entry === next[at])) return last;
  lists.set(entries, next);
  return next;
}

export const ownContent = (entry: AppEntry | UndrawnEntry) =>
  entry.what === 'undrawn' ? (
    <UndrawnPart what="This part" fault={entry.fault} text={entry.text} />
  ) : (
    <Contained what="This message" of={entry.item}>
      <OwnContent {...entry} />
    </Contained>
  );
