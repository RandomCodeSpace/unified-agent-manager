// A question's choices, on a card and on the composer.
import { CheckboxGroup, RadioGroup, Text } from '@nodaic/ui';
import type { KeyboardEvent, MouseEvent } from 'react';
import { choiceParts } from '../../lib/answer';
import { CodeText } from '../transcript/question';

/** Enter in a radio button sends its form through the form's default button, as the browser does. */
function submitForm(event: KeyboardEvent<HTMLElement>) {
  const form = event.currentTarget.closest('form');
  const button = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (button) button.click();
  else form?.requestSubmit();
}

/** An agent's choice reads as its label, then what the agent recommends, what destroys something, and what picking it changes. */
function AgentChoice({ choice }: Readonly<{ choice: string }>) {
  const { label, destructive, recommended, consequence } = choiceParts(choice);
  return (
    <span className="[overflow-wrap:anywhere]">
      <Text as="span" tone={destructive ? 'warning' : undefined}>
        <CodeText text={label} />
      </Text>{' '}
      {(recommended || destructive || consequence) && (
        <Text as="span" size="s" tone="neutral" className="ml-1">
          {destructive && (
            <Text as="span" size="s" tone="warning">
              Destructive.{' '}
            </Text>
          )}
          {recommended && (consequence ? 'Recommended. ' : 'Recommended')}
          {consequence && <CodeText text={consequence} />}
        </Text>
      )}
    </span>
  );
}

/**
 * The choices of a question as rows: radio buttons, or check boxes with `multiple`. A click only chooses. On the
 * composer a row of one choice also reports a pointer's press (`onPress`) and a double click (`onConfirm`), which
 * confirms the choice as Answer does (owner, 2026-12-17). The names come from a `Field` around it, or `aria-labelledby`.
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
  onEnter,
  onPress,
  onConfirm,
  ignoreClick,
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
  /** Enter on a choice, before the form gets it: true when that was all. */
  onEnter?: (event: KeyboardEvent<HTMLElement>) => boolean;
  /** A pointer's click on a radio row (never a key's). */
  onPress?: () => void;
  onConfirm?: (choice: string) => void;
  /** While true, a pointer's click chooses nothing; keys still choose. */
  ignoreClick?: () => boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}>) {
  const group = {
    ...named,
    name,
    variant: 'rows',
    disabled,
    className,
    options: choices.map((choice) => ({
      value: choice,
      label: agent ? <AgentChoice choice={choice} /> : (labels?.[choice] ?? choice),
    })),
    onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!onEnter?.(event)) submitForm(event);
    },
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      // A key's click (Space, an arrow) has no count: only a pointer's is ignored.
      if (event.detail === 0 || !ignoreClick?.()) return;
      event.preventDefault();
      event.stopPropagation();
    },
  } as const;
  if (multiple) return <CheckboxGroup {...group} value={chosen} onValueChange={onChoose} />;
  return (
    <RadioGroup
      {...group}
      value={chosen[0] ?? ''}
      onValueChange={(choice) => onChoose([choice])}
      onClick={(event) => {
        if (!disabled && event.detail === 1 && (event.target as Element).closest('label')) onPress?.();
      }}
      // A double click confirms; its second press selects no words.
      onMouseDown={(event) => {
        if (onConfirm && event.detail > 1) event.preventDefault();
      }}
      onConfirm={onConfirm}
    />
  );
}
