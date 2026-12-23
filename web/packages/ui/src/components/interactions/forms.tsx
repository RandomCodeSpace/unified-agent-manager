// The forms of a card: uam's own (`uam_form`), and one of several questions.
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import type { Option, Question } from '../../api';
import { fieldHint } from '../../lib/answer';
import { sameData } from '../../lib/sameProps';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { ChoiceSet, ChoiceRow } from './choices';

/** A touch screen, where focusing a field would raise the keyboard over the conversation. */
const COARSE = '(pointer: coarse)';

/** A form field's answer as sent: typed text trimmed (nothing when blank), else the chosen options. */
const fieldAnswer = (q: Question, v: string[]): string[] => (q.custom ? v.map((t) => t.trim()).filter(Boolean) : v);

/**
 * uam's own form for an agent's `uam_form` call (DESIGN.md Forms): every field at once in the agent's order, then
 * Dismiss and the actions, the first the default (Enter in a line chooses it). Every string is plain text. Choosing
 * an action with a required field empty says so under that field and moves focus to it; nothing is sent. The first
 * field takes focus on a fine pointer unless the person is typing elsewhere or another form holds it.
 */
export function ActionForm({
  questions,
  actions,
  disabled,
  sending,
  onSubmit,
  onDismiss,
}: Readonly<{
  questions: Question[];
  actions: Option[];
  /** The provider takes no answers from UAM. */
  disabled: boolean;
  /** The action in flight (an action's id or `cancel`): the buttons stay, disabled, the chosen one spinning. */
  sending: string | null;
  onSubmit: (decision: string, answers: string[][]) => void;
  onDismiss: () => void;
}>) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<string[][]>(() => questions.map((q) => q.field?.default ?? []));
  const [tried, setTried] = useState(false);
  const missing = questions.map((q, i) => !!q.field?.required && fieldAnswer(q, values[i] ?? []).length === 0);
  // An agent that offers its own way out (Cancel, Skip) gets no second one from uam.
  const ownExit = actions.slice(1).some((a) => /\b(cancel|skip|dismiss)\b/i.test(`${a.id} ${a.label}`));
  const set = (i: number, v: string[]) => setValues((prev) => prev.map((x, k) => (k === i ? v : x)));

  useEffect(() => {
    if (window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    // Never from someone typing, nor from another form already holding it.
    if (
      ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.value) ||
      active?.closest('[data-uam-form]')
    )
      return;
    // A field only, never an action: a key already on its way must not press it.
    formRef.current?.querySelector<HTMLElement>('input, textarea')?.focus();
  }, []);

  function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending || disabled) return;
    // The button pressed, or the first action for Enter in a line.
    const decision = (e.nativeEvent.submitter as HTMLButtonElement | null)?.value || actions[0].id;
    // The required fields are for the first action, the answer; another (the agent's Cancel, Later) goes without them.
    const first = decision === actions[0].id ? missing.indexOf(true) : -1;
    if (first >= 0) {
      setTried(true);
      formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"] :is(input, textarea)`)?.focus();
      return;
    }
    onSubmit(
      decision,
      questions.map((q, i) => fieldAnswer(q, values[i] ?? [])),
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      noValidate
      data-uam-form
      data-draft={questions.some((q, i) => !sameData(values[i] ?? [], q.field?.default ?? [])) ? '' : undefined}
      className="mt-2 flex flex-col gap-3"
    >
      {questions.map((q, i) => {
        const f = q.field;
        const key = `${id}-${i}`;
        const v = values[i] ?? [];
        const error =
          tried && missing[i] ? (q.custom ? 'Fill this in to continue.' : 'Choose an option to continue.') : null;
        const describedBy = [f?.help && `${key}-help`, error && `${key}-error`].filter(Boolean).join(' ') || undefined;
        const help = f?.help && (
          <p id={`${key}-help`} className="text-caption text-muted">
            {f.help}
          </p>
        );
        const errorLine = error && (
          <p id={`${key}-error`} className="text-caption text-error">
            {error}
          </p>
        );
        // The space keeps "Required" a word of its own in the field's name: "Version Required", not "VersionRequired".
        const required = f?.required && (
          <>
            {' '}
            <span className="ml-0.5 text-caption text-muted">Required</span>
          </>
        );
        if (q.custom) {
          const common = {
            id: key,
            value: v[0] ?? '',
            maxLength: f?.max_length,
            disabled: disabled || !!sending,
            'aria-invalid': !!error || undefined,
            'aria-required': f?.required || undefined,
            'aria-describedby': describedBy,
          };
          return (
            <div key={i} data-field={i} className="flex min-w-0 flex-col gap-1">
              <label htmlFor={key} className="text-ui text-ink">
                {q.text}
                {required}
              </label>
              {f?.multiline ? (
                <Textarea {...common} className="min-h-20" onChange={(e) => set(i, [e.target.value])} />
              ) : (
                <Input {...common} onChange={(e) => set(i, [e.target.value])} />
              )}
              {help}
              {errorLine}
            </div>
          );
        }
        if (f?.type === 'boolean') {
          return (
            <div key={i} data-field={i} className="flex min-w-0 flex-col gap-1">
              <ChoiceRow
                name={key}
                choice={q.text}
                multiple
                on={v[0] === 'Yes'}
                describedBy={describedBy}
                disabled={disabled || !!sending}
                onToggle={() => set(i, [v[0] === 'Yes' ? 'No' : 'Yes'])}
              />
              {help}
            </div>
          );
        }
        return (
          <ChoiceSet
            key={i}
            multiple={!!q.multiple}
            name={key}
            value={v[0]}
            onPick={(c) => set(i, [c])}
            data-field={i}
            className="flex min-w-0 flex-col gap-0.5"
            disabled={disabled || !!sending}
            aria-describedby={describedBy}
          >
            <legend className="mb-1 text-ui text-ink">
              {q.text}
              {required}
            </legend>
            {(q.choices ?? []).map((c) => (
              <ChoiceRow
                key={c}
                name={key}
                choice={c}
                multiple={!!q.multiple}
                on={v.includes(c)}
                disabled={disabled || !!sending}
                onToggle={() => set(i, v.includes(c) ? v.filter((x) => x !== c) : [...v, c])}
              />
            ))}
            {help}
            {errorLine}
          </ChoiceSet>
        );
      })}
      {!disabled && (
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
          {!ownExit && (
            <Button variant="secondary" loading={sending === 'cancel'} disabled={!!sending} onClick={onDismiss}>
              Dismiss
            </Button>
          )}
          {actions.map((a, k) => (
            <Button
              key={a.id}
              type="submit"
              value={a.id}
              variant={k === 0 ? 'primary' : 'secondary'}
              loading={sending === a.id}
              disabled={!!sending}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </form>
  );
}

export function QuestionForm({
  interactionId,
  questions,
  disabled,
  sending,
  submitLabel,
  onSubmit,
  onDecline,
  onCancel,
  agentChoices = false,
}: Readonly<{
  interactionId: string;
  questions: Question[];
  /** The provider takes no answers from UAM. */
  disabled: boolean;
  /** An answer, a decline or a cancel is on its way: the buttons stay, disabled, the chosen one spinning. */
  sending: 'answer' | 'decline' | 'cancel' | null;
  submitLabel: string;
  onSubmit: (answers: string[][]) => void;
  onDecline: () => void;
  /** An elicitation may also be dismissed without declining it. */
  onCancel?: () => void;
  /** Copilot's own ask_user form: its choices are the agent's Markdown, with a recommendation and what each changes. */
  agentChoices?: boolean;
}>) {
  const [chosen, setChosen] = useState<string[][]>(() => questions.map(() => []));
  const [custom, setCustom] = useState<string[]>(() => questions.map(() => ''));

  // One source per answer: free text replaces the chosen options, and choosing an option drops the text.
  function toggle(qi: number, choice: string, multiple: boolean) {
    setCustom((prev) => prev.map((v, i) => (i === qi ? '' : v)));
    setChosen((prev) =>
      prev.map((arr, i) => {
        if (i !== qi) return arr;
        if (!multiple) return [choice];
        return arr.includes(choice) ? arr.filter((c) => c !== choice) : [...arr, choice];
      }),
    );
  }

  function type(qi: number, text: string) {
    setCustom((prev) => prev.map((v, i) => (i === qi ? text : v)));
    if (text.trim()) setChosen((prev) => prev.map((arr, i) => (i === qi ? [] : arr)));
  }

  const answers = questions.map((q, i) => {
    const c = (custom[i] ?? '').trim();
    return q.custom && c ? [c] : (chosen[i] ?? []).slice();
  });
  // An optional form field may stay empty; the service checks every field again.
  const complete = answers.every((a, i) => a.length > 0 || (!!questions[i].field && !questions[i].field.required));

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (complete && !sending) onSubmit(answers);
  }

  if (disabled && questions.length === 0) return null;

  return (
    <form onSubmit={submit} data-draft={answers.some((a) => a.length) ? '' : undefined} className="mt-2">
      {questions.map((q, qi) => (
        <ChoiceSet
          key={qi}
          multiple={!!q.multiple}
          name={`q-${interactionId}-${qi}`}
          value={chosen[qi]?.[0]}
          onPick={(c) => toggle(qi, c, false)}
          className="mb-3 min-w-0"
          disabled={disabled || !!sending}
        >
          <legend className="mb-1.5 text-ui text-ink">
            {q.header && <span className="mr-1.5 text-caption text-muted">{q.header}</span>}
            {q.text}
            {q.field && <span className="block text-caption text-muted">{fieldHint(q.field)}</span>}
          </legend>
          <div className="flex flex-col gap-0.5">
            {(q.choices ?? []).map((c) => (
              <ChoiceRow
                key={c}
                name={`q-${interactionId}-${qi}`}
                choice={c}
                multiple={!!q.multiple}
                on={(chosen[qi] ?? []).includes(c)}
                disabled={disabled || !!sending}
                code={agentChoices}
                onToggle={() => toggle(qi, c, true)}
              />
            ))}
            {q.custom && (
              <label htmlFor={`q-${interactionId}-${qi}-custom`} className="mt-1 flex items-center">
                <span className="sr-only">Your answer</span>
                <Input
                  id={`q-${interactionId}-${qi}-custom`}
                  placeholder="Your answer"
                  value={custom[qi] ?? ''}
                  onChange={(e) => type(qi, e.target.value)}
                />
              </label>
            )}
          </div>
        </ChoiceSet>
      ))}
      {!disabled && (
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
          <Button variant="secondary" loading={sending === 'decline'} disabled={!!sending} onClick={onDecline}>
            Decline
          </Button>
          {onCancel && (
            <Button variant="secondary" loading={sending === 'cancel'} disabled={!!sending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" variant="primary" loading={sending === 'answer'} disabled={!complete || !!sending}>
            {submitLabel}
          </Button>
        </div>
      )}
    </form>
  );
}
