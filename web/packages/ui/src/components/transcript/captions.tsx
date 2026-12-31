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
import { UAM_PROMPTS, cacheWords, ciCaption, promptWords, type UamPromptTurn } from '../../lib/transcript/news';
import { CodeBlock } from '../common';
import { Uam, uamText } from '../ui/uam';
import { CLOCKS, StepClock, detailOf, type RowProps } from './row';

const PROMPT_ICONS: Record<UamPromptTurn['kind'], LucideIcon> = {
  resume_answer: RotateCw,
  resume_permission: RotateCw,
  resume: RotateCw,
  wrap: Gauge,
  ship: Ship,
  constitution: ListTree,
  check: ListChecks,
  retry: RotateCw,
};

/**
 * The prompts uam sent on its own: the note after a restart, the budget's wrap-up, a failed check and a Ship's. Never the
 * owner's message, so it has no Edit; it opens onto the exact text the agent got. Restarts in a row are one line with
 * their count, which opens onto one line per restart.
 */
export function UamPromptCaption({ turns, row }: Readonly<{ turns: UamPromptTurn[]; row?: RowProps }>) {
  const last = turns.at(-1)!;
  const Icon = PROMPT_ICONS[last.kind];
  const several = turns.length > 1;
  return (
    <Step
      icon={<Icon aria-hidden="true" />}
      title={uamText(promptWords(turns))}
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
  return <Step icon={<Timer aria-hidden="true" />} title={uamText(cacheWords(notes))} wrap {...row} />;
}

/** The turn uam started to send a failed pipeline or new review comments back: not the owner's message, so it has no Edit; it opens onto what was sent, and a link opens the request or the pipeline. */
export function CICaption({
  ci,
  text,
  row,
}: Readonly<{ ci: NonNullable<TurnTiming['ci']>; text?: string; row?: RowProps }>) {
  const review = !!ci.comments;
  const label = review || ci.why ? ci.ref : ci.pipeline;
  const words = ciCaption(ci);
  // The name of a branch or of a job stays as it is.
  const uam = words.lastIndexOf(' UAM ') + 1;
  return (
    <Step
      icon={<GitPullRequest aria-hidden="true" />}
      state={review ? 'done' : 'failed'}
      title={
        <>
          {words.slice(0, uam)}
          <Uam />
          {words.slice(uam + 3)}
        </>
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
