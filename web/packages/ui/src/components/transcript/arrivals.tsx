// The quiet line where something from another agent arrives, in the details of the turn: a subagent that ended, a Thread
// this one started that ended, another Thread's message or answer, or that no answer comes.
import { Step } from '@nodaic/chat';
import { Text } from '@nodaic/ui';
import { ArrowUpRight, MessageSquare, Reply, Workflow, type LucideIcon } from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import type { Item, SessionSummary, Subagent, TurnPeer } from '../../api';
import { subagentName } from '../../lib/subagents';
import { duration, firstLine, peerText, runBefore, type ThreadArrival } from '../../lib/transcript';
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
  name,
  onName,
  did,
  text = '',
  quote = false,
  failed = false,
  note,
  took,
  asideTurn,
  row,
  steps,
}: Readonly<{
  icon: LucideIcon;
  name: string;
  onName?: () => void;
  did: string;
  text?: string;
  /** The words are said to this Thread: they stand in quotes. */
  quote?: boolean;
  failed?: boolean;
  /** A word for a message that waits or did not arrive. */
  note?: { text: string; failed?: boolean };
  took?: ReactNode;
  asideTurn?: string;
  row?: RowProps;
  /** The lines that it opens in place of its text. */
  steps?: () => ReactNode;
}>) {
  const words = firstLine(text);
  const said = did + (words && (quote ? `: “${words}”` : `: ${words}`));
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

/** The name of another Thread: its own while the list has it, else the one that was recorded. */
export function threadName(sessions: readonly SessionSummary[], id: string, recorded = ''): string {
  const live = sessions.find((s) => s.id === id);
  return live?.name || live?.title || recorded || 'New thread';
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
  const steer = item.steer_status;
  return (
    <ArrivalLine
      icon={peer.reply ? Reply : MessageSquare}
      name={threadName(sessions, peer.from, peer.from_name)}
      onName={listed ? () => actions.select(peer.from) : undefined}
      did={peer.reply ? 'answered' : 'asked'}
      text={peerText(item.text ?? '')}
      quote
      note={
        steer === 'not_delivered'
          ? { text: 'Not delivered', failed: true }
          : steer === 'accepted'
            ? { text: 'Accepted' }
            : undefined
      }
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
      name={threadName(sessions, a.id, a.name)}
      onName={listed ? () => actions.select(a.id) : undefined}
      did={a.did}
      text={a.text}
      failed={a.failed}
      row={row}
    />
  );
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

function SubagentLine({ item, row }: Readonly<{ item: Item; row?: RowProps }>) {
  const id = item.subagent_end!.id;
  const agent = useScope((d) => d.subagents.find((s) => s.id === id));
  const actions = useActions();
  const { did, took } = endOf(item, agent);
  return (
    <ArrivalLine
      icon={Workflow}
      name={agent ? subagentName(agent) : item.subagent_end!.name || 'Subagent'}
      onName={actions && (() => actions.show(id))}
      did={did}
      text={(did === 'failed' && agent?.error) || item.text}
      failed={did === 'failed'}
      took={took ?? (!row?.clock && <StepClock at={item.time} />)}
      row={row}
    />
  );
}

/** The subagents whose end an agent took here (`subagent_end`): one line, or one for several that came together, which opens onto theirs. */
export function SubagentEnds({ items, row }: Readonly<{ items: Item[]; row?: RowProps }>) {
  const agents = useScope((d) => d.subagents);
  if (items.length === 1) return <SubagentLine item={items[0]} row={row} />;
  const ends = items.map(
    (it) =>
      endOf(
        it,
        agents?.find((s) => s.id === it.subagent_end!.id),
      ).did,
  );
  const parts = ['finished', 'failed', 'stopped']
    .map((did) => ({ did, n: ends.filter((e) => e === did).length }))
    .filter((p) => p.n > 0);
  return (
    <ArrivalLine
      icon={Workflow}
      name=""
      did={
        parts.length === 1
          ? `${items.length} subagents ${parts[0].did}`
          : `${items.length} subagents: ${parts.map((p) => `${p.n} ${p.did}`).join(', ')}`
      }
      failed={parts.length === 1 && parts[0].did === 'failed'}
      took={!row?.clock && <StepClock at={items.at(-1)!.time} />}
      row={row}
      steps={() => items.map((it) => <SubagentLine key={it.id} item={it} row={{ 'data-history-anchor': it.id }} />)}
    />
  );
}
