// The captions of what uam does on its own, in the details of the turn: the turns it starts (a restart or the budget, a
// failed check, a pipeline or a review), and the prompt cache it kept.
import { ChevronRight, Gauge, ListChecks, ListTree, RotateCw, Ship, type LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import type { Item, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { clockTime, dateTime } from '../common';
import { Uam } from '../ui/uam';

/** A prompt uam sent on its own, and when: what it is for and the text the agent got. */
export interface UamPromptTurn {
  id: string;
  at: string;
  kind: NonNullable<TurnTiming['uam_prompt']> | 'check' | 'retry';
  text?: string;
}

/** What uam did before it sent the prompt, after its name; then what it asked the agent: one caption, several folded, and a row of the opened list. */
const RESTARTED = { icon: RotateCw, did: 'restarted' };
export const UAM_PROMPTS: Record<
  UamPromptTurn['kind'],
  { icon: LucideIcon; did: string; one: string; fold?: string; row?: string }
> = {
  resume_answer: {
    ...RESTARTED,
    one: 'asked the agent to repeat its question',
    fold: 'while this question waited · asked again each time',
    row: 'The question was asked again.',
  },
  resume_permission: {
    ...RESTARTED,
    one: 'asked the agent to retry the action that needed permission',
    fold: 'while this permission waited · asked again each time',
    row: 'The action that needed permission was tried again.',
  },
  resume: {
    ...RESTARTED,
    one: 'asked the agent to continue the unfinished work',
    fold: '· asked the agent to continue each time',
    row: 'The agent was asked to continue.',
  },
  wrap: { icon: Gauge, did: 'stopped the work at the budget', one: 'asked the agent for a handoff' },
  ship: { icon: Ship, did: 'ships this thread', one: 'asked the agent to commit, push and open the request' },
  constitution: { icon: ListTree, did: 'prepared Spec Kit', one: 'asked the agent for the constitution first' },
  check: { icon: ListChecks, did: 'ran the check, and it failed', one: 'sent the failures back' },
  retry: { icon: RotateCw, did: 'tried again', one: 'asked the agent to continue where it stopped' },
};

/**
 * The prompts uam sent on its own: the note after a restart, the budget's wrap-up, a failed check and a Ship's. A muted
 * caption, never the owner's message, so it has no Edit; its chevron opens the exact text the agent got. Restarts in a
 * row fold into one caption with their count, which opens to one row per restart.
 */
export function UamPromptCaption({ turns }: Readonly<{ turns: UamPromptTurn[] }>) {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const last = turns.at(-1)!;
  const { did, one, fold } = UAM_PROMPTS[last.kind];
  const dot = <span className="text-faint"> · </span>;
  const same = turns.every((t) => t.kind === last.kind);
  return (
    <div role="note" className="flex flex-col gap-1 text-caption text-muted">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={textId}
        className="min-h-6 w-fit py-0.5 text-left hover:text-body pointer-coarse:min-h-11"
        onClick={() => setOpen(!open)}
      >
        <Uam /> {did}
        {turns.length > 1 ? (
          <>
            {` ${turns.length} times `}
            {same ? fold : '· asked the agent to pick up each time'}
            {dot}
            {'last '}
            <time dateTime={last.at} title={dateTime(last.at)} className="text-meta">
              {clockTime(last.at)}
            </time>
          </>
        ) : (
          <>
            {dot}
            {one}
          </>
        )}
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'ml-1 inline size-3 align-[-0.1em] text-faint transition-transform duration-120 ease-app',
            open && 'rotate-z-90',
          )}
        />
      </button>
      {open && (
        <div id={textId} className="flex flex-col gap-1 border-l border-hairline pl-3">
          {turns.length > 1 && (
            <ol aria-label="Restarts" className="m-0 flex list-none flex-col p-0">
              {turns.map((t) => (
                <li key={t.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
                  <time dateTime={t.at} className="text-meta tabular-nums">
                    {clockTime(t.at, true)}
                  </time>
                  <span>Restarted. {UAM_PROMPTS[t.kind].row}</span>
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

/** uam kept the prompt cache active while the agent waited for its subagents: one muted line for all the times in a row. */
export function KeptCacheCaption({ notes, className }: Readonly<{ notes: Item[]; className?: string }>) {
  const at = notes.at(-1)!.time;
  return (
    <div role="note" className={cn('min-h-6 py-0.5 text-caption text-muted', className)}>
      <Uam /> kept the cache active
      {notes.length > 1 && (
        <>
          , {notes.length} times<span className="text-faint"> · </span>last{' '}
          <time dateTime={at} title={dateTime(at)} className="text-meta">
            {clockTime(at)}
          </time>
        </>
      )}
    </div>
  );
}

/** What a turn that uam started for a merge request or a pipeline tells, in short: "Pipeline #4182 failed". */
export function ciWords(ci: NonNullable<TurnTiming['ci']>): string {
  if (ci.comments) return `${ci.comments} new review ${ci.comments === 1 ? 'comment' : 'comments'}`;
  return ci.why ? `${ci.ref} ${ci.why}` : `Pipeline ${ci.pipeline} failed`;
}

/** The turn uam started to send a failed pipeline or new review comments back (process note): a caption, not the owner's message, so it has no Edit; Show log or Show comments reveals what was sent. */
export function CICaption({ ci, text }: Readonly<{ ci: NonNullable<TurnTiming['ci']>; text?: string }>) {
  const [open, setOpen] = useState(false);
  const logId = useId();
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
    <div role="note" className="flex flex-col gap-1 text-caption text-muted">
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
