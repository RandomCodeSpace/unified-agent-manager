import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  offers,
  type OpenIssue,
  type OpenIssues as Answer,
  type Project,
  type SessionSummary,
  type ThreadPlace,
} from '../api';
import { cn } from '../lib/cn';
import { newWorktree } from '../lib/places';
import {
  findIssues,
  issueFailureText,
  issuesWaitText,
  issueThreads,
  MAX_ISSUES,
  type IssueFailure,
} from '../lib/issues';
import { COMPOSER_FORM, type FirstMessage } from './composer/shared';
import { dateTime, Note, Skeleton, timeAgo, useSettings } from './common';
import { TaskList, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';

/** Starts a new Thread from issue `number`; `stay` leaves the page as it is. Resolves with why its first message was not sent, '' once it was; throws when no Thread was made. */
export type StartIssue = (first: FirstMessage, issue: { number: number; stay: boolean }) => Promise<string>;

/**
 * The new thread page's open issues (Settings: Open issues on the new thread page): read once when the page opens, then
 * ticked and started from the composer. `shown` is false with the switch off or without a GitHub or GitLab remote.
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
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{ round: number; answer?: Answer; error?: string }>();
  useEffect(() => {
    if (!on) return;
    const ctl = new AbortController();
    api.openIssues(project.id, ctl.signal).then(
      (answer) => setRead({ round, answer }),
      (e) => !ctl.signal.aborted && setRead({ round, error: describeError(e) }),
    );
    return () => ctl.abort();
  }, [api, on, project.id, round]);
  const { answer, error } = (read?.round === round && read) || {};
  const issues = useMemo(() => answer?.issues ?? [], [answer]);
  const threads = useMemo(() => issueThreads(sessions, project.id), [sessions, project.id]);

  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  // An issue that got a Thread meanwhile, here or in another browser, is not started again.
  const chosen = issues.filter((i) => ticked.has(i.number) && !threads.has(i.url));
  /** The owner's place, while UAM picked a worktree for each of several issues; null otherwise. */
  const [ownPlace, setOwnPlace] = useState<ThreadPlace | null>(null);
  const [failed, setFailed] = useState<IssueFailure[]>([]);
  // One that got a Thread since is no failure any more; one whose own Thread lacks its message still is.
  const failures = failed.filter((f) => f.started || !issues.some((i) => i.number === f.number && threads.has(i.url)));
  const [starting, setStarting] = useState<{ at: number; of: number } | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Ticks `next`. Several issues in one checkout would mix their changes: the second tick picks a worktree for each, and one alone gets the owner's place back. */
  const tick = (next: ReadonlySet<number>) => {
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
  const toggle = (number: number, checked: boolean) => {
    const next = new Set(chosen.map((i) => i.number));
    if (checked) next.add(number);
    else next.delete(number);
    setFailed((f) => f.filter((x) => x.number !== number));
    tick(next);
  };

  /** Starts the ticked issues one after the other, each as an ordinary first message. True once every one started; the failed ones stay ticked. */
  const start = async (first: FirstMessage): Promise<boolean> => {
    const several = chosen.length > 1;
    const missed: IssueFailure[] = [];
    setFailed([]);
    for (const [i, { number }] of chosen.entries()) {
      if (several) setStarting({ at: i + 1, of: chosen.length });
      try {
        const unsent = await onStart(first, { number, stay: several });
        if (unsent) missed.push({ number, reason: unsent, started: true });
      } catch (e) {
        missed.push({ number, reason: describeError(e) });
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
    if (again.length) setTicked(new Set(again.map((f) => f.number)));
    else tick(new Set());
    return !again.length;
  };

  return {
    shown: on && (!answer || !!answer.host),
    loading: !answer && !error,
    error,
    retry: () => setRound((n) => n + 1),
    issues,
    threads,
    chosen,
    toggle,
    start,
    failures,
    /** An issue that did not start is still ticked. */
    again: failures.some((f) => !f.started && chosen.some((i) => i.number === f.number)),
    starting,
    /** UAM picked the worktree each of several issues gets. */
    worktreeEach: !!ownPlace && chosen.length > 1,
    waits: after ? '' : issuesWaitText(chosen.length, settings.thread_limit ?? 0, sessions),
    /** The owner picks the place: it stays as picked. */
    keepPlace: () => setOwnPlace(null),
  };
}

type Control = ReturnType<typeof useOpenIssues>;

/** Shown past this many issues: a shorter list is read at a glance. */
const SEARCH_FROM = 8;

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
  const Box = thread ? 'div' : 'label';
  return (
    <li>
      <Box
        className={cn(
          'flex min-h-8 min-w-0 items-center gap-2 rounded-md px-2 text-ui pointer-coarse:min-h-11 max-sm:py-1.5',
          !thread && !disabled && 'cursor-pointer hover:bg-fill-hover',
        )}
      >
        {thread ? (
          <span aria-hidden="true" className="size-4 shrink-0" />
        ) : (
          <Checkbox
            aria-label={`#${issue.number} ${issue.title}`}
            checked={checked}
            disabled={disabled}
            onCheckedChange={onToggle}
          />
        )}
        <a
          href={issue.url}
          target="_blank"
          rel="noopener noreferrer"
          title="Open on the web"
          className="inline-flex min-w-11 shrink-0 items-center text-muted tabular-nums hover:underline pointer-coarse:min-h-11"
        >
          #{issue.number}
        </a>
        <span className="flex min-w-0 flex-1 items-center gap-3 max-sm:flex-col max-sm:items-start max-sm:gap-0">
          <span className={cn('max-w-full min-w-0 truncate', thread ? 'text-muted' : 'text-ink')} title={issue.title}>
            {issue.title}
          </span>
          <span className="flex h-5 max-w-full min-w-0 shrink-0 items-center sm:max-w-1/2 gap-1.5 text-caption text-muted sm:ml-auto">
            {!!issue.labels?.length && <span className="truncate">{issue.labels.slice(0, 2).join(' · ')}</span>}
            {!!issue.labels?.length && (
              <span aria-hidden="true" className="sm:hidden">
                ·
              </span>
            )}
            {thread ? (
              // In the age's place, so no row moves as its Thread starts.
              <Button
                variant="link"
                className="shrink-0 sm:w-20 sm:justify-end"
                aria-label={`In a thread, open #${issue.number}`}
                onClick={() => actions.select(thread.id)}
              >
                In a thread
              </Button>
            ) : (
              issue.updated_at && (
                <time
                  dateTime={issue.updated_at}
                  title={`Last activity ${dateTime(issue.updated_at)}`}
                  className="shrink-0 tabular-nums sm:w-20 sm:text-right"
                >
                  {timeAgo(issue.updated_at)}
                </time>
              )
            )}
          </span>
        </span>
      </Box>
    </li>
  );
}

/** The open issues of the Project's repository in the new thread page's empty area. */
export function OpenIssuesList({ control }: Readonly<{ control: Control }>) {
  const { issues, threads, chosen, error, loading, starting } = control;
  const [query, setQuery] = useState('');
  const found = findIssues(issues, query);
  const full = chosen.length >= MAX_ISSUES;
  return (
    <section aria-labelledby="open-issues" aria-busy={loading || undefined} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2 px-2">
        <h2 id="open-issues" className="text-title text-ink">
          Open issues
        </h2>
        {issues.length > SEARCH_FROM && (
          <Input
            type="search"
            aria-label="Find an issue"
            placeholder="Find an issue"
            className="w-60 max-sm:w-full"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>
      {loading && <Skeleton label="Reading the open issues…" rows={5} className="px-2" />}
      {error && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-ui text-muted">
          <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
          <Button size="sm" variant="secondary" onClick={control.retry}>
            Try again
          </Button>
        </p>
      )}
      {!loading && !error && !found.length && (
        <Note className="px-2">{issues.length ? `No issue matches “${query.trim()}”.` : 'No open issues.'}</Note>
      )}
      {found.length > 0 && (
        <ul className="flex flex-col">
          {found.map((issue) => {
            const checked = chosen.includes(issue);
            return (
              <IssueRow
                key={issue.number}
                issue={issue}
                thread={threads.get(issue.url)}
                checked={checked}
                disabled={!!starting || (full && !checked)}
                onToggle={(on) => control.toggle(issue.number, on)}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** What the owner needs beside the composer while issues are ticked or starting: always in view, whatever the list's scroll. */
export function OpenIssuesNotes({ control }: Readonly<{ control: Control }>) {
  const { chosen, failures, starting } = control;
  const lines = [
    control.worktreeEach && 'Each thread gets its own worktree.',
    control.waits,
    chosen.length >= MAX_ISSUES && `At most ${MAX_ISSUES} at once.`,
  ].filter(Boolean);
  if (starting)
    return (
      <Note role="status" className="px-2 pb-1.5">
        Starting {starting.at} of {starting.of}…
      </Note>
    );
  return (
    <>
      {failures.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pb-1.5 text-caption text-error">
          <ul className="flex max-h-28 min-w-0 flex-1 basis-60 flex-col gap-0.5 overflow-y-auto [overflow-wrap:anywhere]">
            {failures.map((f) => (
              <li key={f.number}>{issueFailureText(f)}</li>
            ))}
          </ul>
          {control.again && (
            <Button type="submit" form={COMPOSER_FORM} size="sm" variant="secondary">
              Try again
            </Button>
          )}
        </div>
      )}
      {lines.length > 0 && <Note className="px-2 pb-1.5">{lines.join(' ')}</Note>}
    </>
  );
}
