// A question's choices as rows, on a card and on the composer.
import { Sparkles, TriangleAlert } from 'lucide-react';
import type { ComponentProps, KeyboardEvent } from 'react';
import { cn } from '../../lib/cn';
import { choiceParts } from '../../lib/answer';
import { rowClass } from '../ui/button';
import { Checkbox, Radio, RadioGroup } from '../ui/checkbox';
import { Chip } from '../ui/chip';
import { CodeText } from '../transcript/question';

/** Enter in a radio submits its form through the form's default button, as a native radio does; Base UI's takes the key. */
function submitOnEnter(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Enter') return;
  const form = event.currentTarget.closest('form');
  const button = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (button) button.click();
  else form?.requestSubmit();
}

/**
 * The fieldset around a question's ChoiceRows. With one answer it is their RadioGroup too, which reports the choice
 * (`onPick`); it keeps a fieldset's `group` role. Base UI controls ignore a fieldset's `disabled`, so each row takes it.
 */
export function ChoiceSet({
  multiple,
  name,
  value,
  onPick,
  disabled,
  ...props
}: Pick<ComponentProps<'fieldset'>, 'className' | 'children' | 'disabled' | 'aria-labelledby' | 'aria-describedby'> & {
  onKeyDownCapture?: (event: KeyboardEvent<HTMLElement>) => void;
  'data-field'?: number;
  multiple: boolean;
  name: string;
  value: string | undefined;
  onPick: (choice: string) => void;
}) {
  if (multiple) return <fieldset disabled={disabled} {...props} />;
  return (
    <RadioGroup
      render={<fieldset disabled={disabled} />}
      role="group"
      name={name}
      value={value ?? ''}
      disabled={disabled}
      onValueChange={(v) => onPick(v as string)}
      {...props}
    />
  );
}

/**
 * One choice as a selectable row inside a ChoiceSet: a radio (`value`, the choice unless given) or a checkbox per
 * `multiple`, 44px on a coarse pointer. A checkbox toggles through `onToggle`; a radio turns on through its set. A
 * click only chooses. On the composer a radio row also reports a pointer's press (`onPress`) and a double click
 * (`onConfirm`), which confirms the choice as Answer does (owner, 2026-12-17).
 */
export function ChoiceRow({
  name,
  choice,
  value = choice,
  multiple,
  on,
  describedBy,
  disabled,
  code = false,
  compact = false,
  onToggle,
  onPress,
  onConfirm,
  ignoreClick,
}: Readonly<{
  name: string;
  choice: string;
  value?: string;
  multiple: boolean;
  on: boolean;
  describedBy?: string;
  disabled?: boolean;
  /** The agent's Markdown choice (a question's, not a form's plain text): its `inline code` shows as code. */
  code?: boolean;
  /** The composer's row: the label and its effect on one line, "Recommended" and "Destructive" in the effect's words. */
  compact?: boolean;
  onToggle?: () => void;
  /** A pointer's click on a radio row (never a key's). */
  onPress?: () => void;
  onConfirm?: () => void;
  /** While true, a pointer's click chooses nothing; keys still choose. */
  ignoreClick?: () => boolean;
}>) {
  const control = { 'aria-label': choice, 'aria-describedby': describedBy };
  const confirms = !multiple && !disabled && !!onConfirm;
  // An agent's choice reads as its label, what the agent recommends and what destroys something marked, and what picking it changes.
  const parts = code ? choiceParts(choice) : null;
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- The row is its radio's label: a click on it chooses, as Space does, and a double click confirms, as Enter does; its radio takes the keys.
    <label
      data-selected={on || undefined}
      data-disabled={disabled || undefined}
      className={cn(
        rowClass,
        'min-h-8 cursor-pointer py-0 pointer-coarse:min-h-11 data-disabled:pointer-events-none',
        compact && 'items-start data-selected:shadow-none',
      )}
      onClickCapture={
        ignoreClick
          ? (e) => {
              // A key's click (Space, an arrow) has no count: only a pointer's is ignored.
              if (e.detail === 0 || !ignoreClick()) return;
              e.preventDefault();
              e.stopPropagation();
            }
          : undefined
      }
      onClick={confirms && onPress ? (e) => e.detail === 1 && onPress() : undefined}
      // A double click confirms; its second press selects no words.
      onMouseDown={confirms ? (e) => e.detail > 1 && e.preventDefault() : undefined}
      onDoubleClick={confirms ? onConfirm : undefined}
    >
      <span className={cn('flex shrink-0 items-center', compact && 'h-7.5 pointer-coarse:h-11')}>
        {multiple ? (
          <Checkbox name={name} checked={on} disabled={disabled} onCheckedChange={() => onToggle?.()} {...control} />
        ) : (
          <Radio value={value} onKeyDown={submitOnEnter} {...control} />
        )}
      </span>
      {parts && compact ? (
        // One line that wraps only when it must: the label, then what picking it does in muted words.
        <span className="min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere] pointer-coarse:py-3">
          <span className={cn('text-ink', parts.destructive && 'text-warning')}>
            <CodeText text={parts.label} />
          </span>
          {(parts.recommended || parts.destructive || parts.consequence) && (
            <span className="ml-2 text-caption text-muted">
              {parts.destructive && <span className="text-warning">Destructive. </span>}
              {parts.recommended && (parts.consequence ? 'Recommended. ' : 'Recommended')}
              {parts.consequence && <CodeText text={parts.consequence} />}
            </span>
          )}
        </span>
      ) : parts ? (
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 py-1">
          <span className={cn(parts.destructive && 'text-warning')}>
            <CodeText text={parts.label} />
          </span>
          {parts.recommended && (
            <Chip tone="success" fill="well" className="self-center">
              <Sparkles aria-hidden="true" className="size-3" />
              Recommended
            </Chip>
          )}
          {parts.destructive && (
            <Chip tone="warning" fill="well" className="self-center">
              <TriangleAlert aria-hidden="true" className="size-3" />
              Destructive
            </Chip>
          )}
          {parts.consequence && (
            <span className="text-caption text-muted">
              <CodeText text={parts.consequence} />
            </span>
          )}
        </span>
      ) : (
        <span className={cn('min-w-0 flex-1', compact && 'py-1.5 pointer-coarse:py-3')}>{choice}</span>
      )}
    </label>
  );
}
