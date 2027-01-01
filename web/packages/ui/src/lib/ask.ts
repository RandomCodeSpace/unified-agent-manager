// The request that a thread waits on first (its summary's `ask`), as a list may offer to answer it: with the rules of the
// thread view, and never on a text that the list does not have whole.
import type { Ask, SessionSummary } from '../api';
import { hintPath } from './filePaths.ts';
import { permissionButtons } from './requests.ts';
import { ROW_TEXT } from './rowReason.ts';
import { commandRisk } from './shellRisk.ts';

export interface RowRequest {
  /** For `api.respond`. */
  id: string;
  /** Why the command is risky, in the words of the thread view; '' when nothing marks it. */
  risk: string;
  /** The permission buttons when the row can show the whole request. */
  buttons?: ReturnType<typeof permissionButtons>;
  /** The row does not show all of the request: a part of its text, some of its choices, a form or a password. It only opens the thread, which does. */
  review: boolean;
}

type Row = Pick<SessionSummary, 'ask' | 'workdir' | 'real_workdir' | 'capabilities'>;

/** The folders that a thread's commands may name without a mark. */
export const threadRoots = (s: Pick<SessionSummary, 'workdir' | 'real_workdir'>): string[] =>
  [s.workdir, s.real_workdir].filter((r): r is string => !!r);

export const isShell = (ask: Ask) => ask.kind === 'permission' && ask.title === 'Run shell command';

/** A line break, or a sign that draws nothing. */
const HIDDEN = /[^\P{C}\t]/u;
/** How many places of one letter a text takes: a letter of many other scripts is as wide as two. */
const places = (text: string) => text.length + (text.match(/[^ -~]/g)?.length ?? 0);

/**
 * What a row may offer for the request it waits on; null when there is none that it can answer (an older service names
 * none). `fits`: how many characters of the text the row shows, in its one line.
 */
export function rowRequest(s: Row, fits = ROW_TEXT): RowRequest | null {
  const { ask } = s;
  if (!ask?.id) return null;
  const permission = ask.kind === 'permission';
  const takes = permission ? s.capabilities.permissions : s.capabilities.questions;
  const roots = threadRoots(s);
  const firstLine = (ask.detail ?? '').trim().split('\n')[0] ?? '';
  const outsideFile =
    permission &&
    (ask.title === 'Access paths outside the workspace' ||
      ((ask.title === 'Write file' || ask.title === 'Read file') &&
        firstLine.startsWith('/') &&
        !roots.some((root) => hintPath(firstLine, root))));
  const risk = isShell(ask)
    ? commandRisk(ask.detail ?? '', !!ask.warned, !!ask.unsandboxed, roots)
    : [ask.unsandboxed && 'Runs outside the sandbox', outsideFile && 'Outside the project'].filter(Boolean).join(' · ');
  const text = ((permission && ask.detail) || ask.title).trim();
  const review =
    !takes ||
    places(text) > fits ||
    HIDDEN.test(text) ||
    !!ask.cut ||
    !!ask.more_choices ||
    !!ask.fields ||
    (permission ? !ask.options?.length : !ask.choices?.length && !ask.custom);
  return {
    id: ask.id,
    risk,
    buttons: permission && !review ? permissionButtons(ask.options ?? [], !!risk) : undefined,
    review,
  };
}
