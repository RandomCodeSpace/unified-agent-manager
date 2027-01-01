// A form: all its fields at once in a grid, in their order. The words are plain text, never Markdown.
import { Field, NumberInput, Text } from '@nodaic/ui';
import type { ReactElement } from 'react';
import type { Question } from '../../api';
import { fieldError, fieldHint } from '../../lib/answer';
import { cn } from '../../lib/cn';
import type { AnswerPicks } from '../composer/usePicks';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import { Textarea } from '../ui/textarea';
import { Choices } from './Choices';

/** More choices than this, or longer ones in all, are a list that opens. */
const IN_LINE = 6;
const IN_LINE_LETTERS = 60;

/** The control of the browser for a format. A date with a time also names its zone, which no control of a browser has. */
const INPUT = { email: 'email', uri: 'url', date: 'date', 'date-time': 'text' } as const;
const EXAMPLE = {
  email: 'name@example.com',
  uri: 'https://example.com',
  date: undefined,
  'date-time': '2026-12-31T13:00:00Z',
} as const;

/** A field with more than one line, or with choices that are long, has the whole width of the grid. */
const isWide = ({ field, choices, custom }: Question) =>
  !!field?.multiline || (!custom && (choices ?? []).some((c) => c.length > 28));

export function FieldsBody({
  id,
  questions,
  picks,
  tried,
  disabled,
  onConfirm,
}: Readonly<{
  id: string;
  questions: readonly Question[];
  picks: AnswerPicks;
  /** A field that is empty and must not be says so. */
  tried: boolean;
  disabled: boolean;
  /** A double click on a choice sends the form. */
  onConfirm: () => void;
}>) {
  return (
    <div className="grid items-start gap-x-5 gap-y-3 @min-[36.25rem]/toolbar:grid-cols-2 @min-[56.25rem]/toolbar:grid-cols-3">
      {questions.map((question, i) => {
        const { field, choices = [], custom, multiple } = question;
        const pick = picks.formPicks[i];
        const empty = tried && !!field?.required && !pick.choices.length && !pick.typed.trim();
        // What it asks in full, where its title does not say it.
        const more = question.header && question.header !== question.text ? question.text : undefined;
        const hint = fieldHint(field);
        return (
          <Field
            key={field?.name ?? i}
            data-field={i}
            className={cn(isWide(question) && 'col-span-full')}
            // The space keeps the hint a word of its own in the name of the field: "Version required".
            label={
              <>
                {question.header || question.text}
                {hint && (
                  <Text as="span" size="s" tone="neutral" className="ml-1.5">
                    {' '}
                    {hint}
                  </Text>
                )}
              </>
            }
            hint={field?.help ?? more}
            error={
              empty
                ? custom
                  ? 'Fill this in to continue.'
                  : 'Choose an option to continue.'
                : fieldError(field, pick.typed ? [pick.typed.trim()] : pick.choices)
            }
          >
            {control()}
          </Field>
        );

        function control(): ReactElement {
          const text = {
            value: picks.typedOn(i),
            disabled,
            'aria-required': field?.required,
            maxLength: field?.max_length,
          };
          const choose = (next: string[]) => picks.choose(i, next);
          if (custom && field?.multiline) return <Textarea {...text} onChange={(e) => picks.type(i, e.target.value)} />;
          if (custom && (field?.type === 'number' || field?.type === 'integer')) {
            const value = Number.parseFloat(text.value);
            return (
              <NumberInput
                value={Number.isNaN(value) ? null : value}
                min={field.minimum}
                max={field.maximum}
                step={field.type === 'integer' ? 1 : undefined}
                // Each digit that the answer has: nothing is rounded.
                format={{ maximumFractionDigits: field.type === 'integer' ? 0 : 20, useGrouping: false }}
                disabled={disabled}
                aria-required={field.required}
                onValueChange={(next) => picks.type(i, next === null ? '' : String(next))}
              />
            );
          }
          if (custom)
            return (
              <Input
                {...text}
                type={field?.format ? INPUT[field.format] : 'text'}
                placeholder={field?.format && EXAMPLE[field.format]}
                onChange={(e) => picks.type(i, e.target.value)}
              />
            );
          if (field?.type === 'boolean')
            return (
              <Segmented
                className="justify-self-start"
                value={pick.choices[0] ?? ''}
                onValueChange={(next) => choose([next])}
                items={(choices.length ? choices : ['Yes', 'No']).map((value) => ({ value, label: value }))}
                disabled={disabled}
              />
            );
          const inLine = choices.length <= IN_LINE && choices.join('').length <= IN_LINE_LETTERS;
          if (!multiple && !inLine)
            return (
              <Select
                wide
                value={pick.choices[0] ?? ''}
                onValueChange={(next) => choose(next ? [next] : [])}
                items={[
                  { value: '', label: 'Choose one', hidden: field?.required },
                  ...choices.map((value) => ({ value, label: value })),
                ]}
                disabled={disabled}
              />
            );
          return (
            <Choices
              name={`${id}-${i}`}
              choices={choices}
              multiple={multiple}
              chosen={pick.choices}
              onChoose={choose}
              onConfirm={onConfirm}
              disabled={disabled}
              // Short ones stand in one line, as far as it goes.
              className={cn(inLine && 'flex flex-wrap gap-x-4')}
            />
          );
        }
      })}
    </div>
  );
}
