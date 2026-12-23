// A question and a plan review as the composer's extension.
import { Tabs } from '@base-ui/react/tabs';
import { Check, ChevronDown, Circle, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Interaction, PlanReview, Question } from '../../api';
import { cn } from '../../lib/cn';
import { answered, fieldHint, type QuestionPick } from '../../lib/answer';
import { Markdown, Note, useScrolled } from '../common';
import { PLAN_ACTION_LABEL, ReadPlan } from '../Plan';
import { ChoiceSet, ChoiceRow } from './choices';
import { AskedBy, ApprovalDetails } from './parts';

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
  // `more`: the list's end is below the box's foot.
  const [more, end] = useScrolled();
  // A question whose tab already reads as its words, whole, does not say them again under the tabs.
  const [tabWhole, setTabWhole] = useState(false);
  const measureTab = useCallback((el: HTMLElement | null) => {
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
  // One choice: a click chooses it. Several: clicks toggle. Answer (or Enter) sends either way.
  function toggle(choice: string) {
    if (question.multiple) onChoose(chosen.includes(choice) ? chosen.filter((c) => c !== choice) : [...chosen, choice]);
    else if (!chosen.includes(choice)) onChoose([choice]);
  }
  const body = (
    <>
      {/* The header and the Thread row say Needs answer; the card says only who asks and how to choose. */}
      {aside && (
        <div className="flex shrink-0 items-center gap-2">
          {interaction.agent_id && <AskedBy agentId={interaction.agent_id} />}
          {anyThatApply && <span className="text-caption text-muted">Choose any that apply</span>}
          {hint && <span className="text-caption text-muted">{hint}</span>}
        </div>
      )}
      {/* While options are below the box's foot, a fade sits on it: the list scrolls. */}
      <div className="relative flex min-h-0 flex-col">
        <div key={tab} className="min-h-0 overflow-x-hidden overflow-y-auto">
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
              <Markdown uam text={text} />
            )}
          </div>
          {(question.choices?.length ?? 0) > 0 && (
            <ChoiceSet
              multiple={!!question.multiple}
              name={`q-${interactionId}-${tab}`}
              value={chosen[0]}
              onPick={toggle}
              aria-labelledby={labelId}
              className="mt-1 flex min-w-0 flex-col"
              disabled={disabled}
              onKeyDownCapture={(e) => {
                if (e.key !== 'Enter' || !onEnter(e.repeat)) return;
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              {question.choices!.map((c) => (
                <ChoiceRow
                  key={c}
                  name={`q-${interactionId}-${tab}`}
                  choice={c}
                  multiple={!!question.multiple}
                  on={chosen.includes(c)}
                  disabled={disabled}
                  code
                  compact
                  onToggle={() => toggle(c)}
                  ignoreClick={several ? tooSoon : undefined}
                  onPress={onPicked}
                  onConfirm={() => {
                    // A double click confirms the option its first click chose; anything else was no double click.
                    if (afterIgnored() || !chosen.includes(c)) return;
                    onConfirm();
                  }}
                />
              ))}
            </ChoiceSet>
          )}
          <div ref={end} aria-hidden="true" className="-mt-px h-px" />
        </div>
        {more && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 flex h-6 items-end justify-end bg-linear-to-t from-raised text-caption text-muted forced-colors:bg-[Canvas]"
          >
            <span className="flex items-center gap-0.5 bg-raised pl-1">
              More below
              <ChevronDown className="size-3.5" />
            </span>
          </div>
        )}
      </div>
    </>
  );
  // The block takes the height its question needs up to 22rem (or 40% of a tall pane), as long as the header, the
  // answer row and a few lines of the conversation keep theirs: the options scroll inside it. On a phone the block and
  // the answer row take half of the pane. Of the pane, not of the window: bars over it take from every part.
  const block =
    'flex min-h-0 flex-col gap-1.5 px-3.5 pt-3 max-h-[max(40cqh-3.5rem,min(22rem,94cqh-10rem))] max-sm:max-h-[calc(50cqh-3.5rem)]';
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
      <Tabs.Root
        value={tab}
        onValueChange={(v) => onTab(v as number)}
        className="flex min-h-0 min-w-0 flex-col gap-1.5"
      >
        <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-hairline">
          <Tabs.List
            activateOnFocus
            loopFocus
            aria-label="Questions"
            className="-mb-px flex min-w-0 flex-1 gap-0.5 overflow-x-auto"
          >
            {questions.map((q, i) => {
              const label = q.header || q.text;
              const mark = marks[i];
              const Mark = mark === 'answered' ? Check : mark === 'recommended' ? Sparkles : Circle;
              return (
                <Tabs.Tab
                  key={i}
                  value={i}
                  title={label}
                  disabled={disabled}
                  className="flex h-7 max-w-[16rem] min-w-0 items-center gap-1 border-b-2 border-transparent px-2 text-ui whitespace-nowrap text-muted hover:text-ink focus-visible:-outline-offset-2 data-active:border-ink data-active:text-ink pointer-coarse:h-11"
                >
                  <Mark
                    aria-hidden="true"
                    className={cn(
                      'shrink-0',
                      mark === 'empty' ? 'size-2.5 text-faint' : 'size-3.5',
                      mark === 'answered' && 'text-success',
                      mark === 'recommended' && 'text-muted',
                    )}
                  />
                  <span ref={i === tab ? measureTab : undefined} className="min-w-0 truncate">
                    {label}
                  </span>
                  <span className="sr-only">
                    {mark === 'answered'
                      ? ', answered'
                      : mark === 'recommended'
                        ? ', Recommended picked'
                        : ', not answered'}
                  </span>
                </Tabs.Tab>
              );
            })}
          </Tabs.List>
          <span className="shrink-0 pb-1 text-caption text-muted" aria-live="polite" aria-atomic="true">
            {done} of {questions.length} answered
          </span>
        </div>
        <Tabs.Panel value={tab} tabIndex={-1} className="flex min-h-0 min-w-0 flex-col gap-1.5 outline-hidden">
          {body}
        </Tabs.Panel>
      </Tabs.Root>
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
    <div className="flex flex-col gap-1.5 px-3.5 pt-3">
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
      <ChoiceSet
        multiple={false}
        name={`plan-${plan.request_id}`}
        value={chosen[0]}
        onPick={(action) => onChoose([action])}
        aria-labelledby={labelId}
        className="flex min-w-0 flex-col"
        disabled={disabled || !!plan.truncated}
      >
        {plan.actions?.map((action) => (
          <ChoiceRow
            key={action}
            name={`plan-${plan.request_id}`}
            choice={PLAN_ACTION_LABEL[action]}
            value={action}
            multiple={false}
            on={chosen.includes(action)}
            disabled={disabled || !!plan.truncated}
            compact
          />
        ))}
      </ChoiceSet>
    </div>
  );
}
