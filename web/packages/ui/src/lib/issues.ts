// Threads from open issues (docs/guide/git-and-gitlab.md): what the new thread page reads from its list.
import type { IssueRef, OpenIssue, SessionSummary } from '../api';

/** The most issues started at once. */
export const MAX_ISSUES = 10;

/** The host an issue's address is on, for its link's name. */
export const issueHost = (url: string): 'GitHub' | 'GitLab' => (url.includes('/-/issues/') ? 'GitLab' : 'GitHub');

/** An issue's name in the Project: `#12`, or `group/project#12` when it is from another project. */
export const issueName = (i: OpenIssue): string => `${i.other ? i.project : ''}#${i.number}`;

/** The same for the issue a Thread works on. */
export const threadIssueName = (i: IssueRef): string => `${i.project ?? ''}#${i.iid}`;

/** Whether the field's text names one issue, by a link or as GitLab writes it (`group/project#12`, `#12`), also with the point of its sentence. The service reads which. */
export const namesIssue = (text: string): boolean =>
  /^https?:\/\/\S+$/i.test(text) || /^(?:[\w.-]+(?:\/[\w.-]+)+)?#\d+[.,;:!?)>]*$/.test(text);

/** The last two names of a project's path: with groups in groups, its start is the same in each row. */
export const shortProject = (path: string): string => {
  const names = path.split('/');
  return names.length > 2 ? `…/${names.slice(-2).join('/')}` : path;
};

/** Where the ticked issues are from and where the work happens; '' when all are the Project's own. */
export function issuesPlaceText(chosen: readonly OpenIssue[], projectName: string): string {
  const others = chosen.filter((i) => i.other);
  if (!others.length) return '';
  if (chosen.length === 1)
    return `#${others[0].number} is from ${others[0].project}. The work happens in ${projectName}.`;
  const who = others.length === chosen.length ? 'The stories are' : 'Some stories are';
  return `${who} from other projects; the work happens in ${projectName}.`;
}

/** The Project's open Thread on each issue address: such an issue is not started again. */
export function issueThreads(sessions: readonly SessionSummary[], projectId: string): Map<string, SessionSummary> {
  return new Map(
    sessions.flatMap((s) =>
      s.issue && s.project_id === projectId && (s.stage ?? 'active') === 'active' ? [[s.issue.url, s] as const] : [],
    ),
  );
}

/** The issues whose number (`#12` or `12`), title, project or a label holds `query`. */
export function findIssues(issues: readonly OpenIssue[], query: string): readonly OpenIssue[] {
  const q = query.trim().toLowerCase();
  if (!q) return issues;
  return issues.filter((i) =>
    [`#${i.number}`, i.title, i.project ?? '', ...(i.labels ?? [])].some((t) => t.toLowerCase().includes(q)),
  );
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
  url: string;
  /** The issue's name (`issueName`). */
  name: string;
  reason: string;
  started?: boolean;
  /** The message could not be kept in the composer of that Thread. */
  notKept?: boolean;
}

export function issueFailureText({ name, reason, started, notKept }: IssueFailure): string {
  const why = reason.replace(/\.$/, '');
  return started
    ? `${name} started, but its first message was not sent: ${why}. ${notKept ? 'This browser could not keep it there. Your text stays here.' : 'It is in the composer there.'}`
    : `${name} did not start: ${why}.`;
}
