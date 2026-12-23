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
