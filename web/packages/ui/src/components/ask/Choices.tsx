// The choices of a question or of a field, beside each other while they are short.
import { CheckboxGroup, RadioGroup, Text } from '@nodaic/ui';
import { Sparkles } from 'lucide-react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { choiceParts } from '../../lib/answer';
import { cn } from '../../lib/cn';
import { CodeText } from '../transcript/question';
import { Spinner } from '../ui/spinner';

/** Enter on a choice or in a line of text sends the form through its button for that, as the browser does. */
export function submitForm(event: KeyboardEvent<HTMLElement>) {
  const form = event.currentTarget.closest('form');
  const button = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (button) button.click();
  else form?.requestSubmit();
}

/** Buttons with longer words than this stand below each other. */
const BUTTON_LETTERS = 36;
/** Choices that are longer than this have a line of their own. */
const COLUMN_LETTERS = 28;

/**
 * As many columns as there is room for, each wide enough for the longest choice on one line. RadioGroup does this only for
 * a label that is text, and an agent's choice is an element.
 */
const columnsFor = (letters: number) => {
  if (letters <= 20) return undefined;
  return letters <= 24
    ? 'grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))]'
    : 'grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]';
};

const lettersOf = (choice: string) => {
  const { label, consequence, recommended, destructive } = choiceParts(choice);
  return label.length + consequence.length + (recommended ? 12 : 0) + (destructive ? 13 : 0);
};

/** The mark on a choice that the agent recommends. It chooses nothing. */
const Recommended = ({ className }: Readonly<{ className?: string }>) => (
  <span
    className={cn(
      'inline-flex h-5 items-center gap-1 rounded-full bg-(--nd-success) ps-1.5 pe-2 text-caption leading-none font-semibold whitespace-nowrap text-canvas forced-colors:border',
      className,
    )}
  >
    <Sparkles aria-hidden="true" className="size-3" />
    Recommended
  </span>
);

/** An agent's choice reads as its label, then what the agent recommends, what destroys something, and what picking it changes. */
function AgentChoice({ choice }: Readonly<{ choice: string }>) {
  const { label, destructive, recommended, consequence } = choiceParts(choice);
  return (
    <span className="[overflow-wrap:anywhere]">
      <Text as="span" tone={destructive ? 'warning' : undefined}>
        <CodeText text={label} />
      </Text>{' '}
      {recommended && <Recommended className="mx-1 align-[1px]" />}{' '}
      <Effect destructive={destructive} consequence={consequence} className="ml-1" />
    </span>
  );
}

/** What picking a choice does, in quiet words. */
function Effect({
  destructive,
  consequence,
  className,
}: Readonly<{ destructive: boolean; consequence: string; className?: string }>) {
  if (!destructive && !consequence) return null;
  return (
    <Text as="span" size="s" tone="neutral" className={className}>
      {destructive && (
        <Text as="span" size="s" tone="warning">
          Destructive.{' '}
        </Text>
      )}
      {consequence && <CodeText text={consequence} />}
    </Text>
  );
}

/**
 * The choices of the one question of a request: a press on one answers with it (owner, 2027-01-01). So they are buttons,
 * none is chosen before, and no arrow key sends one. The recommended one has a frame and its mark on the upper edge.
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
  const parts = choices.map((choice) => ({ choice, ...choiceParts(choice) }));
  const short = parts.every(({ label, consequence }) => !consequence && label.length <= BUTTON_LETTERS);
  const marked = parts.some((part) => part.recommended);
  return (
    <div
      role="group"
      {...named}
      className={cn('flex gap-2', short ? 'flex-wrap gap-y-3.5' : 'flex-col', marked && 'pt-2.5')}
    >
      {parts.map(({ choice, label, consequence, recommended, destructive }) => (
        <button
          key={choice}
          type="button"
          data-choice=""
          data-recommended={recommended || undefined}
          aria-busy={sending === choice || undefined}
          disabled={disabled}
          onClick={() => onAnswer(choice)}
          className={cn(
            'relative flex min-h-10.5 min-w-33 pointer-coarse:min-h-11 items-center gap-2.5 rounded-sm border px-4 py-2 text-left text-body text-ink [overflow-wrap:anywhere]',
            recommended
              ? 'border-(--nd-success) bg-(--nd-success-wash)/40 not-disabled:hover:bg-(--nd-success-wash)'
              : 'border-[color-mix(in_srgb,var(--nd-line-strong)_45%,var(--nd-line))] not-disabled:hover:bg-(--nd-fill)',
            recommended && 'pt-3.5',
            disabled && 'text-muted',
          )}
        >
          <span className="min-w-0 grow">
            <Text as="span" strong="medium" tone={destructive ? 'warning' : undefined}>
              <CodeText text={label} />
            </Text>{' '}
            {recommended && (
              <Recommended className="absolute start-2.5 top-0 -translate-y-1/2 ring-2 ring-(--nd-surface)" />
            )}{' '}
            <Effect destructive={destructive} consequence={consequence} className="ml-1" />
          </span>
          {sending === choice && <Spinner />}
        </button>
      ))}
    </div>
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
    className: cn(agent && columns && columnsFor(longest), className),
    columns,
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
