// The quiet line where something from another agent arrives, in the details of the turn: a subagent that ended, a Thread
// this one started that ended, another Thread's message or answer, or that no answer comes.
import { Step } from '@nodaic/chat';
import { Text } from '@nodaic/ui';
import { ArrowUpRight, MessageSquare, Reply, Workflow, type LucideIcon } from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import type { Item, TurnPeer } from '../../api';
import type { ThreadArrival } from '../../lib/transcript';
import {
  agentArrival,
  arrivalWords,
  endsWords,
  peerArrival,
  threadName,
  type Arrival,
} from '../../lib/transcript/news';
import { Markdown } from '../common';
import { useActions, useScope } from '../Subagents';
import { TaskList, useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { StepClock, detailOf, type RowProps } from './row';
import { Copyable } from './shared';

/**
 * One line, cut at its end: who, what came of it with the first words of its text, and how long it took. It opens onto
 * the whole text; a button at its end opens the subagent's view or the Thread.
 */
function ArrivalLine({
  icon: Icon,
  arrival,
  onName,
  took,
  asideTurn,
  row,
  steps,
}: Readonly<{
  icon: LucideIcon;
  arrival: Arrival;
  onName?: () => void;
  /** In place of the time that the arrival has. */
  took?: ReactNode;
  asideTurn?: string;
  row?: RowProps;
  /** The lines that it opens in place of its text. */
  steps?: () => ReactNode;
}>) {
  const { name, text = '', failed = false, note } = arrival;
  const said = arrivalWords(arrival);
  const opened = steps
    ? { steps }
    : detailOf(
        !!text &&
          (() => (
            <Copyable text={text} label="Copy message" asideTurn={asideTurn}>
              <Markdown size="reading" text={text} breaks tally={false} rich={false} uam />
            </Copyable>
          )),
      );
  return (
    <Step
      data-arrival=""
      icon={<Icon aria-hidden="true" />}
      state={failed ? 'failed' : 'done'}
      // The words say that it failed.
      stateLabel={failed ? '' : undefined}
      subject={name}
      title={
        failed ? (
          <Text as="span" tone="danger">
            {said}
          </Text>
        ) : (
          <span className="text-muted">{said}</span>
        )
      }
      result={note?.text}
      tone={note?.failed ? 'danger' : undefined}
      {...opened}
      {...row}
      time={row?.time || took}
      actions={
        (onName || row?.actions) && (
          <>
            {onName && (
              <Button size="icon-sm" tone="neutral" aria-label={`Open ${name}`} onClick={onName}>
                <ArrowUpRight />
              </Button>
            )}
            {row?.actions}
          </>
        )
      }
    />
  );
}

/** Another Thread's message, or its answer to this Thread's. The name of a deleted Thread opens nothing. */
export function PeerLine({
  peer,
  item,
  asideTurn,
  row,
}: Readonly<{ peer: TurnPeer; item: Item; asideTurn?: string; row?: RowProps }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  const listed = sessions.some((s) => s.id === peer.from);
  return (
    <ArrivalLine
      icon={peer.reply ? Reply : MessageSquare}
      arrival={peerArrival(peer, item, sessions)}
      onName={listed ? () => actions.select(peer.from) : undefined}
      asideTurn={asideTurn}
      row={row}
    />
  );
}

/** What came from a Thread this one started or wrote to: its end, or that it gave no answer. */
export function ThreadLine({ arrival: a, row }: Readonly<{ arrival: ThreadArrival; row?: RowProps }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  const listed = sessions.some((s) => s.id === a.id);
  return (
    <ArrivalLine
      icon={MessageSquare}
      arrival={{ ...a, name: threadName(sessions, a.id, a.name) }}
      onName={listed ? () => actions.select(a.id) : undefined}
      row={row}
    />
  );
}

/** The list shows when it was. */
const placed = (row?: RowProps) => !!row?.clock || row?.at !== undefined;

function SubagentLine({ item, row }: Readonly<{ item: Item; row?: RowProps }>) {
  const id = item.subagent_end!.id;
  const agent = useScope((d) => d.subagents.find((s) => s.id === id));
  const actions = useActions();
  const arrival = agentArrival(item, agent);
  return (
    <ArrivalLine
      icon={Workflow}
      arrival={arrival}
      onName={actions && (() => actions.show(id))}
      took={arrival.took ?? (!placed(row) && <StepClock at={item.time} />)}
      row={row}
    />
  );
}

/** The subagents whose end an agent took here (`subagent_end`): one line, or one for several that came together, which opens onto theirs. */
export function SubagentEnds({ items, row }: Readonly<{ items: Item[]; row?: RowProps }>) {
  const agents = useScope((d) => d.subagents);
  if (items.length === 1) return <SubagentLine item={items[0]} row={row} />;
  const { words, failed } = endsWords(items, agents ?? []);
  return (
    <ArrivalLine
      icon={Workflow}
      arrival={{ name: '', did: words, failed }}
      took={!placed(row) && <StepClock at={items.at(-1)!.time} />}
      row={row}
      steps={() => items.map((it) => <SubagentLine key={it.id} item={it} row={{ 'data-history-anchor': it.id }} />)}
    />
  );
}
