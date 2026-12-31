// The questions of the agent: what it asks, the choices beside each other, and with several questions all of them below
// each other.
import { Text } from '@nodaic/ui';
import type { Interaction, Question } from '../../api';
import { fieldHint } from '../../lib/answer';
import { cn } from '../../lib/cn';
import { splitBlocks } from '../../lib/markdown';
import type { AnswerPicks } from '../composer/usePicks';
import { Markdown } from '../common';
import { ApprovalDetails } from '../interactions/parts';
import { Input } from '../ui/input';
import { Choices } from './Choices';

/** Up to so many characters, a first paragraph reads as a title. */
const TITLE_MAX = 240;

/** The question with the weight of a title. What it explains in more paragraphs, or in one long one, reads as text. */
export function AskedText({ text }: Readonly<{ text: string }>) {
  const [title, ...rest] = splitBlocks(text);
  if (title.length > TITLE_MAX) return <Markdown uam text={text} />;
  return (
    <div className="flex flex-col gap-1">
      <Markdown strong size="reading" uam text={title} />
      {rest.length > 0 && <Markdown size="reading" uam text={rest.join('\n\n')} />}
    </div>
  );
}

/** One question of the agent. The form around it has its words. */
export function ChoiceBody({
  interaction,
  question,
  picks,
  labelId,
  disabled,
  onConfirm,
}: Readonly<{
  interaction: Interaction;
  question: Question;
  picks: AnswerPicks;
  /** What names the choices: the question, wherever it stands. */
  labelId: string;
  disabled: boolean;
  /** A double click on a choice answers with it. */
  onConfirm: () => void;
}>) {
  return (
    <>
      {/* The command behind an approval of UAM: data, never Markdown. */}
      {interaction.id.startsWith('uam-approval-') && <ApprovalDetails detail={interaction.detail} />}
      {!!question.choices?.length && (
        <Choices
          name={`q-${interaction.id}-0`}
          choices={question.choices}
          multiple={question.multiple}
          chosen={picks.staged}
          onChoose={(next) => picks.choose(0, next)}
          agent
          disabled={disabled}
          aria-labelledby={labelId}
          onConfirm={(choice) => {
            if (picks.staged.includes(choice)) onConfirm();
          }}
        />
      )}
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
}: Readonly<{
  id: string;
  questions: readonly Question[];
  picks: AnswerPicks;
  labelId: string;
  disabled: boolean;
}>) {
  return questions.map((question, i) => {
    const label = `${labelId}-${i}`;
    const hint = fieldHint(question.field);
    const { choices, typed } = picks.formPicks[i];
    const text = picks.typedOn(i);
    return (
      <div key={i} className={cn('flex min-w-0 flex-col gap-1', i > 0 && 'mt-2')}>
        <div id={label} className="flex flex-col">
          {question.header && question.header !== question.text && (
            <Text as="span" size="s" tone="neutral">
              {question.header}
            </Text>
          )}
          <AskedText text={question.text} />
          {hint && (
            <Text as="span" size="s" tone="neutral">
              {hint}
            </Text>
          )}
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
          />
        )}
        {question.custom && (
          <Input
            aria-labelledby={label}
            placeholder={question.choices?.length ? 'Or type your own answer' : 'Type your answer'}
            value={text}
            disabled={disabled}
            onChange={(e) => picks.type(i, e.target.value)}
          />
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
