// Why a thread is in its state: the second line of its row in the list. taskStatus (lib/tasks.ts) has the word of the
// state, which the row says to a screen reader; this has the reason, which the row shows.

import type { CustomModel, Doing, SessionSummary } from '../api';
import { plural } from './plural.ts';
import { failureWords } from './failure.ts';
import { BUDGET_REACHED, shownState, taskNeed, taskStatus, waitingWhy } from './tasks.ts';
import { stepWords } from './transcript/tools.ts';
import { uamToolWord } from './transcript/uamCalls.ts';

export interface RowReason {
  /** What the point and the words mean: it needs you, works, failed, ended well, or only stands there. The first and the third
   * are only for a thread that the count "need you" has (needsYouNow). */
  tone: 'attention' | 'work' | 'danger' | 'success' | 'neutral';
  text: string;
  /** What `text` acts on: the command, the file or the changes; it is cut before `text`. */
  what?: string;
  /** `what` is code. */
  code?: boolean;
}

/** What you allow, in the words before the command, the file or the address: "Allow npm ci", "Allow writing README.md". */
const ALLOW: Record<string, string> = {
  'Run shell command': 'Allow',
  'Write file': 'Allow writing',
  'Read file': 'Allow reading',
  'Access paths outside the workspace': 'Allow using',
  'Fetch URL': 'Allow fetching',
  'Store memory': 'Allow remembering',
};

/** A question can be a page long. Its row has one line, which a screen reader says as the name of the row. */
export const ROW_TEXT = 120;
const line = (text: string) => (text.length > ROW_TEXT ? `${text.slice(0, ROW_TEXT - 1).trimEnd()}…` : text);

const first = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The step of a thread at work. Until the service says one, it is only at work. */
function step(s: SessionSummary, doing: Doing | undefined): Omit<RowReason, 'tone'> {
  if (s.setup_spec_kit) return { text: 'Preparing Spec Kit' };
  if (s.setup_started_at) return { text: 'Setting up the worktree' };
  if (s.compacting || doing?.by === 'compaction') return { text: 'Compacting the conversation' };
  if (s.budget?.wrapping_up) return { text: 'Writing a handoff', what: 'budget reached' };
  // Its turn is over, its subagents are not.
  if (s.state === 'completed' || s.state === 'idle')
    return s.subagents_running
      ? { text: 'In the background', what: plural(s.subagents_running, 'subagent') }
      : { text: 'Working' };
  if (doing?.by === 'subagent') return { text: 'Waiting on subagents' };
  if (doing?.kind === 'model') return { text: 'Thinking' };
  if (doing?.kind !== 'local' || !doing.tool) return { text: shownState(s) === 'starting' ? 'Starting' : 'Working' };
  const own = uamToolWord(doing.tool, doing.detail);
  if (own) return { text: first(own) };
  const { verb, what } = stepWords(doing.tool, doing.detail);
  return { text: verb, what, code: !!doing.detail };
}

/** What a finished turn left: its changes and its merge request, else the words for what it did. */
function result({ diff, merge_request: mr, outcome }: SessionSummary): Omit<RowReason, 'tone'> {
  const request = mr ? `!${mr.iid} ${mr.draft ? 'draft' : mr.state}` : '';
  const changes = diff?.files ? `+${diff.additions} −${diff.deletions} in ${plural(diff.files, 'file')}` : '';
  const what = [changes, request].filter(Boolean).join(', ');
  if (what) return { text: 'Finished', what };
  return { text: outcome && outcome !== 'Answered' ? outcome : 'Finished' };
}

/** The reason of a thread's state; null for one with nothing to say, whose row names its Project. `custom`: as in taskStatus. */
export function rowReason(
  s: SessionSummary,
  unread: boolean,
  doing?: Doing,
  custom?: readonly Pick<CustomModel, 'name' | 'model_id'>[],
): RowReason | null {
  const { label } = taskStatus(s, unread);
  switch (label) {
    case 'Needs permission': {
      const need = taskNeed(s);
      const text = need?.text ? `${label} to ${need.text}` : label;
      if (!need?.detail) return { tone: 'attention', text };
      return { tone: 'attention', text: ALLOW[s.ask!.title] ?? first(need.text), what: line(need.detail), code: true };
    }
    case 'Needs answer':
      return { tone: 'attention', text: line(first(taskNeed(s)?.text || label)) };
    case 'Ship stuck':
      return { tone: 'attention', text: label, what: s.ship?.reason };
    case 'Interrupted':
      return { tone: 'attention', text: label, what: s.queue_paused ? 'queue paused' : undefined };
    case 'Error':
      return { tone: 'danger', text: failureWords(s, undefined, custom)?.cause ?? 'Stopped with an error' };
    case 'Retrying':
      // UAM tries again by itself.
      return { tone: 'neutral', text: label, what: failureWords(s, undefined, custom)?.cause };
    case 'Starting':
    case 'Working':
      return { tone: 'work', ...step(s, doing) };
  }
  // It rests. What it waits for comes before what it did.
  if (s.waiting) return { tone: 'neutral', text: label, what: waitingWhy(s.waiting) };
  if (s.queue_paused) return { tone: 'neutral', text: 'Queue paused' };
  if (label === 'Finished') {
    if (s.budget?.reached) return { tone: 'neutral', text: BUDGET_REACHED };
    if (unread) return { tone: 'success', ...result(s) };
    if (s.settle_suggestion) return { tone: 'neutral', text: 'Can settle' };
    return null;
  }
  return label === 'Stopped' ? { tone: 'neutral', text: label } : null;
}
