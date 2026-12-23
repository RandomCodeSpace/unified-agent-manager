// The quiet line where something from another agent arrives, before the words that follow from it: a subagent that
// ended, a Thread this one started that ended, another Thread's message or answer, or that no answer comes.
import { ChevronRight, MessageSquare, Reply, Workflow } from 'lucide-react';
import { useContext, useId, useState, type ReactNode } from 'react';
import type { Item, Subagent, TurnPeer, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { subagentName } from '../../lib/subagents';
import { duration, firstLine, peerText, runBefore, type ThreadArrival } from '../../lib/transcript';
import { Markdown, clockTime, dateTime } from '../common';
import { useActions, useScope } from '../Subagents';
import { TaskList, useTaskActions } from '../taskActions';
import { Copyable } from './shared';

/**
 * One line, cut at its end: who (a link to the subagent's view or the Thread), what came of it with the first words of
 * its text, and when. The line but for the name opens the whole text under it.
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
  end,
  anchor,
  asideTurn,
  className,
  children,
}: Readonly<{
  icon: typeof Reply;
  name: string;
  onName?: () => void;
  did: string;
  text?: string;
  /** The words are said to this Thread: they stand in quotes. */
  quote?: boolean;
  failed?: boolean;
  /** A word before the time (a steer that waits or did not arrive). */
  note?: ReactNode;
  end: ReactNode;
  anchor?: string;
  asideTurn?: string;
  className?: string;
  /** What the line opens in place of its text. */
  children?: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const words = firstLine(text);
  const opens = !!text || !!children;
  const rest = (
    <>
      <span className={cn('min-w-0 flex-1 truncate text-left', failed && 'text-error')}>
        {did}
        {words && (quote ? `: “${words}”` : `: ${words}`)}
      </span>
      {opens && (
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3 shrink-0 text-faint transition-transform duration-120 ease-app', open && 'rotate-z-90')}
        />
      )}
      {note}
      <span className="shrink-0 text-stamp tabular-nums">{end}</span>
    </>
  );
  const REST = 'flex min-w-0 flex-1 items-center gap-1.5 pointer-coarse:min-h-11';
  return (
    <div data-arrival="" data-history-anchor={anchor} className={cn('min-w-0 text-caption text-muted', className)}>
      <div className="flex min-h-7 min-w-0 items-center gap-1.5">
        <Icon aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
        {onName ? (
          <button
            type="button"
            className="max-w-1/2 shrink-0 truncate font-medium text-body underline-offset-2 hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            onClick={onName}
          >
            {name}
          </button>
        ) : (
          name && <span className="max-w-1/2 shrink-0 truncate font-medium text-body">{name}</span>
        )}
        {opens ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            className={cn(REST, 'hover:text-body')}
            onClick={() => setOpen(!open)}
          >
            {rest}
          </button>
        ) : (
          <span className={REST}>{rest}</span>
        )}
      </div>
      {open && (
        <div id={bodyId}>
          {children ?? (
            <Copyable text={text} label="Copy message" asideTurn={asideTurn} className="ml-5 mb-4">
              <Markdown
                text={text}
                className="border-l border-hairline-strong pl-3 text-ui text-body"
                breaks
                tally={false}
                rich={false}
                uam
              />
            </Copyable>
          )}
        </div>
      )}
    </div>
  );
}

const Clock = ({ at }: Readonly<{ at: string }>) => (
  <time dateTime={at} title={dateTime(at)}>
    {clockTime(at)}
  </time>
);

/** Another Thread's message, or its answer to this Thread's. */
export function PeerLine({
  peer,
  item,
  className,
  asideTurn,
}: Readonly<{ peer: TurnPeer; item: Item; className?: string; asideTurn?: string }>) {
  const actions = useTaskActions();
  const live = useContext(TaskList).sessions.find((s) => s.id === peer.from);
  const steer = item.steer_status;
  return (
    <ArrivalLine
      icon={peer.reply ? Reply : MessageSquare}
      name={live?.name || live?.title || peer.from_name || 'New thread'}
      onName={() => actions.select(peer.from)}
      did={peer.reply ? 'answered' : 'asked'}
      text={peerText(item.text ?? '')}
      quote
      note={
        steer === 'not_delivered' ? (
          <span className="shrink-0 text-error">Not delivered</span>
        ) : (
          steer === 'accepted' && <span className="shrink-0">Accepted</span>
        )
      }
      end={<Clock at={item.time} />}
      anchor={item.id}
      asideTurn={asideTurn}
      className={className}
    />
  );
}

/** What came from a Thread this one started or wrote to: its end, or that it gave no answer. */
export function ThreadLine({
  arrival: a,
  at,
  className,
}: Readonly<{ arrival: ThreadArrival; at: string; className?: string }>) {
  const actions = useTaskActions();
  const live = useContext(TaskList).sessions.find((s) => s.id === a.id);
  return (
    <ArrivalLine
      icon={MessageSquare}
      name={live?.name || live?.title || a.name || 'New thread'}
      onName={a.id ? () => actions.select(a.id) : undefined}
      did={a.did}
      text={a.text}
      failed={a.failed}
      end={<Clock at={at} />}
      className={className}
    />
  );
}

/** The Threads whose news started a turn (`woke`), each with what its note in that turn says. */
export function WakeLines({
  timing,
  notes,
  className,
}: Readonly<{ timing: Pick<TurnTiming, 'woke' | 'started_at'>; notes: ThreadArrival[]; className?: string }>) {
  return (
    <div className={cn('flex flex-col', className)}>
      {(timing.woke ?? []).map((w, i) => {
        const note = notes.find((n) => n.id === w.thread);
        const did = w.end === 'finished' ? 'finished' : w.end === 'no answer' ? 'did not answer' : `was ${w.end}`;
        return (
          <ThreadLine
            key={i}
            arrival={note ?? { id: w.thread, name: w.name ?? '', did: w.why ? `${did}: ${w.why}` : did }}
            at={timing.started_at}
          />
        );
      })}
    </div>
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

function SubagentLine({ item, className }: Readonly<{ item: Item; className?: string }>) {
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
      end={took ?? <Clock at={item.time} />}
      className={className}
    />
  );
}

/** The subagents whose end the main agent took here (`subagent_end`): one line, or one for several that came together. */
export function SubagentEnds({ items, className }: Readonly<{ items: Item[]; className?: string }>) {
  const agents = useScope((d) => d.subagents);
  if (items.length === 1) return <SubagentLine item={items[0]} className={className} />;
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
      end={<Clock at={items.at(-1)!.time} />}
      className={className}
    >
      <div className="ml-5 flex flex-col">
        {items.map((it) => (
          <SubagentLine key={it.id} item={it} />
        ))}
      </div>
    </ArrivalLine>
  );
}
