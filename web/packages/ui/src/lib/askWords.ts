// The request that a thread waits on, in the full width of the list: what it is, how risky it is, and the buttons that
// answer it there (lib/ask.ts has the rules). The reader of commands behind it is large, so it is not on the first load.

import type { RowButton, RowLine, RowWide, RowWords } from '@nodaic/ui';
import type { Ask, SessionSummary } from '../api';
import { isShell, rowRequest, threadRoots, type RowRequest } from './ask.ts';
import { hintPath } from './filePaths.ts';
import { permissionTitle } from './requests.ts';
import { ANSWER, OPEN } from './rowWide.ts';
import { needsReading, riskyLine } from './shellRisk.ts';
import { stripInlineMarkdown } from './words.ts';

export interface AskedRow {
  /** Null when the service names no request that a list can answer. */
  request: RowRequest | null;
  lines: NonNullable<RowWide['lines']>;
  /** `value` is `ANSWER` with the id of the option, or `OPEN` (lib/rowWide.ts). */
  buttons: readonly RowButton[];
}

const OUTSIDE = 'Outside the project';
/** What cannot be taken back. */
const GRAVE = new Set(['Deletes files', 'Discards changes', 'Runs as root', 'Rewrites git history']);

const lower = (text: string) => (/^[A-Z]{2}|^Copilot/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1));
const cutTo = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, Math.max(1, most - 1)).trimEnd()}…` : text;

/** The command, the path or the address; of a command that the row does not show whole, its most telling line. */
function subject(s: SessionSummary, ask: Ask, review: boolean, fits: number): RowLine | undefined {
  const detail = ask.detail?.trim();
  if (!detail) return undefined;
  const lines = detail.split('\n');
  if (ask.title !== 'Run shell command')
    return [{ text: threadRoots(s).reduce((path, root) => hintPath(path, root) ?? path, lines[0]), code: true }];
  if (!review) return [{ text: detail, code: true }];
  const risky = riskyLine(detail, threadRoots(s)) ?? { text: lines[0].trim(), line: 1, of: lines.length };
  const where = risky.of > 1 ? ` line ${risky.line} of ${risky.of}` : '';
  return [{ text: cutTo(risky.text, fits - where.length), code: true }, ...(where ? [where] : [])];
}

/** A command is long to read, and a row asks for it at each drawing. */
const read = new WeakMap<Ask, { s: SessionSummary; fits: number; child: boolean; row: AskedRow }>();

/** `fits`: how many letters of a command one line of the row has room for. `child`: a row in a card, which has only the first line. */
export function askedRow(s: SessionSummary, fits: number, child = false): AskedRow | null {
  const { ask } = s;
  if (!ask || s.stage === 'settled' || s.stage === 'archived') return null;
  const last = read.get(ask);
  if (last?.s === s && last.fits === fits && last.child === child) return last.row;
  const row = rowOf(s, ask, fits, child);
  read.set(ask, { s, fits, child, row });
  return row;
}

function rowOf(s: SessionSummary, ask: Ask, fits: number, child: boolean): AskedRow {
  const request = rowRequest(s, fits);
  const review = request?.review ?? true;
  const open = (label: string): RowButton[] => [{ value: OPEN, label }];

  if (ask.kind === 'permission') {
    const risks = request?.risk ? request.risk.split(' · ') : [];
    const about: (string | RowWords)[] = [
      { text: permissionTitle(ask, risks.includes(OUTSIDE)), tone: 'attention', strong: true },
      ...risks
        .filter((risk) => risk !== OUTSIDE)
        .flatMap((risk) => [', ', GRAVE.has(risk) ? { text: lower(risk), tone: 'danger' as const } : lower(risk)]),
    ];
    const what = subject(s, ask, review, fits);
    const lines: AskedRow['lines'] = what ? [about, what] : [about];
    // What cannot be taken back is not one press away in a list: the thread shows the command and its request in full.
    if (!request?.buttons || child || (isShell(ask) && needsReading(ask.detail ?? '', threadRoots(s))))
      return { request, lines, buttons: open('Review') };
    const { no, yes } = request.buttons;
    const answers = [no[0], yes].flatMap((button) =>
      button ? [{ value: ANSWER + button.option.id, label: button.words, primary: button.primary || undefined }] : [],
    );
    return { request, lines, buttons: yes ? answers : open('Review') };
  }

  const title = stripInlineMarkdown(ask.title);
  const asks: RowWords = { text: title, tone: 'attention', strong: true };
  if (ask.kind === 'plan_review')
    return { request, lines: [[{ ...asks, text: 'Plan ready' }]], buttons: open('Review') };
  const others = (ask.fields ?? 1) - 1;
  const first: RowLine = others > 0 ? [asks, `, and ${others} more question${others === 1 ? '' : 's'}`] : [asks];
  const choices = [...(ask.choices ?? []), ...(ask.more_choices ? [`${ask.more_choices} more`] : [])];
  const second = ask.reason ? stripInlineMarkdown(ask.reason) : choices.map(stripInlineMarkdown).join(', ');
  // A long question has both lines for itself.
  const lines: AskedRow['lines'] = second && title.length <= fits ? [first, second] : [first];
  return { request, lines, buttons: open('Answer') };
}
