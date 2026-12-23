// The in-browser fake's open issues (docs/guide/git-and-gitlab.md, Threads from open issues): unified-agent-manager's
// on GitHub and notes-site's on GitLab. `?mock&openissues=1` starts with the switch on, and `?mock&openissues=signed-out`
// with gh signed out. Issue #77 cannot be read.

import type { IssueStart, OpenIssue, Project, SessionSummary, Settings } from '../api';

type Json = Record<string, unknown>;

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fail = (status: number, error: string) => json(status, { error });

const GITHUB: Omit<OpenIssue, 'url'>[] = [
  { number: 412, title: 'Login fails after the session cookie expires', labels: ['bug', 'auth'], updated_at: ago(1) },
  {
    number: 409,
    title: 'Export the monthly report as CSV, with a date range, a column picker and the totals of each group',
    labels: ['feature', 'reports', 'needs design'],
    updated_at: ago(5),
  },
  { number: 77, title: 'Private: rotate the signing keys', labels: ['security'], updated_at: ago(20) },
  { number: 398, title: 'The sidebar loses its scroll position', labels: ['bug'], updated_at: ago(30) },
  { number: 391, title: 'Say which folder a routine runs in', updated_at: ago(52) },
  { number: 388, title: 'Dark theme: the diff header is hard to read', labels: ['theme'], updated_at: ago(80) },
  { number: 371, title: 'Retry a failed upload without picking the file again', updated_at: ago(140) },
  { number: 365, title: 'Search finds archived Threads twice', labels: ['bug', 'search'], updated_at: ago(200) },
  { number: 350, title: 'Keep the terminal size when the panel closes', updated_at: ago(400) },
  { number: 342, title: 'Document the backup format', labels: ['docs'], updated_at: ago(700) },
  { number: 318, title: 'Tooltips stay open on touch', labels: ['mobile'], updated_at: ago(1100) },
  { number: 301, title: 'Allow a second mail address for alerts', updated_at: ago(2100) },
];
const GITLAB: Omit<OpenIssue, 'url'>[] = [
  { number: 12, title: 'Broken links on the archive page', labels: ['content'], updated_at: ago(3) },
  { number: 9, title: 'Add a feed', updated_at: ago(90) },
];

export function issuesMock({
  projects,
  settings,
  sessions,
}: {
  projects: () => Project[];
  settings: () => Settings;
  sessions: () => SessionSummary[];
}) {
  const signedOut = new URLSearchParams(window.location.search).get('openissues') === 'signed-out';
  const of = (id: string) => {
    const web = projects().find((p) => p.id === id)?.web_url;
    if (!settings().open_issues || !web) return null;
    const github = web.startsWith('https://github.com/');
    return {
      host: github ? ('github' as const) : ('gitlab' as const),
      name: github ? 'GitHub' : 'GitLab',
      issues: (github ? GITHUB : GITLAB).map((i) => ({
        ...i,
        url: `${web}${github ? '' : '/-'}/issues/${i.number}`,
      })),
    };
  };
  return {
    /** Why a Thread cannot start from `issue`, as the service refuses it; null when it can. */
    refusal(projectId: string, issue: unknown): Response | null {
      const url = (issue as { url?: string } | undefined)?.url;
      if (!url) return null;
      const taken = sessions().find(
        (s) => s.project_id === projectId && s.issue?.url === url && (s.stage ?? 'active') === 'active',
      );
      return taken ? fail(409, `the issue is already in the thread “${taken.name}”`) : null;
    },
    route(method: string, path: string, body: Json): Response | null {
      const m = /^\/api\/projects\/([^/]+)\/issues(?:\/(\d+))?$/.exec(path);
      if (!m) return null;
      const repo = of(decodeURIComponent(m[1]));
      if (method === 'GET' && !m[2]) {
        if (repo && signedOut)
          return fail(409, 'gh is not signed in to github.com. Run gh auth login in a terminal on the server.');
        return json(200, repo ? { host: repo.host, issues: repo.issues } : { issues: [] });
      }
      if (method !== 'POST' || !m[2]) return null;
      const issue = repo?.issues.find((i) => i.number === Number(m[2]));
      if (!repo || !issue) return fail(409, 'this Project cannot start from issues');
      if (issue.number === 77) return fail(502, 'gh could not read the issue: HTTP 500.');
      return json(200, {
        name: `#${issue.number} ${issue.title}`,
        issue: { iid: issue.number, url: issue.url },
        text: `${String(body.instruction ?? '').trim() || 'Work on this issue, then check that it is done.'}\n\n## ${repo.name} issue #${issue.number}\n${issue.url}\n\n> Title: ${issue.title}\n> \n> The steps, and what should happen instead.`,
      } satisfies IssueStart);
    },
  };
}
