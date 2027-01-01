// The events of a started Thread as steps, and its hand-off report.
import { Step } from '@nodaic/chat';
import { Code, DescriptionList, Text, type Tone } from '@nodaic/ui';
import {
  Archive,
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
  type LucideIcon,
} from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type { ChildEvent, HandoffReport } from '../../api';
import { plural } from '../../lib/plural';
import { WAITING } from '../../lib/tasks';
import { clockTime, dateTime } from '../common';

/** The column of the clocks: with "AM" and "PM", all rows need the room of "10:26 AM". */
export const CLOCKS = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 ? 'long' : true;

/** How a started Thread's turn or stage ended, in the card's words: the state word, the timeline's words and the mark. */
const CHILD_ENDS: Record<string, { state: string; words: string; icon: LucideIcon; tone: Tone }> = {
  completed: { state: 'Completed', words: 'completed', icon: CircleCheck, tone: 'success' },
  owner: { state: 'Stopped by you', words: 'stopped by you', icon: CircleStop, tone: 'neutral' },
  cancelled: { state: 'Stopped', words: 'stopped', icon: CircleStop, tone: 'neutral' },
  failed: { state: 'Failed', words: 'failed', icon: TriangleAlert, tone: 'danger' },
  retrying: { state: 'Retrying', words: 'retrying', icon: RotateCw, tone: 'warning' },
  interrupted: { state: 'Interrupted', words: 'interrupted', icon: Pause, tone: 'warning' },
  settled: { state: 'Settled', words: 'settled', icon: Archive, tone: 'neutral' },
  archived: { state: 'Archived', words: 'archived', icon: Archive, tone: 'neutral' },
  // It has no turn yet, or waits for its next one.
  waiting: { state: WAITING, words: 'waiting to start', icon: Hourglass, tone: 'neutral' },
};
export const childEnd = (code = ''): (typeof CHILD_ENDS)[string] =>
  CHILD_ENDS[code] ?? {
    state: code.charAt(0).toUpperCase() + code.slice(1),
    words: code,
    icon: CircleStop,
    tone: 'neutral',
  };
/** A stage change is not a turn's end. */
export const turnEnd = (e: ChildEvent) => e.kind === 'end' && e.end !== 'settled' && e.end !== 'archived';
export const filesChanged = (n: number) => `${plural(n, 'file')} changed`;

export function ChildEventRow({ event, pending }: Readonly<{ event: ChildEvent; pending: boolean }>) {
  const clock = (
    <time dateTime={event.at} title={dateTime(event.at, true)}>
      {clockTime(event.at)}
    </time>
  );
  switch (event.kind) {
    case 'started':
      return <Step clock={clock} icon={<CornerDownRight aria-hidden="true" />} title="Started by this thread" />;
    case 'ask': {
      const ask = event.ask ?? '';
      return (
        <Step
          clock={clock}
          icon={<MessageCircleQuestion aria-hidden="true" />}
          title={event.answer ? `${ask} · you answered ${event.answer}` : ask}
          wrap
          // Without it a screen reader calls a question that waits "Done".
          state={pending ? 'waiting' : 'done'}
          result={pending ? 'waiting for you' : event.expired && !event.answer ? 'expired' : undefined}
          tone={pending ? 'attention' : undefined}
        />
      );
    }
    case 'end': {
      const end = childEnd(event.end);
      return (
        <Step
          clock={clock}
          icon={<end.icon aria-hidden="true" />}
          state={event.end === 'failed' ? 'failed' : 'done'}
          title={[
            turnEnd(event) ? `Turn ended · ${end.words}` : end.state,
            event.files ? filesChanged(event.files) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          // The words say how it ended.
          stateLabel={event.end === 'failed' ? '' : undefined}
        />
      );
    }
    case 'report':
      return (
        <Step
          clock={clock}
          icon={<ClipboardCheck aria-hidden="true" />}
          title="Hand-off report"
          below={event.report && <ReportRows report={event.report} />}
        />
      );
    default:
      return <Step clock={clock} icon={<MessageCircle aria-hidden="true" />} title="You sent it a message" />;
  }
}

/** A hand-off report's rows under its event: the checks it lists (failed and unverified only), the commits ahead, the merge check. */
function ReportRows({ report: r }: Readonly<{ report: HandoffReport }>) {
  const more = (r.failed ?? 0) + (r.unverified ?? 0) - (r.checks?.length ?? 0);
  const base = r.base ? <Code>{r.base}</Code> : 'its base';
  const rows: [string, ReactNode][] = [];
  if (r.checks?.length)
    rows.push([
      'Checks',
      <>
        {r.checks.map((c, i) => (
          <span key={i} className="block">
            <Code>{c.command}</Code>{' '}
            <Text as="span" tone={c.failed ? 'danger' : 'neutral'}>
              {c.failed ? 'failed' : 'unverified'}
            </Text>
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
        {r.ahead} ahead of {base}
        {r.branch && (
          <>
            {' '}
            on <Code>{r.branch}</Code>
          </>
        )}
      </>,
    ]);
  if (r.merge)
    rows.push([
      'Merge',
      r.merge === 'clean' ? (
        <>Merges into {base} without conflicts (read-only check)</>
      ) : r.merge === 'merged' ? (
        <>Already merged into {base}</>
      ) : r.merge === 'conflicts' ? (
        <>
          <Text as="span" tone="danger">
            Conflicts
          </Text>
          {!!r.conflicts?.length && ' in '}
          {r.conflicts?.map((f, i) => (
            <Fragment key={f}>
              {i > 0 && ', '}
              <Code>{f}</Code>
            </Fragment>
          ))}
        </>
      ) : (
        'Merge check unavailable'
      ),
    ]);
  return <DescriptionList compact items={rows.map(([label, value]) => ({ key: label, label, value }))} />;
}

/** A hand-off report on the card's second line: a failed check in its tone, the commits ahead, how it merges. Passes are never listed, so none are counted. */
export function reportFacts(r: HandoffReport): ReactNode[] {
  const facts: ReactNode[] = [];
  const failure = (words: string) => (
    <Text as="span" tone="danger">
      {words}
    </Text>
  );
  if (r.failed) facts.push(failure(`${plural(r.failed, 'check')} failed`));
  if (r.unverified) facts.push(`${plural(r.unverified, 'check')} unverified`);
  if (r.ahead !== undefined)
    facts.push(
      <>
        {r.ahead ? plural(r.ahead, 'commit') : 'no commits'} ahead
        {r.base && (
          <>
            {' '}
            of <Code>{r.base}</Code>
          </>
        )}
      </>,
    );
  if (r.merge === 'clean') facts.push('merges clean');
  if (r.merge === 'merged') facts.push('already merged');
  if (r.merge === 'conflicts') facts.push(failure('merge conflicts'));
  return facts;
}
