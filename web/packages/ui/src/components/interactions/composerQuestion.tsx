// A question and a plan review as the composer's extension.
import { ScrollArea, Tabs, Text } from '@nodaic/ui';
import { Check, Circle, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Interaction, PlanReview, Question } from '../../api';
import { cn } from '../../lib/cn';
import { answered, fieldHint, type QuestionPick } from '../../lib/answer';
import { splitBlocks } from '../../lib/markdown';
import { Markdown, Note } from '../common';
import { PLAN_ACTION_LABEL, ReadPlan } from '../Plan';
import { Choices } from './choices';
import { AskedBy, ApprovalDetails } from './parts';

/** Up to so many characters, a first paragraph reads as a title. */
const TITLE_MAX = 240;

/** The question with the weight of a title. What it explains in more paragraphs, or in one long one, reads as text. */
function AskedText({ text }: Readonly<{ text: string }>) {
  const [title, ...rest] = splitBlocks(text);
  if (title.length > TITLE_MAX) return <Markdown uam text={text} />;
  return (
    <div className="flex flex-col gap-2">
      <Markdown strong size="reading" uam text={title} />
      {rest.length > 0 && <Markdown size="reading" uam text={rest.join('\n\n')} />}
    </div>
  );
}

/** After another question of a form opens, clicks wait this long: a late second click of a double click lands on nothing. */
export const LATE_CLICK_MS = 300;

/**
 * A pending request's questions as the composer's extension (DESIGN.md Composer, answer mode): who asks and how
 * to choose, the question as markdown and its choices as rows that choose the answer in place. A form of several
 * questions shows one at a time, with a tab for each that says whether it is answered (owner, 2026-12-17). The text,
 * the files, Decline and Answer are the composer's. A long question or many options scroll inside a capped box, so
 * the surface never outgrows the pane.
 */
export function ComposerQuestion({
  interaction,
  questions,
  tab,
  picks,
  seen,
  chosen,
  disabled,
  onChoose,
  onTab,
  onPicked,
  onConfirm,
  onEnter,
}: Readonly<{
  interaction: Interaction;
  questions: Question[];
  /** The open question. */
  tab: number;
  /** What each question holds now. */
  picks: QuestionPick[];
  /** The questions the owner has opened. */
  seen: readonly boolean[];
  /** The open question's picked options. */
  chosen: string[];
  disabled: boolean;
  onChoose: (choices: string[]) => void;
  onTab: (i: number) => void;
  /** A pointer pressed a single-choice option. */
  onPicked: () => void;
  /** A double click confirmed a single-choice option. */
  onConfirm: () => void;
  /** Enter on an option, `held` when the key repeats: true when it opened another question instead of sending. */
  onEnter: (held: boolean) => boolean;
}>) {
  const labelId = useId();
  const interactionId = interaction.id;
  const question = questions[tab] ?? questions[0];
  const several = questions.length > 1;
  const hint = fieldHint(question.field);
  // A server's form or a link names who sent it. Copilot's own ask_user form (no source) reads as
  // a legacy question: its message (the reason) and its field's question as one Markdown text.
  const fromLine =
    !!interaction.elicitation && (!!interaction.elicitation.source || interaction.elicitation.mode === 'url');
  const agentForm = !!interaction.elicitation && !fromLine;
  const reason = interaction.detail?.trim() ?? '';
  const text = agentForm && !several && reason ? `${reason} ${question.text}` : question.text;
  // A question whose tab already reads as its words, whole, does not say them again under the tabs.
  const [tabWhole, setTabWhole] = useState(false);
  const measureTab = useCallback((words: HTMLElement | null) => {
    const el = words?.parentElement;
    if (!el) return;
    const read = () => setTabWhole(el.scrollWidth <= el.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const saidByTab = several && tabWhole && (question.header || question.text) === question.text;
  const anyThatApply = question.multiple && (!question.field || agentForm);
  const aside = interaction.agent_id || anyThatApply || hint;
  const marks = questions.map((q, i) =>
    answered(q, picks[i]) ? (seen[i] ? 'answered' : 'recommended') : ('empty' as const),
  );
  // A press is a pointer's, not a key's: only a pointer's pick moves on to the next question.
  const openedAt = useRef({ tab, at: -Infinity });
  useEffect(() => {
    if (openedAt.current.tab !== tab) openedAt.current = { tab, at: performance.now() };
  }, [tab]);
  // When a click was ignored: the click after it would end a double click the owner never made.
  const ignoredAt = useRef(-Infinity);
  const tooSoon = () => {
    const soon = several && performance.now() - openedAt.current.at < LATE_CLICK_MS;
    if (soon) ignoredAt.current = performance.now();
    return soon;
  };
  const afterIgnored = () => performance.now() - ignoredAt.current < LATE_CLICK_MS * 2;
  const body = (
    <>
      {/* The header and the Thread row say Needs answer; the card says only who asks and how to choose. */}
      {aside && (
        <div className="flex shrink-0 items-center gap-2">
          {interaction.agent_id && <AskedBy agentId={interaction.agent_id} />}
          {[anyThatApply && 'Choose any that apply', hint].filter(Boolean).map((words) => (
            <Text key={String(words)} as="span" size="s" tone="neutral">
              {words}
            </Text>
          ))}
        </div>
      )}
      <ScrollArea key={tab} label="Question" fade more className="max-h-none min-h-0">
        {!several && interaction.elicitation && !agentForm && (fromLine || reason) && (
          // A form's own words, as sent: plain text, never markdown links. Copilot's own
          // ask_user form (no source) reads as a question, without a "from" line.
          <div className="mb-1.5 text-ui">
            {fromLine && <span className="block text-caption text-muted">{interaction.title}</span>}
            {reason && <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{interaction.detail}</p>}
          </div>
        )}
        <div id={labelId} className={cn('text-title text-ink', saidByTab && 'sr-only')}>
          {/* A form's tabs name each question: the title shows once. */}
          {question.header && !several && (
            <span className="mb-0.5 block text-caption font-normal text-muted">{question.header}</span>
          )}
          {interactionId.startsWith('uam-approval-') ? (
            <>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
              <ApprovalDetails detail={interaction.detail} />
            </>
          ) : (
            <AskedText text={text} />
          )}
        </div>
        {(question.choices?.length ?? 0) > 0 && (
          <Choices
            name={`q-${interactionId}-${tab}`}
            choices={question.choices!}
            multiple={question.multiple}
            chosen={chosen}
            onChoose={onChoose}
            agent
            disabled={disabled}
            aria-labelledby={labelId}
            className="mt-1"
            onEnter={(e) => onEnter(e.repeat)}
            ignoreClick={several ? tooSoon : undefined}
            onPress={onPicked}
            onConfirm={(choice) => {
              // A double click confirms the option its first click chose; anything else was no double click.
              if (!afterIgnored() && chosen.includes(choice)) onConfirm();
            }}
          />
        )}
      </ScrollArea>
    </>
  );
  // The composer also caps this at 60% of the window. Leave room in the pane below any notices
  // for the header, a few lines of conversation and the answer row.
  const block =
    'flex min-h-0 max-h-[max(5rem,100cqh-12.5rem)] flex-col gap-1.5 [@media(max-height:30rem)]:max-h-[max(5rem,100cqh-10.5rem)]';
  if (!several) return <div className={block}>{body}</div>;
  const done = marks.filter((m) => m === 'answered').length;
  return (
    <div className={block}>
      {(fromLine || reason) && (
        <div className="max-h-[min(6rem,12dvh)] shrink-0 overflow-y-auto text-ui text-ink">
          {fromLine && <span className="block text-caption text-muted">{interaction.title}</span>}
          {reason &&
            (agentForm ? (
              <Markdown uam text={reason} />
            ) : (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{interaction.detail}</p>
            ))}
        </div>
      )}
      <Tabs
        label="Questions"
        fill
        // The question's own box scrolls, under the cue that more is below.
        className="flex min-h-0 flex-col [&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-col [&>[role=tabpanel]]:gap-1.5"
        value={String(tab)}
        onValueChange={(v) => onTab(Number(v))}
        end={
          <span aria-live="polite" aria-atomic="true">
            {done} of {questions.length} answered
          </span>
        }
        options={questions.map((q, i) => {
          const mark = marks[i];
          const Mark = mark === 'answered' ? Check : mark === 'recommended' ? Sparkles : Circle;
          return {
            value: String(i),
            disabled,
            mark: (
              <Mark
                aria-hidden="true"
                className={cn(
                  'shrink-0',
                  mark === 'empty' ? 'size-2.5 text-faint' : 'size-3.5',
                  mark === 'answered' && 'text-success',
                )}
              />
            ),
            text: q.header || q.text,
            label: (
              <span ref={i === tab ? measureTab : undefined}>
                {q.header || q.text}
                <span className="sr-only">
                  {mark === 'answered'
                    ? ', answered'
                    : mark === 'recommended'
                      ? ', Recommended picked'
                      : ', not answered'}
                </span>
              </span>
            ),
            content: i === tab && body,
          };
        })}
      />
    </div>
  );
}

export function ComposerPlan({
  plan,
  sessionId,
  planVersion,
  chosen,
  disabled,
  onChoose,
}: Readonly<{
  plan: PlanReview;
  sessionId?: string;
  planVersion?: number;
  chosen: string[];
  disabled: boolean;
  onChoose: (choices: string[]) => void;
}>) {
  const labelId = useId();
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-title text-ink">Plan ready</span>
        <ReadPlan key={plan.request_id} plan={plan} sessionId={sessionId} planVersion={planVersion} />
      </div>
      {/* Only the summary scrolls: a long one never pushes an offered action out of reach (on a phone above all). */}
      <div className="max-h-[min(120px,15dvh)] overflow-y-auto overflow-x-hidden">
        <p id={labelId} className="text-ui text-ink whitespace-pre-line">
          {plan.summary || 'Choose how to continue, or send feedback to revise the plan.'}
        </p>
        {plan.truncated && <Note tone="warn">The plan is shortened. Send feedback to request a smaller plan.</Note>}
      </div>
      <Choices
        name={`plan-${plan.request_id}`}
        choices={plan.actions ?? []}
        labels={PLAN_ACTION_LABEL}
        chosen={chosen}
        onChoose={onChoose}
        aria-labelledby={labelId}
        disabled={disabled || !!plan.truncated}
      />
    </div>
  );
}
