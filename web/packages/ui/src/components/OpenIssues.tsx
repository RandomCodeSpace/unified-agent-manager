import { Heading as NdHeading, Note as NdNote, RowGround } from '@nodaic/ui';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  offers,
  type FoundIssue,
  type OpenIssue,
  type OpenIssues as Answer,
  type Project,
  type SessionSummary,
  type ThreadPlace,
} from '../api';
import { cn } from '../lib/cn';
import { NotKept } from '../lib/createThread';
import { gitLabSignIn } from '../lib/gitlabMemory';
import { newWorktree } from '../lib/places';
import {
  findIssues,
  issueFailureText,
  issueName,
  issuesPlaceText,
  issuesWaitText,
  issueThreads,
  MAX_ISSUES,
  namesIssue,
  shortProject,
  type IssueFailure,
} from '../lib/issues';
import { COMPOSER_FORM, type FirstMessage } from './composer/shared';
import { dateTime, Note, Skeleton, timeAgo, useSettings } from './common';
import { TaskList, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { SearchInput } from './ui/input';
import { Segmented } from './ui/segmented';

/** Starts a new Thread from `issue`; `stay` leaves the page as it is. Resolves with why its first message was not sent, '' once it was; throws when no Thread was made. */
export type StartIssue = (
  first: FirstMessage,
  issue: Pick<OpenIssue, 'number' | 'url' | 'project'> & { stay: boolean },
) => Promise<string>;

/** A GitLab Project's two lists; on GitHub there is only the repository's, whichever is asked for. */
type Tab = 'assigned' | 'project';

const NO_ISSUES: readonly OpenIssue[] = [];

/** How long the field rests before the issue that it names is read. */
const TYPING_ENDS = 500;

/** The issue that `ref` names, '' for none, read once the owner has stopped typing. */
function useFoundIssue(projectId: string, ref: string, signIn: string) {
  const api = useApi();
  const [found, setFound] = useState<{ ref: string; answer?: FoundIssue; error?: string }>();
  useEffect(() => {
    if (!ref) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      api.findIssue(projectId, ref, ctl.signal).then(
        (answer) => !ctl.signal.aborted && setFound({ ref, answer }),
        (e) => !ctl.signal.aborted && setFound({ ref, error: describeError(e) }),
      );
    }, TYPING_ENDS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
      // The same text entered once more is read once more.
      setFound(undefined);
    };
  }, [api, projectId, ref, signIn]);
  return ref && found?.ref === ref ? found : undefined;
}

/**
 * The new thread page's open issues (Settings: Open issues on the new thread page): a list is read when it shows, then
 * ticked and started from the composer. An issue is known by its address: two projects can have the same number.
 * `shown` is false with the switch off or without a GitHub or GitLab remote.
 */
export function useOpenIssues({
  project,
  place,
  setPlace,
  after,
  onStart,
  onNotice,
}: {
  project: Project;
  place: ThreadPlace;
  setPlace: (place: ThreadPlace) => void;
  /** The Thread they all start after, '' for none: beside the composer it says that they wait. */
  after: string;
  onStart: StartIssue;
  /** Says what failed after the owner left the page. */
  onNotice: (text: string) => void;
}) {
  const api = useApi();
  const settings = useSettings();
  const { sessions } = useContext(TaskList);
  const on = !!settings.open_issues && !project.scratch && !project.no_git && offers(project, 'detect_link');
  const [tab, setTab] = useState<Tab>('assigned');
  const [round, setRound] = useState(0);
  // Each list keeps its last answer, so that it shows at once when its tab does and is read again.
  const [reads, setReads] = useState<Partial<Record<Tab, { answer?: Answer; error?: string }>>>({});
  useEffect(() => {
    if (!on) return;
    const ctl = new AbortController();
    api.openIssues(project.id, ctl.signal, tab === 'assigned').then(
      (answer) => !ctl.signal.aborted && setReads((r) => ({ ...r, [tab]: { answer } })),
      (e) => !ctl.signal.aborted && setReads((r) => ({ ...r, [tab]: { error: describeError(e) } })),
    );
    return () => ctl.abort();
  }, [api, on, project.id, tab, round]);
  const { answer, error } = reads[tab] ?? {};
  // Until the service says it, the Project's address does. Without one, nothing shows that only GitLab has.
  const host = (answer ?? reads.assigned?.answer ?? reads.project?.answer)?.host;
  const gitlab = host ? host === 'gitlab' : !!project.web_url && !project.web_url.startsWith('https://github.com/');

  // What another sign-in to GitLab could read goes, and the list is read with the present one.
  const signIn = gitLabSignIn(settings);
  const [readWith, setReadWith] = useState(signIn);
  if (readWith !== signIn) {
    setReadWith(signIn);
    if (gitlab) {
      setReads({});
      setRound((n) => n + 1);
    }
  }

  const [query, setQuery] = useState('');
  const ref = on && gitlab && namesIssue(query.trim()) ? query.trim() : '';
  const found = useFoundIssue(project.id, ref, signIn);
  const foundIssue = found?.answer?.issue;
  const issues = answer?.issues ?? NO_ISSUES;
  const known = useMemo(() => {
    const all = new Map<string, OpenIssue>();
    for (const i of [...(reads.assigned?.answer?.issues ?? []), ...(reads.project?.answer?.issues ?? [])])
      if (!all.has(i.url)) all.set(i.url, i);
    if (foundIssue) all.set(foundIssue.url, foundIssue);
    return [...all.values()];
  }, [reads, foundIssue]);
  const threads = useMemo(() => issueThreads(sessions, project.id), [sessions, project.id]);

  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // An issue that got a Thread meanwhile, here or in another browser, is not started again.
  const chosen = known.filter((i) => ticked.has(i.url) && !threads.has(i.url));
  /** The owner's place, while UAM picked a worktree for each of several issues; null otherwise. */
  const [ownPlace, setOwnPlace] = useState<ThreadPlace | null>(null);
  const [failed, setFailed] = useState<IssueFailure[]>([]);
  // One that got a Thread since is no failure any more; one whose own Thread lacks its message still is.
  const failures = failed.filter((f) => f.started || !threads.has(f.url));
  const [starting, setStarting] = useState<{ at: number; of: number } | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Ticks `next`. Several issues in one checkout would mix their changes: the second tick picks a worktree for each, and one alone gets the owner's place back. */
  const tick = (next: ReadonlySet<string>) => {
    const own = place.mode === 'worktree' && !place.branch;
    if (chosen.length < 2 && next.size > 1 && !own && offers(project, 'worktree')) {
      setOwnPlace(place);
      setPlace(newWorktree(project));
    } else if (ownPlace && next.size < 2) {
      setPlace(ownPlace);
      setOwnPlace(null);
    }
    setTicked(next);
  };
  // Every ticked issue got its Thread elsewhere: nothing is ticked any more.
  if (ticked.size && !chosen.length && !starting) tick(new Set());
  // The issue that the field names is ticked for as long as the field names it, unless the owner ticked it before.
  const [named, setNamed] = useState({ url: '', ticked: false });
  const namedUrl = foundIssue && !threads.has(foundIssue.url) ? foundIssue.url : '';
  if (namedUrl !== named.url && !starting) {
    const next = new Set(chosen.map((i) => i.url));
    if (named.ticked) next.delete(named.url);
    const add = !!namedUrl && !next.has(namedUrl) && next.size < MAX_ISSUES;
    if (add) next.add(namedUrl);
    setNamed({ url: namedUrl, ticked: add });
    tick(next);
  }
  const toggle = (url: string, checked: boolean) => {
    const next = new Set(chosen.map((i) => i.url));
    if (checked) next.add(url);
    else next.delete(url);
    setFailed((f) => f.filter((x) => x.url !== url));
    tick(next);
  };

  /** Starts the ticked issues one after the other, each as an ordinary first message. True once every one started and its message is kept; the failed ones stay ticked. */
  const start = async (first: FirstMessage): Promise<boolean> => {
    const several = chosen.length > 1;
    const missed: IssueFailure[] = [];
    setFailed([]);
    for (const [i, issue] of chosen.entries()) {
      const { url } = issue;
      const name = issueName(issue);
      if (several) setStarting({ at: i + 1, of: chosen.length });
      try {
        const unsent = await onStart(first, { ...issue, stay: several });
        if (unsent) missed.push({ url, name, reason: unsent, started: true });
      } catch (e) {
        const notKept = e instanceof NotKept;
        missed.push({ url, name, reason: describeError(e), started: notKept, notKept });
      }
    }
    setStarting(null);
    if (!alive.current) {
      if (missed.length) onNotice(missed.map(issueFailureText).join(' '));
      return !missed.length;
    }
    setFailed(missed);
    const again = missed.filter((f) => !f.started);
    // One left to try again keeps the worktree it was to get.
    if (again.length) setTicked(new Set(again.map((f) => f.url)));
    else tick(new Set());
    return !again.length && !missed.some((f) => f.notKept);
  };

  const rows = ref ? (foundIssue ? [foundIssue] : NO_ISSUES) : findIssues(issues, query);
  return {
    shown: on && (!answer || !!answer.host),
    gitlab,
    tab,
    setTab,
    query,
    setQuery,
    /** The issue that the field names is on its way: a message sent now would go without it. */
    reading: !!ref && !found,
    loading: ref ? !found : !answer && !error,
    /** Why a list was not read; the reason of the one issue is `refused`. */
    error: ref ? undefined : error,
    refused: found?.error,
    /** What the page says of the issue that the field names. */
    foundNote: found?.answer?.not_mine
      ? `${/^http/i.test(ref) ? 'Found from the link. ' : ''}It is not assigned to you.`
      : '',
    retry: () => {
      setReads((r) => ({ ...r, [tab]: undefined }));
      setRound((n) => n + 1);
    },
    issues,
    rows,
    threads,
    chosen,
    toggle,
    start,
    failures,
    /** An issue that did not start is still ticked. */
    again: failures.some((f) => !f.started && chosen.some((i) => i.url === f.url)),
    starting,
    /** On GitLab, where the ticked issues are from, and the ones that the page does not show now. */
    from: issuesPlaceText(chosen, project.name),
    unseen: gitlab ? chosen.filter((i) => !rows.some((r) => r.url === i.url)).map(issueName) : [],
    waits: after ? '' : issuesWaitText(chosen.length, settings.thread_limit ?? 0, sessions),
    /** The owner picks the place: it stays as picked. */
    keepPlace: () => setOwnPlace(null),
  };
}

type Control = ReturnType<typeof useOpenIssues>;

/** Shown past this many issues: a shorter list is read at a glance. */
const SEARCH_FROM = 8;

const AGE = 'shrink-0 tabular-nums sm:w-20 sm:text-right';

/** A row of a list with more than one project names the issue's own: in a column, and on a phone below the title. */
function IssueRow({
  issue,
  thread,
  checked,
  disabled,
  onToggle,
}: Readonly<{
  issue: OpenIssue;
  /** The open Thread that has the issue. */
  thread?: SessionSummary;
  checked: boolean;
  disabled: boolean;
  onToggle: (checked: boolean) => void;
}>) {
  const actions = useTaskActions();
  const box = useId();
  const { project } = issue;
  const name = issueName(issue);
  const link = (text: string, className: string) => (
    <a
      href={issue.url}
      target="_blank"
      rel="noopener noreferrer"
      title="Open on the web"
      className={cn('relative items-center text-muted tabular-nums hover:underline', className)}
    >
      <span className="truncate">{text}</span>
    </a>
  );
  return (
    <RowGround as="li" off={disabled && !thread}>
      <div className="relative -mx-2.5 -my-1 flex min-h-8 min-w-0 items-center gap-2 px-2.5 text-ui pointer-coarse:min-h-11 max-sm:py-1.5">
        {thread ? (
          <span aria-hidden="true" className="size-4 shrink-0" />
        ) : (
          // Its box stands below the first letter of the heading.
          <Checkbox
            id={box}
            className="-mr-1 -ml-1.5"
            aria-label={`${project ?? ''}#${issue.number} ${issue.title}`}
            checked={checked}
            disabled={disabled}
            onCheckedChange={onToggle}
          />
        )}
        {project && (
          <span
            title={project}
            className={cn(
              'w-33 shrink-0 truncate text-caption max-sm:hidden',
              issue.other ? 'text-muted' : 'text-body',
            )}
          >
            {shortProject(project)}
          </span>
        )}
        {link(
          `#${issue.number}`,
          cn('inline-flex min-w-11 shrink-0 pointer-coarse:min-h-11', project && 'max-sm:hidden sm:min-w-12'),
        )}
        <span className="flex min-w-0 flex-1 items-center gap-3 max-sm:flex-col max-sm:items-start max-sm:gap-0">
          <span className="line-clamp-2 max-w-full min-w-0 [overflow-wrap:anywhere]" title={issue.title}>
            {thread ? (
              <span className="text-muted">{issue.title}</span>
            ) : (
              // Its area is the row, so a press anywhere on it ticks the issue; a link lies above it.
              <label
                htmlFor={box}
                className={cn(
                  "text-ink after:absolute after:inset-0 after:content-['']",
                  !disabled && 'after:cursor-pointer',
                )}
              >
                {issue.title}
              </label>
            )}
          </span>
          <span className="flex h-5 max-w-full min-w-0 shrink-0 items-center gap-1.5 text-caption text-muted sm:ml-auto sm:max-w-1/2 sm:gap-4">
            {project &&
              link(
                `${shortProject(project)}#${issue.number}`,
                // Its area for a finger goes down only: above it is the title, which ticks the issue.
                "inline-flex min-w-0 sm:hidden after:absolute after:inset-x-0 after:top-0 after:-bottom-3 after:content-['']",
              )}
            {!!issue.labels?.length && (
              <span className={cn('truncate', project && 'max-sm:hidden')}>{issue.labels.slice(0, 2).join(' · ')}</span>
            )}
            {(!!project || !!issue.labels?.length) && (
              <span aria-hidden="true" className="sm:hidden">
                ·
              </span>
            )}
            {thread ? (
              // In the age's place, so no row moves as its Thread starts.
              <Button
                variant="link"
                size="sm"
                className="shrink-0 sm:w-20 sm:justify-end"
                aria-label={`In a thread, open ${name}`}
                onClick={() => actions.select(thread.id)}
              >
                In a thread
              </Button>
            ) : (
              issue.updated_at && (
                <time dateTime={issue.updated_at} title={`Last activity ${dateTime(issue.updated_at)}`} className={AGE}>
                  {timeAgo(issue.updated_at)}
                </time>
              )
            )}
          </span>
        </span>
      </div>
    </RowGround>
  );
}

const TABS = [
  { value: 'assigned', label: 'Assigned to me' },
  { value: 'project', label: 'This project' },
];
const FIND_OR_PASTE = 'Find, or paste an issue link';

/** The head over the rows. On GitLab: which list, and the field that finds in it or takes the link of any issue there. */
function IssuesHead({ control }: Readonly<{ control: Control }>) {
  const { gitlab, issues, query, setQuery } = control;
  if (gitlab)
    return (
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
        <NdHeading level={2} size="s" id="open-issues" className="max-sm:sr-only">
          Issues
        </NdHeading>
        <Segmented
          wide="phone"
          aria-label="Which issues"
          value={control.tab}
          items={TABS}
          onValueChange={(v) => control.setTab(v as Tab)}
          className="max-sm:w-full"
        />
        <SearchInput
          label={FIND_OR_PASTE}
          placeholder={FIND_OR_PASTE}
          className="w-75 max-sm:w-full sm:ml-auto"
          disabled={!!control.starting}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
    );
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
      <NdHeading level={2} size="s" id="open-issues">
        Open issues
      </NdHeading>
      {issues.length > SEARCH_FROM && (
        <SearchInput
          label="Find an issue"
          placeholder="Find an issue"
          className="w-60 max-sm:w-full"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
    </div>
  );
}

/** What the page says in place of rows. */
function emptyText({ issues, query, gitlab, tab }: Control): string {
  if (issues.length) return `No issue matches “${query.trim()}”.`;
  return gitlab && tab === 'assigned' ? 'No open issue is assigned to you.' : 'No open issues.';
}

/** The open issues in the new thread page's empty area. */
export function OpenIssuesList({ control }: Readonly<{ control: Control }>) {
  const { rows, threads, chosen, error, refused, loading, reading, starting } = control;
  const full = chosen.length >= MAX_ISSUES;
  return (
    <section aria-labelledby="open-issues" aria-busy={loading || undefined} className="flex min-w-0 flex-col gap-2">
      <IssuesHead control={control} />
      {loading && (
        <Skeleton
          label={reading ? 'Reading the issue…' : 'Reading the open issues…'}
          rows={reading ? 1 : 5}
          className="gap-3"
        />
      )}
      {error && (
        <NdNote
          tone="warning"
          action={
            <Button size="sm" variant="secondary" onClick={control.retry}>
              Try again
            </Button>
          }
        >
          {error}
        </NdNote>
      )}
      {refused && <Note role="status">{refused}</Note>}
      {!loading && !error && !refused && !rows.length && <Note>{emptyText(control)}</Note>}
      {rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((issue) => {
            const checked = chosen.some((i) => i.url === issue.url);
            return (
              <IssueRow
                key={issue.url}
                issue={issue}
                thread={threads.get(issue.url)}
                checked={checked}
                disabled={!!starting || (full && !checked)}
                onToggle={(on) => control.toggle(issue.url, on)}
              />
            );
          })}
        </ul>
      )}
      {control.foundNote && <Note role="status">{control.foundNote}</Note>}
    </section>
  );
}

/** What the owner needs under the field while issues are ticked or starting. Its line is there at all times, so that no tick moves the list. */
export function OpenIssuesNotes({ control }: Readonly<{ control: Control }>) {
  const { chosen, failures, starting } = control;
  const words = starting
    ? `Starting ${starting.at} of ${starting.of}…`
    : [
        control.from,
        control.unseen.length > 0 && `Also ticked: ${control.unseen.join(', ')}.`,
        control.waits,
        chosen.length >= MAX_ISSUES && `At most ${MAX_ISSUES} at once.`,
      ]
        .filter(Boolean)
        .join(' ');
  return (
    <div className="min-h-6 pt-1">
      {!starting && failures.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1.5 text-caption text-error">
          <ul className="flex max-h-28 min-w-0 flex-1 basis-60 flex-col gap-0.5 overflow-y-auto [overflow-wrap:anywhere]">
            {failures.map((f) => (
              <li key={f.url}>{issueFailureText(f)}</li>
            ))}
          </ul>
          {control.again && (
            <Button type="submit" form={COMPOSER_FORM} size="sm" variant="secondary">
              Try again
            </Button>
          )}
        </div>
      )}
      {words && <Note role={starting ? 'status' : undefined}>{words}</Note>}
    </div>
  );
}
