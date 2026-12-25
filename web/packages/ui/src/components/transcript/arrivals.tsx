// The quiet line where something from another agent arrives, in the details of the turn: a subagent that ended, a Thread
// this one started that ended, another Thread's message or answer, or that no answer comes.
import { ChevronRight, Workflow, type LucideIcon } from 'lucide-react';
import { useContext, useId, useState, type ReactNode } from 'react';
import type { Item, SessionSummary, Subagent, TurnPeer } from '../../api';
import { cn } from '../../lib/cn';
import { subagentName } from '../../lib/subagents';
import { duration, firstLine, peerText, runBefore, type ThreadArrival } from '../../lib/transcript';
import { Markdown, clockTime, dateTime } from '../common';
import { useActions, useScope } from '../Subagents';
import { TaskList, useTaskActions } from '../taskActions';
import { Copyable } from './shared';

/**
 * One line, cut at its end: who (a link to the subagent's view or the Thread), what came of it with the first words of
 * its text, and when. The line but for the name opens the whole text under it; a screen reader hears the name there too.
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
  asideTurn,
  className,
  children,
}: Readonly<{
  /** Its glyph, where no step of the turn's details has it. */
  icon?: LucideIcon;
  name: string;
  onName?: () => void;
  did: string;
  text?: string;
  /** The words are said to this Thread: they stand in quotes. */
  quote?: boolean;
  failed?: boolean;
  /** A word before the time (a steer that waits or did not arrive). */
  note?: ReactNode;
  end?: ReactNode;
  asideTurn?: string;
  className?: string;
  /** What the line opens in place of its text. */
  children?: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [nameId, restId, bodyId] = [`${id}name`, `${id}rest`, `${id}body`];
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
      {note && <> {note}</>}
      {end && (
        <>
          {' '}
          <span className="shrink-0 text-stamp tabular-nums">{end}</span>
        </>
      )}
    </>
  );
  const REST = 'flex min-w-0 flex-1 items-center gap-1.5 pointer-coarse:min-h-11';
  return (
    <div data-arrival="" className={cn('min-w-0 text-caption text-muted', className)}>
      <div className={cn('flex min-w-0 items-center gap-1.5', Icon ? 'min-h-7' : 'min-h-6')}>
        {Icon && <Icon aria-hidden="true" className="size-3.5 shrink-0 text-faint" />}
        {onName ? (
          <button
            type="button"
            id={nameId}
            className="max-w-1/2 shrink-0 truncate font-medium text-body underline-offset-2 hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            onClick={onName}
          >
            {name}
          </button>
        ) : (
          name && (
            <span id={nameId} className="max-w-1/2 shrink-0 truncate font-medium text-body">
              {name}
            </span>
          )
        )}
        {opens ? (
          <button
            type="button"
            id={restId}
            aria-labelledby={name ? `${nameId} ${restId}` : undefined}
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
            <Copyable text={text} label="Copy message" asideTurn={asideTurn} className={cn('mb-4', Icon && 'ml-5')}>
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

/** The name of another Thread: its own while the list has it, else the one that was recorded. */
export function threadName(sessions: readonly SessionSummary[], id: string, recorded = ''): string {
  const live = sessions.find((s) => s.id === id);
  return live?.name || live?.title || recorded || 'New thread';
}

/** Another Thread's message, or its answer to this Thread's. The name of a deleted Thread opens nothing. */
export function PeerLine({ peer, item, asideTurn }: Readonly<{ peer: TurnPeer; item: Item; asideTurn?: string }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  const listed = sessions.some((s) => s.id === peer.from);
  const steer = item.steer_status;
  return (
    <ArrivalLine
      name={threadName(sessions, peer.from, peer.from_name)}
      onName={listed ? () => actions.select(peer.from) : undefined}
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
      asideTurn={asideTurn}
    />
  );
}

/** What came from a Thread this one started or wrote to: its end, or that it gave no answer. */
export function ThreadLine({ arrival: a }: Readonly<{ arrival: ThreadArrival }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  const listed = sessions.some((s) => s.id === a.id);
  return (
    <ArrivalLine
      name={threadName(sessions, a.id, a.name)}
      onName={listed ? () => actions.select(a.id) : undefined}
      did={a.did}
      text={a.text}
      failed={a.failed}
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

function SubagentLine({ item, step, className }: Readonly<{ item: Item; step?: boolean; className?: string }>) {
  const id = item.subagent_end!.id;
  const agent = useScope((d) => d.subagents.find((s) => s.id === id));
  const actions = useActions();
  const { did, took } = endOf(item, agent);
  return (
    <ArrivalLine
      icon={step ? undefined : Workflow}
      name={agent ? subagentName(agent) : item.subagent_end!.name || 'Subagent'}
      onName={actions && (() => actions.show(id))}
      did={did}
      text={(did === 'failed' && agent?.error) || item.text}
      failed={did === 'failed'}
      end={took ?? (!step && <Clock at={item.time} />)}
      className={className}
    />
  );
}

/**
 * The subagents whose end an agent took here (`subagent_end`): one line, or one for several that came together. As a
 * `step` of the turn's details its glyph and its clock are the step's.
 */
export function SubagentEnds({
  items,
  step,
  className,
}: Readonly<{ items: Item[]; step?: boolean; className?: string }>) {
  const agents = useScope((d) => d.subagents);
  if (items.length === 1) return <SubagentLine item={items[0]} step={step} className={className} />;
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
      icon={step ? undefined : Workflow}
      name=""
      did={
        parts.length === 1
          ? `${items.length} subagents ${parts[0].did}`
          : `${items.length} subagents: ${parts.map((p) => `${p.n} ${p.did}`).join(', ')}`
      }
      failed={parts.length === 1 && parts[0].did === 'failed'}
      end={!step && <Clock at={items.at(-1)!.time} />}
      className={className}
    >
      <div className={cn('flex flex-col', step ? 'ml-3' : 'ml-5')}>
        {items.map((it) => (
          <div key={it.id} data-history-anchor={it.id}>
            <SubagentLine item={it} step={step} />
          </div>
        ))}
      </div>
    </ArrivalLine>
  );
}
