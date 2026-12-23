// Threads from open issues (docs/guide/git-and-gitlab.md): what the new thread page reads from its list.
import type { OpenIssue, SessionSummary } from '../api';

/** The most issues started at once. */
export const MAX_ISSUES = 10;

/** The host an issue's address is on, for its link's name. */
export const issueHost = (url: string): 'GitHub' | 'GitLab' => (url.includes('/-/issues/') ? 'GitLab' : 'GitHub');

/** The Project's open Thread on each issue address: such an issue is not started again. */
export function issueThreads(sessions: readonly SessionSummary[], projectId: string): Map<string, SessionSummary> {
  return new Map(
    sessions.flatMap((s) =>
      s.issue && s.project_id === projectId && (s.stage ?? 'active') === 'active' ? [[s.issue.url, s] as const] : [],
    ),
  );
}

/** The issues whose number (`#12` or `12`), title or a label holds `query`. */
export function findIssues(issues: readonly OpenIssue[], query: string): readonly OpenIssue[] {
  const q = query.trim().toLowerCase();
  if (!q) return issues;
  return issues.filter((i) => [`#${i.number}`, i.title, ...(i.labels ?? [])].some((t) => t.toLowerCase().includes(q)));
}

/**
 * How many of the `chosen` issues' Threads wait to start, as the line says it: '' when each has a place (Settings:
 * Threads that work at the same time), or for one, whose own page says it. What takes a place is the service's rule
 * (takesPlace in thread_limit.go): a turn that runs or is on its way, not a page that opens a conversation.
 */
export function issuesWaitText(chosen: number, limit: number, sessions: readonly SessionSummary[]): string {
  const works = sessions.filter((s) => s.state === 'working' || s.sending || s.setup_started_at).length;
  const waits = chosen - Math.max(limit - works, 0);
  if (!limit || chosen < 2 || waits < 1) return '';
  const who = waits === chosen ? `these ${waits} wait` : `${waits} of these ${waits === 1 ? 'waits' : 'wait'}`;
  return `At most ${limit === 1 ? '1 thread works' : `${limit} threads work`} at a time, so ${who} to start.`;
}

/** An issue whose Thread did not start, or started without its first message (`started`), and why. */
export interface IssueFailure {
  number: number;
  reason: string;
  started?: boolean;
}

export function issueFailureText({ number, reason, started }: IssueFailure): string {
  const why = reason.replace(/\.$/, '');
  return started
    ? `#${number} started, but its first message was not sent: ${why}. It is in the composer there.`
    : `#${number} did not start: ${why}.`;
}
