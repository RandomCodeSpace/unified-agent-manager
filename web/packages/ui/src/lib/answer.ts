// Answering an agent's question from the composer (DESIGN.md Composer, answer mode). The
// provider takes a plain string per question, so the answer is exactly one of the staged
// options or the typed text, never both, and nothing goes along with it. The composer keeps
// the other one, and hands over here only what counts (usePicks). Pure rules; the
// Composer owns the requests.

import type { FormField, Question } from '../api';

/** How the agent marks the option it recommends: "(Recommended)", in any case, at the end of the label. */
const RECOMMENDED = /\s*\(recommended\)\s*$/i;
/** What separates a choice's label from what picking it changes ("Keep it — the next run overwrites it"), as agents are asked to write it. */
const CONSEQUENCE = /\s+[—–]\s+/;
/** A label that starts by destroying something ("Delete it", "Yes, overwrite"): the only destructive option UAM can tell from the words. */
const DESTRUCTIVE = /^(?:yes[,:]?\s+)?(?:delete|remove|overwrite|force|discard|wipe|erase)\b/i;

/** One choice as the card shows it: its label, what picking it changes, whether the agent recommends it, whether it destroys something. */
export interface ChoiceParts {
  label: string;
  consequence: string;
  recommended: boolean;
  destructive: boolean;
}

/**
 * A choice split as the agent wrote it: the label before " — ", what picking it changes after it, and the
 * "(Recommended)" mark taken off the label (or off the end, when the agent put it last). The choice itself is
 * still what the answer sends.
 */
export function choiceParts(choice: string): ChoiceParts {
  const cut = CONSEQUENCE.exec(choice);
  let label = cut ? choice.slice(0, cut.index) : choice;
  let consequence = cut ? choice.slice(cut.index + cut[0].length).trim() : '';
  let recommended = false;
  if (RECOMMENDED.test(label)) {
    recommended = true;
    label = label.replace(RECOMMENDED, '');
  } else if (RECOMMENDED.test(consequence)) {
    recommended = true;
    consequence = consequence.replace(RECOMMENDED, '');
  }
  label = label.trim() || choice;
  return { label, consequence, recommended, destructive: DESTRUCTIVE.test(label) };
}

/** A form field the user may leave empty. */
const optional = (question: Pick<Question, 'field'>): boolean => !!question.field && !question.field.required;

/** The invitation of the message field while it takes the answer: the options of the question stand above it. */
export function answerPlaceholder(question: Pick<Question, 'field' | 'choices'>): string {
  if (question.choices?.length) return 'Or type your own answer…';
  const number = question.field?.type === 'number' || question.field?.type === 'integer';
  const ask = number ? 'Type a number' : 'Type your answer';
  return optional(question) ? `${ask}, or leave it empty…` : `${ask}…`;
}

/** What a form field takes, beside its label: whether it must have an answer, and its limits. Empty when neither needs a word. */
export function fieldHint(field: FormField | undefined): string {
  if (!field) return '';
  const range = (lo: number | undefined, hi: number | undefined, unit = '') => {
    if (lo !== undefined && hi !== undefined) return lo === hi ? `${lo}${unit}` : `${lo} to ${hi}${unit}`;
    if (lo !== undefined) return `at least ${lo}${unit}`;
    return hi === undefined ? '' : `at most ${hi}${unit}`;
  };
  const limits = [
    range(field.minimum, field.maximum) || { integer: 'whole number', number: 'number' }[field.type as string],
    // The control of the browser takes no other text for the other formats.
    field.format === 'date-time' && 'date and time (RFC 3339)',
    range(field.min_length, field.max_length, ' characters'),
    range(field.min_items, field.max_items, ' choices'),
  ];
  return [field.required && 'required', ...limits].filter(Boolean).join(', ');
}

/** The service checks the same field limits again before it delivers an answer. */
export function fieldError(field: FormField | undefined, values: readonly string[]): string | undefined {
  if (!field || !values.length) return;
  const value = values[0];
  if (values.some((v) => !v.trim())) return 'Enter an answer.';
  if (field.type === 'array') {
    if (field.min_items !== undefined && values.length < field.min_items) return 'Choose more options.';
    if (field.max_items !== undefined && values.length > field.max_items) return 'Choose fewer options.';
    return;
  }
  if (values.length > 1) return 'Choose one option.';
  if (field.type === 'number' || field.type === 'integer') {
    const number = Number(value);
    if (!Number.isFinite(number) || /^[-+]?0[box]/i.test(value)) return 'Enter a number.';
    if (field.type === 'integer' && !Number.isInteger(number)) return 'Enter a whole number.';
    if (field.minimum !== undefined && number < field.minimum) return 'Enter a larger number.';
    if (field.maximum !== undefined && number > field.maximum) return 'Enter a smaller number.';
    return;
  }
  if (field.type !== 'string') return;
  const length = Array.from(value).length;
  if (field.min_length !== undefined && length < field.min_length) return 'Enter a longer answer.';
  if (field.max_length !== undefined && length > field.max_length) return 'Enter a shorter answer.';
  if (field.format === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value)) return 'Enter an email address.';
  if (field.format === 'uri' && !URL.canParse(value)) return 'Enter a full link.';
  if (field.format === 'date' || field.format === 'date-time') {
    const day = value.slice(0, 10);
    const date = new Date(day);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day)
      return 'Enter a date as YYYY-MM-DD.';
    if (field.format === 'date' && value !== day) return 'Enter the date only.';
    if (
      field.format === 'date-time' &&
      (!/T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    )
      return 'Include the time and time zone.';
  }
}

/**
 * The answer for one question, or null when nothing can be sent: the typed text where the
 * question takes free text, else the staged options, else nothing for an optional form field.
 */
export function answerFromComposer(
  question: Pick<Question, 'custom' | 'field'>,
  text: string,
  staged: readonly string[],
): string[][] | null {
  const typed = text.trim();
  const values = question.custom && typed ? [typed] : [...staged];
  if (!values.length && !optional(question)) return null;
  return fieldError(question.field, values) ? null : [values];
}

/** What one question of a form holds: its picked options and the text typed for it. */
export interface QuestionPick {
  choices: readonly string[];
  typed: string;
}

/**
 * The answers to every question of a form, one array each, or null while one cannot be sent yet. Each question's
 * answer follows `answerFromComposer`: its typed text, else its picked options, else nothing for an optional field.
 */
export function formAnswers(
  questions: readonly Pick<Question, 'custom' | 'field'>[],
  picks: readonly QuestionPick[],
): string[][] | null {
  const out: string[][] = [];
  for (const [i, q] of questions.entries()) {
    const a = answerFromComposer(q, picks[i]?.typed ?? '', picks[i]?.choices ?? []);
    if (!a) return null;
    out.push(a[0]);
  }
  return out;
}

/** An optional field left empty is valid but does not count as answered. */
export const answered = (question: Pick<Question, 'custom' | 'field'>, pick: QuestionPick | undefined): boolean =>
  !!pick && !!answerFromComposer(question, pick.typed, pick.choices)?.[0].length;
