// The choices of a question or of a field, beside each other while they are short.
import { AnswerButtons, CheckboxGroup, RadioGroup, Recommended, Text } from '@nodaic/ui';
import type { KeyboardEvent, MouseEvent } from 'react';
import { choiceParts } from '../../lib/answer';
import { CodeText } from '../transcript/question';

/** Enter on a choice or in a line of text sends the form through its button for that, as the browser does. */
export function submitForm(event: KeyboardEvent<HTMLElement>) {
  const form = event.currentTarget.closest('form');
  const button = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (button) button.click();
  else form?.requestSubmit();
}

/** Choices that are longer than this have a line of their own. */
const COLUMN_LETTERS = 28;

const DESTRUCTIVE = 'Destructive.';

const lettersOf = (choice: string) => {
  const { label, consequence, recommended, destructive } = choiceParts(choice);
  return label.length + consequence.length + (recommended ? 12 : 0) + (destructive ? 13 : 0);
};

/** An agent's choice reads as its label, then what the agent recommends, what destroys something, and what picking it changes. */
function AgentChoice({ choice }: Readonly<{ choice: string }>) {
  const { label, destructive, recommended, consequence } = choiceParts(choice);
  return (
    <span className="[overflow-wrap:anywhere]">
      <Text as="span" tone={destructive ? 'warning' : undefined}>
        <CodeText text={label} />
      </Text>{' '}
      {recommended && <Recommended />}{' '}
      {(destructive || consequence) && (
        <Text as="span" size="s" tone="neutral" className="ml-1">
          {destructive && (
            <Text as="span" size="s" tone="warning">
              {DESTRUCTIVE}{' '}
            </Text>
          )}
          {consequence && <CodeText text={consequence} />}
        </Text>
      )}
    </span>
  );
}

/**
 * The choices of the one question of a request: a press on one answers with it (owner, 2027-01-01). So they are buttons,
 * none is chosen before, and no arrow key sends one.
 */
export function ChoiceButtons({
  choices,
  sending,
  disabled,
  onAnswer,
  ...named
}: Readonly<{
  choices: readonly string[];
  /** The choice whose answer is on its way. */
  sending?: string;
  disabled: boolean;
  onAnswer: (choice: string) => void;
  'aria-labelledby': string;
}>) {
  return (
    <AnswerButtons
      {...named}
      options={choices.map((choice) => {
        const { label, consequence, recommended, destructive } = choiceParts(choice);
        return {
          value: choice,
          label: <CodeText text={label} />,
          detail: consequence && <CodeText text={consequence} />,
          warning: destructive && DESTRUCTIVE,
          recommended,
        };
      })}
      letters={Math.max(...choices.map((choice) => choiceParts(choice).label.length))}
      busy={sending}
      disabled={disabled}
      onAnswer={onAnswer}
    />
  );
}

/**
 * Radio buttons, or check boxes with `multiple`. A click only chooses; a double click on a radio button confirms it
 * (`onConfirm`), which does what Answer does (owner, 2026-12-17). The names come from a `Field` around it, or
 * `aria-labelledby`.
 */
export function Choices({
  name,
  choices,
  labels,
  multiple = false,
  chosen,
  onChoose,
  agent = false,
  disabled,
  className,
  onConfirm,
  ...named
}: Readonly<{
  name: string;
  choices: readonly string[];
  /** The words of a choice that is only an ID. */
  labels?: Readonly<Record<string, string>>;
  multiple?: boolean;
  chosen: readonly string[];
  onChoose: (choices: string[]) => void;
  /** The agent's Markdown choices (a question's, not a form's plain text): their `inline code` shows as code. */
  agent?: boolean;
  disabled?: boolean;
  className?: string;
  onConfirm?: () => void;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}>) {
  const longest = Math.max(...choices.map((choice) => lettersOf(labels?.[choice] ?? choice)));
  const columns = longest <= COLUMN_LETTERS;
  const group = {
    ...named,
    name,
    disabled,
    className,
    columns,
    letters: agent ? longest : undefined,
    options: choices.map((choice) => ({
      value: choice,
      label: agent ? <AgentChoice choice={choice} /> : (labels?.[choice] ?? choice),
    })),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      submitForm(event);
    },
  } as const;
  if (multiple) return <CheckboxGroup {...group} value={chosen} onValueChange={onChoose} />;
  return (
    <RadioGroup
      {...group}
      value={chosen[0] ?? ''}
      onValueChange={(choice) => onChoose([choice])}
      // A double click confirms; its second press selects no words.
      onMouseDown={(event: MouseEvent) => {
        if (onConfirm && event.detail > 1) event.preventDefault();
      }}
      onDoubleClick={(event: MouseEvent<HTMLElement>) => {
        const radio = (event.target as Element).closest('label')?.querySelector('input');
        if (radio && !radio.disabled && chosen.includes(radio.value)) onConfirm?.();
      }}
    />
  );
}
