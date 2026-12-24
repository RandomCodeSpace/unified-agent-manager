// The in-browser fake's open issues (docs/guide/git-and-gitlab.md, Threads from open issues): unified-agent-manager's
// on GitHub and notes-site's on GitLab, which also has the issues assigned to the account and one that a link finds
// (shop/warehouse#57). `?mock&openissues=1` starts with the switch on, and `?mock&openissues=signed-out` with gh signed
// out. Issue #77 cannot be read, and shop/warehouse#50 is closed.

import type { FoundIssue, IssueStart, OpenIssue, Project, SessionSummary, Settings } from '../api';
import { issueName } from '../lib/issues';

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

/** Assigned to the account, in several projects of the GitLab. */
const ASSIGNED: (Omit<OpenIssue, 'url'> & { project: string })[] = [
  {
    project: 'shop/checkout',
    number: 214,
    title: 'Show the delivery date before the payment step',
    labels: ['story', 'sprint 52'],
    updated_at: ago(0.34),
  },
  {
    project: 'platform/accounts',
    number: 88,
    title: 'Sign-in: keep the address that the user came from',
    labels: ['bug'],
    updated_at: ago(2),
  },
  { project: 'web/notes-site', ...GITLAB[0] },
  {
    project: 'planning/product',
    number: 1031,
    title: 'As a reader, I want to save a post for later',
    labels: ['story', 'sprint 52'],
    updated_at: ago(5),
  },
  {
    project: 'shop/checkout',
    number: 12,
    title: 'Refund an order in two steps',
    labels: ['story'],
    updated_at: ago(26),
  },
  {
    project: 'platform/identity/accounts',
    number: 81,
    title: 'Lock an account after ten wrong passwords',
    labels: ['story'],
    updated_at: ago(50),
  },
  {
    project: 'shop/checkout',
    number: 198,
    title: 'Round the tax for each line, not for the total',
    labels: ['bug'],
    updated_at: ago(75),
  },
  {
    project: 'planning/product',
    number: 1007,
    title: 'As a reader, I want to export my saved posts',
    labels: ['story'],
    updated_at: ago(150),
  },
  { project: 'web/notes-site', ...GITLAB[1] },
];
/** Not assigned to the account. */
const WAREHOUSE = {
  project: 'shop/warehouse',
  number: 57,
  title: 'Print the packing list for each parcel',
  labels: ['story'],
  updated_at: ago(98),
};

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
      web,
      host: github ? ('github' as const) : ('gitlab' as const),
      name: github ? 'GitHub' : 'GitLab',
      issues: (github ? GITHUB : GITLAB).map((i) => ({
        ...i,
        url: `${web}${github ? '' : '/-'}/issues/${i.number}`,
      })),
    };
  };
  type Repo = NonNullable<ReturnType<typeof of>>;
  /** `issue` as a row for the GitLab Project at `web`. */
  const inProject = (web: string, issue: Omit<OpenIssue, 'url'> & { project: string }): OpenIssue => {
    const { origin, pathname } = new URL(web);
    return {
      ...issue,
      url: `${origin}/${issue.project}/-/issues/${issue.number}`,
      ...(`/${issue.project}` !== pathname && { other: true }),
    };
  };
  /** The one issue that `ref` names, or why there is none, as the service says it. */
  const find = (repo: Repo, ref: string): Response => {
    const { host, origin, pathname } = new URL(repo.web);
    const link = URL.parse(ref);
    if (link?.host && link.host !== host)
      return fail(400, `The link is to ${link.host}, but this Project is on ${host}.`);
    const [, path, number] =
      /^\/(.+?)\/-\/(?:issues|work_items)\/(\d+)$/.exec(link?.pathname ?? '') ?? /^([^#]*)#(\d+)$/.exec(ref) ?? [];
    if (!number) return fail(400, 'This is not the link of an issue.');
    const project = path || pathname.slice(1);
    const name = `${project === pathname.slice(1) ? '' : project}#${number}`;
    if (project === WAREHOUSE.project && number === '50') return fail(409, `${name} is closed.`);
    const all = [WAREHOUSE, ...ASSIGNED].map((i) => inProject(repo.web, i));
    const issue = all.find((i) => i.url === `${origin}/${project}/-/issues/${number}`);
    if (!issue) return fail(409, `GitLab shows no issue ${name} to this account.`);
    return json(200, { issue, ...(issue === all[0] && { not_mine: true }) } satisfies FoundIssue);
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
    route(method: string, url: URL, body: Json): Response | null {
      const m = /^\/api\/projects\/([^/]+)\/issues(?:\/(\d+|find))?$/.exec(url.pathname);
      if (!m) return null;
      const repo = of(decodeURIComponent(m[1]));
      if (method === 'GET' && m[2] === 'find')
        return repo
          ? find(repo, url.searchParams.get('ref') ?? '')
          : fail(409, 'this Project cannot start from issues');
      if (method === 'GET' && !m[2]) {
        if (repo && signedOut)
          return fail(409, 'gh is not signed in to github.com. Run gh auth login in a terminal on the server.');
        if (repo?.host === 'gitlab' && url.searchParams.get('assigned') === '1')
          return json(200, { host: repo.host, issues: ASSIGNED.map((i) => inProject(repo.web, i)) });
        return json(200, repo ? { host: repo.host, issues: repo.issues } : { issues: [] });
      }
      if (method !== 'POST' || !m[2]) return null;
      const issue = body.project
        ? repo &&
          [WAREHOUSE, ...ASSIGNED]
            .map((i) => inProject(repo.web, i))
            .find((i) => i.project === body.project && i.number === Number(m[2]))
        : repo?.issues.find((i) => i.number === Number(m[2]));
      if (!repo || !issue) return fail(409, 'this Project cannot start from issues');
      if (issue.number === 77) return fail(502, 'gh could not read the issue: HTTP 500.');
      const name = issueName(issue);
      const { project = '' } = issue;
      const where = issue.other
        ? `The issue is from another project, ${project}. The work happens in this repository, ${new URL(repo.web).pathname.slice(1)}. Write nothing to the issue. In commits and in the merge request, name it \`${name}\`: \`#${issue.number}\` alone is an issue of this repository.\n`
        : '';
      return json(200, {
        name: issue.other ? `${issue.title} (${name})` : `${name} ${issue.title}`,
        issue: { iid: issue.number, url: issue.url, ...(issue.other && { project }) },
        text: `${String(body.instruction ?? '').trim() || 'Work on this issue, then check that it is done.'}\n\n## ${repo.name} issue ${name}\n${issue.url}\n${where}\n> Title: ${issue.title}\n> \n> The steps, and what should happen instead.`,
      } satisfies IssueStart);
    },
  };
}
