// The request that a thread waits on first (its summary's `ask`), as a list may offer to answer it: with the rules of the
// thread view, and never on a text that the list does not have whole.
import type { Answer, Ask, SessionSummary } from '../api';
import { permissionButtons } from '../components/interactions/permission.ts';
import { choiceParts, type ChoiceParts } from './answer.ts';
import { ROW_TEXT } from './rowReason.ts';
import { commandRisk } from './shellRisk.ts';

export interface RowRequest {
  /** For `api.respond`. */
  id: string;
  /** Why the command is risky, in the words of the thread view; '' when nothing marks it. */
  risk: string;
  /** A permission's buttons, in the order and the tone of the thread view; none while `review`. */
  buttons: ReturnType<typeof permissionButtons>;
  /** The choices of a question, `choice` as the answer gives it. */
  choices: (ChoiceParts & { choice: string })[];
  multiple: boolean;
  custom: boolean;
  /** The row does not show all of the request: a part of its text, some of its choices, a form or a password. It only opens the thread, which does. */
  review: boolean;
}

type Row = Pick<SessionSummary, 'ask' | 'workdir' | 'real_workdir' | 'capabilities'>;

/** The folders that a thread's commands may name without a mark. */
export const threadRoots = (s: Pick<SessionSummary, 'workdir' | 'real_workdir'>): string[] =>
  [s.workdir, s.real_workdir].filter((r): r is string => !!r);

const isShell = (ask: Ask) => ask.kind === 'permission' && ask.title === 'Run shell command';

/**
 * What a row may offer for the request it waits on; null when there is none that it can answer (an older service names
 * none). `fits`: how many characters of the text the row shows, in its one line.
 */
export function rowRequest(s: Row, fits = ROW_TEXT): RowRequest | null {
  const { ask } = s;
  if (!ask?.id) return null;
  const permission = ask.kind === 'permission';
  const takes = permission ? s.capabilities.permissions : s.capabilities.questions;
  const risk = isShell(ask)
    ? commandRisk(ask.detail ?? '', !!ask.warned, !!ask.unsandboxed, threadRoots(s))
    : ask.unsandboxed
      ? 'Runs outside the sandbox'
      : '';
  const choices = (ask.choices ?? []).map((choice) => ({ ...choiceParts(choice), choice }));
  const text = ((permission && ask.detail) || ask.title).trim();
  const review =
    !takes ||
    text.length > fits ||
    /[\n\r]/.test(text) ||
    !!ask.cut ||
    !!ask.more_choices ||
    !!ask.fields ||
    (permission ? !ask.options?.length : !choices.length && !ask.custom);
  return {
    id: ask.id,
    risk,
    buttons: permission && !review ? permissionButtons(ask.options ?? [], !!risk) : [],
    choices: review ? [] : choices,
    multiple: !!ask.multiple,
    custom: !!ask.custom,
    review,
  };
}

/** The answer of a permission's button. */
export const decisionAnswer = (option: { id: string }): Answer => ({ decision: option.id });

/** The answer of a question: the choices picked, or the text typed. */
export const choiceAnswer = (picked: readonly string[]): Answer => ({ answers: [[...picked]] });
