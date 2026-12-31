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

/** The textarea's invitation: typed text is the answer, replacing a staged option; a question without free text takes only an option. */
export function answerPlaceholder(question: Pick<Question, 'custom' | 'field' | 'choices'>, staged: boolean): string {
  if (!question.custom) return 'Choose an option above…';
  if (staged) return 'Or type your own answer…';
  // A custom question with choices (a legacy question, or Copilot's own ask_user form) takes either.
  if (question.choices?.length) return 'Choose an option above, or type your answer…';
  const number = question.field?.type === 'number' || question.field?.type === 'integer';
  const ask = number ? 'Type a number' : 'Type your answer';
  return optional(question) ? `${ask}, or leave it empty…` : `${ask}…`;
}

/** What a form field takes, in a few words: whether it is optional, and its type and bounds. Null for any other question. */
export function fieldHint(field: FormField | undefined): string | null {
  if (!field) return null;
  const parts = [field.required ? 'Required' : 'Optional'];
  const range = (lo: number | undefined, hi: number | undefined, unit: string) => {
    if (lo !== undefined && hi !== undefined) parts.push(`${lo} to ${hi}${unit}`);
    else if (lo !== undefined) parts.push(`at least ${lo}${unit}`);
    else if (hi !== undefined) parts.push(`at most ${hi}${unit}`);
  };
  if (field.type === 'integer') parts.push('whole number');
  else if (field.type === 'number') parts.push('number');
  if (field.format)
    parts.push(
      { email: 'email address', uri: 'URL', date: 'date (YYYY-MM-DD)', 'date-time': 'date and time (RFC 3339)' }[
        field.format
      ],
    );
  range(field.minimum, field.maximum, '');
  range(field.min_length, field.max_length, ' characters');
  range(field.min_items, field.max_items, ' choices');
  return parts.join(' · ');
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
  if (question.custom && typed) return [[typed]];
  if (staged.length) return [[...staged]];
  return optional(question) ? [[]] : null;
}

/** The options a question starts with picked: the one the agent recommends, or with several answers every one it recommends. */
export function recommendedChoices(question: Pick<Question, 'choices' | 'multiple'>): string[] {
  const marked = (question.choices ?? []).filter((c) => choiceParts(c).recommended);
  return question.multiple ? marked : marked.slice(0, 1);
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

/** Whether a question has an answer to send: a picked option, or typed text where it takes free text. */
export const answered = (question: Pick<Question, 'custom'>, pick: QuestionPick | undefined): boolean =>
  !!pick && (pick.choices.length > 0 || (!!question.custom && !!pick.typed.trim()));
