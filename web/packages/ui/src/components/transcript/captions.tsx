// The captions of what uam does on its own, in the details of the turn: the turns it starts (a restart or the budget, a
// failed check, a pipeline or a review), and the prompt cache it kept.
import { Step, StepList } from '@nodaic/chat';
import { IconLink } from '@nodaic/ui';
import {
  ExternalLink,
  Gauge,
  GitPullRequest,
  ListChecks,
  ListTree,
  RotateCw,
  Ship,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import type { Item, TurnTiming } from '../../api';
import { CodeBlock, clockTime } from '../common';
import { Uam } from '../ui/uam';
import { CLOCKS, StepClock, detailOf, type RowProps } from './row';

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
 * The prompts uam sent on its own: the note after a restart, the budget's wrap-up, a failed check and a Ship's. Never the
 * owner's message, so it has no Edit; it opens onto the exact text the agent got. Restarts in a row are one line with
 * their count, which opens onto one line per restart.
 */
export function UamPromptCaption({ turns, row }: Readonly<{ turns: UamPromptTurn[]; row?: RowProps }>) {
  const last = turns.at(-1)!;
  const { icon: Icon, did, one, fold } = UAM_PROMPTS[last.kind];
  const same = turns.every((t) => t.kind === last.kind);
  const several = turns.length > 1;
  return (
    <Step
      icon={<Icon aria-hidden="true" />}
      title={
        <>
          <Uam /> {did}
          {several
            ? ` ${turns.length} times ${same ? fold : '· asked the agent to pick up each time'} · last ${clockTime(last.at)}`
            : ` · ${one}`}
        </>
      }
      {...detailOf(
        (several || !!last.text) &&
          (() => (
            <>
              {several && (
                <StepList joined label="Restarts" clocks={CLOCKS}>
                  {turns.map((t) => (
                    <Step
                      wrap
                      key={t.id}
                      clock={<StepClock at={t.at} />}
                      title={`Restarted. ${UAM_PROMPTS[t.kind].row}`}
                    />
                  ))}
                </StepList>
              )}
              {last.text && <CodeBlock title="text for the agent" code={last.text} />}
            </>
          )),
      )}
      wrap
      {...row}
    />
  );
}

/** uam kept the prompt cache active while the agent waited for its subagents: one line for all the times in a row. */
export function KeptCacheCaption({ notes, row }: Readonly<{ notes: Item[]; row?: RowProps }>) {
  return (
    <Step
      icon={<Timer aria-hidden="true" />}
      title={
        <>
          <Uam /> kept the cache active
          {notes.length > 1 && `, ${notes.length} times · last ${clockTime(notes.at(-1)!.time)}`}
        </>
      }
      wrap
      {...row}
    />
  );
}

/** What a turn that uam started for a merge request or a pipeline tells, in short: "Pipeline #4182 failed". */
export function ciWords(ci: NonNullable<TurnTiming['ci']>): string {
  if (ci.comments) return `${ci.comments} new review ${ci.comments === 1 ? 'comment' : 'comments'}`;
  return ci.why ? `${ci.ref} ${ci.why}` : `Pipeline ${ci.pipeline} failed`;
}

/** The turn uam started to send a failed pipeline or new review comments back: not the owner's message, so it has no Edit; it opens onto what was sent, and a link opens the request or the pipeline. */
export function CICaption({
  ci,
  text,
  row,
}: Readonly<{ ci: NonNullable<TurnTiming['ci']>; text?: string; row?: RowProps }>) {
  const review = !!ci.comments;
  const label = review || ci.why ? ci.ref : ci.pipeline;
  const round = `(${ci.round} of ${ci.of})`;
  return (
    <Step
      icon={<GitPullRequest aria-hidden="true" />}
      state={review ? 'done' : 'failed'}
      title={
        review ? (
          <>
            {label} · {ci.comments} new review {ci.comments === 1 ? 'comment' : 'comments'} · <Uam /> sent{' '}
            {ci.comments === 1 ? 'it' : 'them'} back
          </>
        ) : ci.why ? (
          <>
            {label} {ci.why} · <Uam /> asked the agent to solve it {round}
          </>
        ) : (
          <>
            Pipeline {label} failed on {ci.branch}
            {!!ci.jobs?.length && ` · ${ci.jobs.join(', ')}`} · <Uam /> sent the failing log back {round}
          </>
        )
      }
      // The words say that it failed.
      stateLabel={review ? undefined : ''}
      control={
        ci.url && (
          <IconLink label={`Open ${label}`} href={ci.url} target="_blank" rel="noreferrer" size="small">
            <ExternalLink aria-hidden="true" />
          </IconLink>
        )
      }
      {...detailOf(
        !!text && (() => <CodeBlock title={review ? 'comments' : ci.why ? 'message' : 'log'} code={text} />),
      )}
      wrap
      {...row}
    />
  );
}
