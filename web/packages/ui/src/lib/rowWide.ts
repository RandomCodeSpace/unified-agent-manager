// What a thread's row says beside its name when the list has the full width of the page: the reason of its state and what
// goes with it, on two lines, and its changes at the end. The words of a request that waits come from lib/askWords.ts.

import type { RowLine, RowWide, RowWords } from '@nodaic/ui';
import type { SessionSummary } from '../api';
import { formatCredits } from './cost.ts';
import { plural } from './plural.ts';
import type { RowReason } from './rowReason.ts';
import { shipWords } from './ship.ts';
import { commandsLeft, isWorkingThread, outcomeFailures, putAwayWork, taskStatus } from './tasks.ts';

/** The button that opens a thread at its request. */
export const OPEN = 'open-request';
/** The start of the `value` of a button that answers; the id of the option comes after it. */
export const ANSWER = 'answer:';

type Part = string | RowWords;

/** What the threads that a thread started did, by the letter of their state (lib/tasks.ts childParts). */
const DID: readonly (readonly [string, string, RowWords['tone']])[] = [
  ['y', 'needs you', 'attention'],
  ['e', 'failed', 'danger'],
  ['w', 'works', undefined],
  ['r', 'waits', undefined],
  ['d', 'done', undefined],
];
const MANY: Readonly<Record<string, string>> = { 'needs you': 'need you', works: 'work', waits: 'wait' };

/** "3 threads: 1 failed, 2 done". */
function childLine(parts: string): RowLine {
  const line: Part[] = [`${plural(parts.length, 'thread')}: `];
  for (const [letter, one, tone] of DID) {
    const n = parts.split(letter).length - 1;
    if (!n) continue;
    if (line.length > 1) line.push(', ');
    const text = `${n} ${n === 1 ? one : (MANY[one] ?? one)}`;
    line.push(tone ? { text, tone } : text);
  }
  return line;
}

/** How the last turn ended, without the number of its files, which the end of the row has. Failed tests are red. */
function outcomeParts({ outcome, diff }: SessionSummary): Part[] {
  if (!outcome || outcome === 'Answered') return [];
  const said = outcome.split('; ').filter((part) => !(diff?.files && /^\d+ files? changed$/.test(part)));
  return said.flatMap((part, i) => [
    ...(i ? ['; '] : []),
    outcomeFailures(part) ? { text: part, tone: 'danger' as const } : part,
  ]);
}

const PUT_AWAY = {
  auto: 'Settled after 7 quiet days',
  merged: 'Settled after its branch was merged',
  reviewed: 'Settled after you read it',
} as const;

/** Only the list of what can settle says this one, with its reason. */
const CAN_SETTLE = 'Can settle';

/** The first line: the reason of the state in its color, then what it is about; else how the last turn ended. */
function firstLine(s: SessionSummary, reason: RowReason | null): Part[] {
  const outcome = outcomeParts(s);
  if (!reason || reason.text === CAN_SETTLE) return outcome;
  const { tone, what, code } = reason;
  // Who stopped it, or what.
  const text = reason.text === 'Stopped' ? taskStatus(s, false).text : reason.text;
  // Its changes are at the end of the row, and its merge request is on the second line.
  if (tone === 'success')
    return [{ text: 'Finished', tone, strong: true }, ...(outcome.length ? [' ', ...outcome] : [])];
  const more = what ?? (tone === 'danger' ? s.state_detail.split('\n')[0] : '');
  const head: Part = tone === 'neutral' ? text : { text, tone, strong: true };
  if (!more || more === text) return [head];
  return [head, tone === 'neutral' ? ': ' : ' ', code ? { text: more, code: true } : more];
}

/** What else is to know, the most useful first: only one of them has room. */
function otherLines(s: SessionSummary, reason: RowReason | null, parts: string | undefined): RowLine[] {
  const lines: RowLine[] = [];
  const { budget, merge_request: mr, worktree, subagents_running: agents } = s;
  // A reason without a color took the first line.
  const outcome = outcomeParts(s);
  if (reason?.tone === 'neutral' && reason.text !== CAN_SETTLE && outcome.length) lines.push(outcome);
  // Its turn is over: then its agents are the reason itself.
  if (agents && isWorkingThread(s) && reason?.text !== 'In the background')
    lines.push(`${plural(agents, 'agent')} ${agents === 1 ? 'works' : 'work'}`);
  if (parts) lines.push(childLine(parts));
  if (budget && !budget.reached) {
    const spent = [
      budget.credits && `${formatCredits(budget.spent)} of ${formatCredits(budget.credits)} AI credits`,
      budget.quota_percent &&
        `quota ${budget.quota_used === undefined ? 'not read yet' : `${formatCredits(budget.quota_used)}%`} of ${budget.quota_percent}%`,
    ].filter(Boolean);
    if (spent.length) lines.push(`Budget: ${spent.join(', ')}`);
  }
  if (mr) {
    const state = s.ship ? shipWords(s.ship) : mr.draft && mr.state === 'opened' ? 'draft' : mr.state;
    lines.push(`!${mr.iid} ${state === 'opened' ? 'open' : state.toLowerCase()}`);
  }
  const left = commandsLeft(s);
  if (left) lines.push(left);
  const pending = isWorkingThread(s) ? null : putAwayWork(s);
  if (pending)
    lines.push(
      [
        pending.uncommitted > 0 && `${plural(pending.uncommitted, 'file')} not committed`,
        pending.unpushed > 0 && `${plural(pending.unpushed, 'commit')} not pushed`,
      ]
        .filter(Boolean)
        .join(', '),
      `Own worktree, branch ${worktree!.branch}`,
    );
  return lines;
}

/** The lines and the changes of a row. `asked`: the lines of the request that waits, in place of the reason. */
export function rowWide(
  s: SessionSummary,
  reason: RowReason | null,
  { parts, asked }: { parts?: string; asked?: RowWide['lines'] } = {},
): RowWide {
  const { diff } = s;
  const end: RowWide['end'] = diff?.files
    ? [
        [
          ...(diff.additions ? [{ text: `+${diff.additions}`, tone: 'added' as const }] : []),
          ...(diff.additions && diff.deletions ? [' '] : []),
          ...(diff.deletions ? [{ text: `−${diff.deletions}`, tone: 'removed' as const }] : []),
        ],
        plural(diff.files, 'file'),
      ]
    : undefined;
  if (asked) return { lines: asked, end };
  const first = firstLine(s, reason);
  const [one, two] = [...(first.length ? [first] : []), ...otherLines(s, reason, parts)];
  if (one && two) return { lines: [one, two], end };
  if (one) return { lines: [one], end };
  if (s.stage === 'settled') return { lines: [s.settled_by ? PUT_AWAY[s.settled_by] : 'Settled by you'], end };
  return { lines: [taskStatus(s, false).text], end };
}

/** The lines of a thread that can settle: why, then what it leaves. */
export function settleLines(s: SessionSummary, parts?: string): NonNullable<RowWide['lines']> {
  const outcome = outcomeParts(s);
  const why: RowWords = { text: s.settle_suggestion ?? '', tone: 'success', strong: true };
  const left = parts && /[yew]/.test(parts) ? childLine(parts) : undefined;
  if (left) return [outcome.length ? [why, ' ', ...outcome] : [why], left];
  return outcome.length ? [[why], outcome] : [[why]];
}
