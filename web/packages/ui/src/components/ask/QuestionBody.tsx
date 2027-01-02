// The questions of the agent: what it asks, the choices beside each other, and with several questions all of them below
// each other.
import { Text } from '@nodaic/ui';
import type { Interaction, Question } from '../../api';
import { fieldError, fieldHint } from '../../lib/answer';
import { cn } from '../../lib/cn';
import { firstBlock } from '../../lib/markdown';
import { confirmText, isTitle, onePress } from '../../lib/requests';
import type { AnswerPicks } from '../composer/usePicks';
import { Markdown } from '../common';
import { ApprovalDetails } from '../interactions/parts';
import { Input } from '../ui/input';
import { ChoiceButtons, Choices } from './Choices';

/** The question with the weight of a title. What it explains in more paragraphs, or in one long one, reads as text. */
export function AskedText({ text }: Readonly<{ text: string }>) {
  const [title, rest] = firstBlock(text);
  if (!isTitle(title)) return <Markdown text={text} />;
  return (
    <div className="flex flex-col gap-1">
      <Markdown strong size="reading" text={title} />
      {rest && <Markdown size="reading" text={rest} />}
    </div>
  );
}

/** What UAM asks for the agent, all of it as it is, and below it the command of Git that a yes lets run. */
export function ConfirmBody({
  interaction,
  title,
  labelId,
}: Readonly<{
  interaction: Interaction;
  /** The question itself, when the head has room for it. */ title: string;
  labelId: string;
}>) {
  const [question = '', ...more] = confirmText(interaction.questions?.[0]?.text ?? '');
  return (
    <>
      <div id={labelId} className="flex flex-col gap-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {question !== title && <Text>{question}</Text>}
        {more.map((part, i) => (
          <Text key={i} tone={i ? 'neutral' : undefined}>
            {part}
          </Text>
        ))}
      </div>
      <ApprovalDetails detail={interaction.detail} />
    </>
  );
}

/** One question of the agent. The form around it has its words. */
export function ChoiceBody({
  interaction,
  question,
  picks,
  labelId,
  disabled,
  sending,
  onAnswer,
}: Readonly<{
  interaction: Interaction;
  question: Question;
  picks: AnswerPicks;
  /** What names the choices: the question, wherever it stands. */
  labelId: string;
  disabled: boolean;
  /** The choice whose answer is on its way. */
  sending?: string;
  /** A press on a choice answers with it, where the question takes one. */
  onAnswer: (choice: string) => void;
}>) {
  return (
    <>
      {!!question.choices?.length &&
        (onePress(interaction) ? (
          <ChoiceButtons
            choices={question.choices}
            sending={sending}
            disabled={disabled}
            onAnswer={onAnswer}
            aria-labelledby={labelId}
          />
        ) : (
          <Choices
            name={`q-${interaction.id}-0`}
            choices={question.choices}
            multiple
            chosen={picks.staged}
            onChoose={(next) => picks.choose(0, next)}
            agent
            disabled={disabled}
            aria-labelledby={labelId}
          />
        ))}
    </>
  );
}

/** Some questions of one request, each with its choices, and a field where it takes an answer in words. */
export function SeveralBody({
  id,
  questions,
  picks,
  labelId,
  disabled,
  onConfirm,
}: Readonly<{
  id: string;
  questions: readonly Question[];
  picks: AnswerPicks;
  labelId: string;
  disabled: boolean;
  /** A double click on a choice answers all of them. */
  onConfirm: () => void;
}>) {
  return questions.map((question, i) => {
    const label = `${labelId}-${i}`;
    const hint = fieldHint(question.field);
    const { choices, typed } = picks.formPicks[i];
    const error = fieldError(question.field, typed ? [typed.trim()] : choices);
    const text = picks.typedOn(i);
    return (
      <div key={i} className={cn('flex min-w-0 flex-col gap-1', i > 0 && 'mt-2')}>
        <div id={label} className="flex flex-col">
          {question.header && question.header !== question.text && (
            <Text as="span" size="s" tone="neutral">
              {question.header}
            </Text>
          )}
          {/* Beside a short question, as in a form, so that a batch stays low. */}
          <div className="flex flex-wrap items-baseline gap-x-2">
            <AskedText text={question.text} />
            {hint && (
              <Text as="span" size="s" tone="neutral">
                {hint}
              </Text>
            )}
          </div>
        </div>
        {!!question.choices?.length && (
          <Choices
            name={`q-${id}-${i}`}
            choices={question.choices}
            multiple={question.multiple}
            chosen={choices}
            onChoose={(next) => picks.choose(i, next)}
            agent
            disabled={disabled}
            aria-labelledby={label}
            onConfirm={onConfirm}
          />
        )}
        {question.custom && (
          <Input
            aria-labelledby={label}
            aria-required={question.choices?.length ? undefined : question.field?.required}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? label + '-error' : undefined}
            placeholder={question.choices?.length ? 'Or type your own answer' : 'Type your answer'}
            value={text}
            disabled={disabled}
            onChange={(e) => picks.type(i, e.target.value)}
          />
        )}
        {error && (
          <Text as="span" id={label + '-error'} size="s" tone="warning">
            {error}
          </Text>
        )}
        {!typed && !!text.trim() && choices.length > 0 && (
          <Text size="s" tone="neutral">
            Your text stays here. The choice above is sent, not the text.
          </Text>
        )}
      </div>
    );
  });
}
