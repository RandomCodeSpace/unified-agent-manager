// The captions of the turns uam starts on its own: a started Thread's end, a restart or the budget, and a pipeline or a review.
import { ChevronRight, Gauge, RotateCw, Ship, Zap } from 'lucide-react';
import { Fragment, useContext, useId, useState } from 'react';
import type { TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { clockTime, dateTime } from '../common';
import { TaskList, useTaskActions } from '../taskActions';
import { Uam } from '../ui/uam';
import type { Wake } from './shared';

/** The turn uam started to deliver a started Thread's end note (DESIGN.md wake caption): a caption, not the owner's message, so it has no Edit. */
export function WakeCaption({ timing, className }: Readonly<{ timing: Wake; className?: string }>) {
  const actions = useTaskActions();
  const { sessions } = useContext(TaskList);
  return (
    <div role="note" className={cn('flex min-h-7 items-start gap-1.5 text-caption text-muted', className)}>
      <Zap aria-hidden="true" className="mt-1.5 size-3 shrink-0 text-faint" />
      <span className="py-1">
        <Uam /> woke this thread:{' '}
        {(timing.woke ?? []).map((w, i) => {
          const live = sessions.find((s) => s.id === w.thread);
          const name = live?.name || live?.title || w.name || 'a thread it started';
          return (
            <Fragment key={i}>
              {i > 0 && ' and '}
              {w.thread ? (
                <button
                  type="button"
                  className="font-medium text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
                  onClick={() => actions.select(w.thread)}
                >
                  {name}
                </button>
              ) : (
                name
              )}
              {w.end === 'finished' ? ' finished' : ` was ${w.end}`}
            </Fragment>
          );
        })}
        <span className="text-faint"> · </span>
        <time dateTime={timing.started_at} title={dateTime(timing.started_at)} className="text-meta">
          {clockTime(timing.started_at)}
        </time>
      </span>
    </div>
  );
}

/** A prompt uam sent on its own, and when: its turn's timing and the text the agent got. */
export interface UamPromptTurn {
  timing: TurnTiming;
  text?: string;
}

/** What each prompt uam sends on its own asked the agent: one caption, several folded, and a row of the opened list. */
const UAM_PROMPTS: Record<NonNullable<TurnTiming['uam_prompt']>, { one: string; fold: string; row: string }> = {
  resume_answer: {
    one: 'asked the agent to repeat its question',
    fold: 'while this question waited · asked again each time',
    row: 'The question was asked again.',
  },
  resume_permission: {
    one: 'asked the agent to retry the action that needed permission',
    fold: 'while this permission waited · asked again each time',
    row: 'The action that needed permission was tried again.',
  },
  resume: {
    one: 'asked the agent to continue the unfinished work',
    fold: '· asked the agent to continue each time',
    row: 'The agent was asked to continue.',
  },
  wrap: { one: 'asked the agent for a handoff', fold: '', row: '' },
  ship: { one: 'asked the agent to commit, push and open the request', fold: '', row: '' },
};

/**
 * The prompts uam sent on its own: the note after a restart, the budget's wrap-up and a Ship's. A muted caption as the
 * wake caption is, never the owner's message, so it has no Edit; its chevron opens the exact text the agent got. Restarts in a row fold
 * into one caption with their count, which opens to one row per restart.
 */
export function UamPromptCaption({ turns, className }: Readonly<{ turns: UamPromptTurn[]; className?: string }>) {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const last = turns.at(-1)!;
  const kind = last.timing.uam_prompt ?? 'resume';
  const [Icon, did] =
    kind === 'wrap'
      ? [Gauge, ' stopped the work at the budget']
      : kind === 'ship'
        ? [Ship, ' ships this thread']
        : [RotateCw, ' restarted'];
  const dot = <span className="text-faint"> · </span>;
  const same = turns.every((t) => t.timing.uam_prompt === kind);
  const at = last.timing.started_at;
  return (
    <div role="note" className={cn('flex flex-col gap-1 text-caption text-muted', className)}>
      <div className="flex min-h-7 items-start gap-1.5">
        <Icon aria-hidden="true" className="mt-1.5 size-3 shrink-0 text-faint" />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={textId}
          className="py-1 text-left hover:text-body pointer-coarse:min-h-11"
          onClick={() => setOpen(!open)}
        >
          <Uam />
          {did}
          {turns.length > 1 ? (
            <>
              {` ${turns.length} times `}
              {same ? UAM_PROMPTS[kind].fold : '· asked the agent to pick up each time'}
              {dot}
              {'last '}
            </>
          ) : (
            <>
              {dot}
              {UAM_PROMPTS[kind].one}
              {dot}
            </>
          )}
          <time dateTime={at} title={dateTime(at)} className="text-meta">
            {clockTime(at)}
          </time>
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'ml-1 inline size-3 align-[-0.1em] text-faint transition-transform duration-120 ease-app',
              open && 'rotate-z-90',
            )}
          />
        </button>
      </div>
      {open && (
        <div id={textId} className="ml-4.5 flex flex-col gap-1 border-l border-hairline pl-3">
          {turns.length > 1 && (
            <ol aria-label="Restarts" className="m-0 flex list-none flex-col p-0">
              {turns.map((t) => (
                <li key={t.timing.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
                  <time dateTime={t.timing.started_at} className="text-meta tabular-nums">
                    {clockTime(t.timing.started_at, true)}
                  </time>
                  <span>Restarted. {UAM_PROMPTS[t.timing.uam_prompt ?? 'resume'].row}</span>
                </li>
              ))}
            </ol>
          )}
          {last.text && (
            <pre className="m-0 max-h-80 overflow-auto rounded-sm bg-sunken p-2 font-sans text-caption whitespace-pre-wrap [overflow-wrap:anywhere] text-body">
              {last.text}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** The turn uam started to send a failed pipeline or new review comments back (process note): a caption, not the owner's message, so it has no Edit; Show log or Show comments reveals what was sent. */
export function CICaption({
  timing,
  text,
  className,
}: Readonly<{ timing: TurnTiming; text?: string; className?: string }>) {
  const [open, setOpen] = useState(false);
  const logId = useId();
  const ci = timing.ci!;
  const review = !!ci.comments;
  const label = review || ci.why ? ci.ref : ci.pipeline;
  const link = ci.url ? (
    <a
      href={ci.url}
      target="_blank"
      rel="noreferrer"
      className="text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
    >
      {label}
    </a>
  ) : (
    label
  );
  return (
    <div role="note" className={cn('flex flex-col gap-1 text-caption text-muted', className)}>
      <span className={cn('border-l-2 py-0.5 pl-2', review ? 'border-hairline-strong' : 'border-error')}>
        {review ? (
          <>
            {link}
            <span className="text-faint"> · </span>
            {ci.comments} new review {ci.comments === 1 ? 'comment' : 'comments'}
            <span className="text-faint"> · </span>
            <Uam /> sent {ci.comments === 1 ? 'it' : 'them'} back
          </>
        ) : ci.why ? (
          <>
            {link} {ci.why}
            <span className="text-faint"> · </span>
            <Uam /> asked the agent to solve it ({ci.round} of {ci.of})
          </>
        ) : (
          <>
            Pipeline {link} failed on <code className="font-mono text-body">{ci.branch}</code>
            {!!ci.jobs?.length && (
              <>
                <span className="text-faint"> · </span>
                <span className="font-medium text-error">{ci.jobs.join(', ')}</span>
              </>
            )}
            <span className="text-faint"> · </span>
            <Uam /> sent the failing log back ({ci.round} of {ci.of})
          </>
        )}
        {text && (
          <>
            {' '}
            <button
              type="button"
              aria-expanded={open}
              aria-controls={logId}
              className="text-file-link underline-offset-2 hover:underline"
              onClick={() => setOpen(!open)}
            >
              {open ? 'Hide' : 'Show'} {review ? 'comments' : ci.why ? 'message' : 'log'}
            </button>
          </>
        )}
      </span>
      {open && (
        <pre
          id={logId}
          className="max-h-80 overflow-auto rounded-sm bg-sunken p-2 font-mono text-meta whitespace-pre-wrap text-body"
        >
          {text}
        </pre>
      )}
    </div>
  );
}
