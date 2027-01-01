// The entries that only UAM knows: a card of the owner's, a plan, and what a call made for the person.
import { Message } from '@nodaic/chat';
import { Link } from '@nodaic/ui';
import { Bot, MessagesSquare } from 'lucide-react';
import { createContext, use, useContext } from 'react';
import { parseCardPress } from '../../lib/cardPress';
import { rerunShown } from '../../lib/transcript';
import type { AppEntry, UndrawnEntry } from '../../state/entries';
import type { IncomingEntry } from '../../state/entryNews';
import { CardPressChip } from '../CardPressChip';
import { Markdown, SessionContext, clockTime } from '../common';
import { InterruptedCard } from '../Handoff';
import { PlanNotice } from '../Plan';
import { useActions } from '../Subagents';
import { projectTile } from '../common/status';
import { TaskList, useTaskActions } from '../taskActions';
import { UndrawnPart } from '../Undrawn';
import { Contained } from '../VisualBoundary';
import { CallProduct } from './tools';
import { TwoLines } from './twoLines';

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

/** The look of an incoming message: not the colour of the owner's own, and its edge on theirs. */
const INCOMING = '[--nd-bubble:var(--nd-rail)] [--nd-bubble-fill:var(--nd-rail)] [--nd-conversation-over:0px]';
/** The sender and the time stand in the lines of the text: before its first paragraph, and after a single one. */
const IN_LINE =
  '[&>.nd-prose]:contents [&>.nd-prose>p:first-child]:inline [&>.nd-prose>:last-child:not(:first-child)]:mb-1';

/** Who wrote it: a link to the subagent or the thread while it is there, with the symbol of the thread's project. */
function Sender({ sender, label, target }: Readonly<Pick<IncomingEntry, 'sender' | 'label' | 'target'>>) {
  const { select } = useTaskActions();
  const show = useActions()?.show;
  const sessionId = useContext(SessionContext);
  const { sessions, projects } = use(TaskList);
  const thread = sender === 'Thread' && sessions.find((s) => s.id === target);
  const project = thread && projects.find((p) => p.id === thread.project_id);
  const glyph = sender === 'Subagent' ? <Bot /> : ((project && projectTile(project.badge).icon) ?? <MessagesSquare />);
  const open = sender === 'Subagent' ? show : target === sessionId && show ? () => show(null) : select;
  const name = label.slice(label.indexOf(' · ') < 0 ? 0 : sender.length + 3);
  const icon = (
    <span aria-hidden="true" className="mr-1.5 inline-block align-[-0.125em] [&>svg]:size-3.5">
      {glyph}
    </span>
  );
  return (
    <span className="mr-2 font-medium wrap-anywhere">
      {target && open ? (
        <Link aria-label={label} onClick={() => open(target)}>
          {icon}
          {name}
        </Link>
      ) : (
        <>
          {icon}
          {name}
        </>
      )}{' '}
    </span>
  );
}

/** A message from a thread or a subagent (owner, 2027-01-01, mock D). A screen reader names the sender, not the owner. */
export function Incoming({
  id,
  sender,
  label,
  target,
  time,
  status,
  text,
  waiting,
}: Readonly<
  Pick<IncomingEntry, 'id' | 'sender' | 'label' | 'target' | 'time' | 'status' | 'text'> & { waiting?: boolean }
>) {
  return (
    <Message
      from="user"
      aria-label={label}
      size="large"
      state={status === 'not_delivered' ? 'failed' : undefined}
      stateLabel="Not delivered"
      className={INCOMING}
    >
      <TwoLines
        id={id}
        className={IN_LINE}
        end={
          <span className="text-caption whitespace-nowrap text-muted">
            {clockTime(time)}
            {waiting && ' · waits for its next step'}
          </span>
        }
      >
        <Sender sender={sender} label={label} target={target} />
        <Markdown size="reading" breaks text={text} />{' '}
      </TwoLines>
      {status === 'accepted' && <p className="text-caption text-muted">Accepted · Delivery not confirmed</p>}
    </Message>
  );
}

export const ownContent = (entry: AppEntry | IncomingEntry | UndrawnEntry) =>
  entry.what === 'undrawn' ? (
    <UndrawnPart what="This part" fault={entry.fault} text={entry.text} />
  ) : entry.what === 'incoming' ? (
    <Contained what="This message" of={entry}>
      <Incoming {...entry} />
    </Contained>
  ) : (
    <Contained what="This message" of={entry.item}>
      <OwnContent {...entry} />
    </Contained>
  );
