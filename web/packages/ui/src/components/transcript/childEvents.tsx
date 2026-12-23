// The events of a started Thread as steps, and its hand-off report.
import {
  Archive,
  ArrowUp,
  Check,
  CircleCheck,
  CircleStop,
  ClipboardCheck,
  CornerDownRight,
  Hourglass,
  MessageCircle,
  MessageCircleQuestion,
  Pause,
  RotateCw,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type { ChildEvent, HandoffReport } from '../../api';
import { cn } from '../../lib/cn';
import { plural } from '../../lib/plural';
import { WAITING } from '../../lib/tasks';
import { STEP_GRID, StepFrame, type Edge } from './stepFrame';

/** How a started Thread's turn or stage ended, in the card's words: the state word, the timeline's words and the mark. */
const CHILD_ENDS: Record<string, { state: string; words: string; icon: LucideIcon; tone: string }> = {
  completed: { state: 'Completed', words: 'completed', icon: CircleCheck, tone: 'text-success' },
  owner: { state: 'Stopped by you', words: 'stopped by you', icon: CircleStop, tone: 'text-faint' },
  cancelled: { state: 'Stopped', words: 'stopped', icon: CircleStop, tone: 'text-faint' },
  failed: { state: 'Failed', words: 'failed', icon: TriangleAlert, tone: 'text-error' },
  retrying: { state: 'Retrying', words: 'retrying', icon: RotateCw, tone: 'text-warning' },
  interrupted: { state: 'Interrupted', words: 'interrupted', icon: Pause, tone: 'text-warning' },
  settled: { state: 'Settled', words: 'settled', icon: Archive, tone: 'text-faint' },
  archived: { state: 'Archived', words: 'archived', icon: Archive, tone: 'text-faint' },
  // It has no turn yet, or waits for its next one.
  waiting: { state: WAITING, words: 'waiting to start', icon: Hourglass, tone: 'text-faint' },
};
export const childEnd = (code = '') =>
  CHILD_ENDS[code] ?? {
    state: code.charAt(0).toUpperCase() + code.slice(1),
    words: code,
    icon: CircleStop,
    tone: 'text-faint',
  };
/** A stage change is not a turn's end. */
export const turnEnd = (e: ChildEvent) => e.kind === 'end' && e.end !== 'settled' && e.end !== 'archived';
export const filesChanged = (n: number) => `${plural(n, 'file')} changed`;

export function ChildEventRow({
  event,
  pending,
  edge,
  tabIndex,
}: Readonly<{ event: ChildEvent; pending: boolean; edge: Edge; tabIndex?: number }>) {
  const words = 'py-[3px] text-caption break-words text-body';
  // A question may wrap: its clock stays on its first line.
  const grid = cn(STEP_GRID, '[&>span:first-child]:self-start');
  switch (event.kind) {
    case 'started':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<CornerDownRight aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
        >
          <div className={words}>Started by this thread</div>
        </StepFrame>
      );
    case 'ask':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<MessageCircleQuestion aria-hidden="true" />}
          iconClass="text-attention"
          edge={edge}
          className={grid}
        >
          <div className={words}>
            {event.ask}
            {event.answer !== undefined && event.answer !== '' && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-attention">you answered</span>{' '}
                <span className="font-medium text-ink">{event.answer}</span>
              </>
            )}
            {event.expired && !event.answer && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-muted">expired</span>
              </>
            )}
            {pending && (
              <>
                <span className="text-faint"> · </span>
                <span className="text-attention">waiting for you</span>
              </>
            )}
          </div>
        </StepFrame>
      );
    case 'end': {
      const end = childEnd(event.end);
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<end.icon aria-hidden="true" />}
          iconClass={end.tone}
          edge={edge}
          className={grid}
        >
          <div className={words}>
            {turnEnd(event) ? (
              <>
                Turn ended<span className="text-faint"> · </span>
                {end.words}
              </>
            ) : (
              end.state
            )}
            {!!event.files && (
              <>
                <span className="text-faint"> · </span>
                {filesChanged(event.files)}
              </>
            )}
          </div>
        </StepFrame>
      );
    }
    case 'report':
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<ClipboardCheck aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
          under={event.report && <ReportRows report={event.report} />}
        >
          <div className={words}>Hand-off report</div>
        </StepFrame>
      );
    default:
      return (
        <StepFrame
          tabIndex={tabIndex}
          at={event.at}
          icon={<MessageCircle aria-hidden="true" />}
          iconClass="text-faint"
          edge={edge}
          className={grid}
        >
          <div className={words}>You sent it a message</div>
        </StepFrame>
      );
  }
}

const Ref = ({ name }: Readonly<{ name: string }>) => <code className="font-mono text-code-sm text-body">{name}</code>;

/** A hand-off report's rows under its event: the checks it lists (failed and unverified only), the commits ahead, the merge check. */
function ReportRows({ report: r }: Readonly<{ report: HandoffReport }>) {
  const more = (r.failed ?? 0) + (r.unverified ?? 0) - (r.checks?.length ?? 0);
  const rows: [string, ReactNode][] = [];
  if (r.checks?.length)
    rows.push([
      'Checks',
      <>
        {r.checks.map((c, i) => (
          <span key={i} className="block">
            <Ref name={c.command} />{' '}
            <span className={cn(c.failed && 'text-error')}>{c.failed ? 'failed' : 'unverified'}</span>
            {c.detail && c.detail !== 'failed' && `, ${c.detail}`}
          </span>
        ))}
        {more > 0 && <span className="block">{plural(more, 'more check')}</span>}
      </>,
    ]);
  if (r.ahead !== undefined)
    rows.push([
      'Commits',
      <>
        {r.ahead} ahead of {r.base ? <Ref name={r.base} /> : 'its base'}
        {r.branch && (
          <>
            {' '}
            on <Ref name={r.branch} />
          </>
        )}
      </>,
    ]);
  if (r.merge)
    rows.push([
      'Merge',
      r.merge === 'clean' ? (
        <>Merges into {r.base ? <Ref name={r.base} /> : 'its base'} without conflicts (read-only check)</>
      ) : r.merge === 'merged' ? (
        <>Already merged into {r.base ? <Ref name={r.base} /> : 'its base'}</>
      ) : r.merge === 'conflicts' ? (
        <span className="text-error">
          Conflicts
          {r.conflicts?.length ? (
            <>
              {' '}
              in{' '}
              {r.conflicts.map((f, i) => (
                <Fragment key={f}>
                  {i > 0 && ', '}
                  <Ref name={f} />
                </Fragment>
              ))}
            </>
          ) : null}
        </span>
      ) : (
        'Merge check unavailable'
      ),
    ]);
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 pb-1 text-caption text-body">
      {rows.map(([term, value]) => (
        <Fragment key={term}>
          <dt className="text-muted">{term}</dt>
          <dd className="m-0 break-words">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** A hand-off report on the card's second line: a failed check in red, the commits ahead, how it merges. Passes are never listed, so none are counted. */
export function reportFacts(r: HandoffReport): ReactNode[] {
  const facts: ReactNode[] = [];
  if (r.failed)
    facts.push(
      <span className="inline-flex items-center gap-1 font-medium text-error">
        <X aria-hidden="true" className="size-3" />
        {plural(r.failed, 'check')} failed
      </span>,
    );
  if (r.unverified) facts.push(<>{plural(r.unverified, 'check')} unverified</>);
  if (r.ahead !== undefined)
    facts.push(
      <span className="inline-flex items-center gap-1">
        <ArrowUp aria-hidden="true" className="size-3 text-faint" />
        {r.ahead ? plural(r.ahead, 'commit') : 'no commits'} ahead
        {r.base && (
          <>
            {' '}
            of <Ref name={r.base} />
          </>
        )}
      </span>,
    );
  if (r.merge === 'clean' || r.merge === 'merged')
    facts.push(
      <span className="inline-flex items-center gap-1">
        <Check aria-hidden="true" className="size-3 text-faint" />
        {r.merge === 'clean' ? 'merges clean' : 'already merged'}
      </span>,
    );
  if (r.merge === 'conflicts')
    facts.push(
      <span className="inline-flex items-center gap-1 text-error">
        <TriangleAlert aria-hidden="true" className="size-3" />
        merge conflicts
      </span>,
    );
  return facts;
}
