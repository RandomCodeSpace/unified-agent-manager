import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CirclePause,
  CirclePlay,
  CircleSlash,
  CircleX,
  GitPullRequest,
  GitPullRequestDraft,
  Layers,
  RefreshCw,
  Search,
  type LucideIcon,
} from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useApi } from '../ApiContext';
import { describeError, type GitLabItemState, type GitLabPipelineState, type Item } from '../api';
import { cn } from '../lib/cn';
import {
  gitLabCommitUrl,
  gitLabTreeUrl,
  gitLabUrl,
  needsBody,
  refKey,
  refPlace,
  refText,
  turnGitLabRefs,
  type GitLabOrigin,
  type GitLabOwnPipeline,
  type GitLabRef,
} from '../lib/gitlabRefs';
import { Note, Skeleton, clockTime, dateTime, timeAgo } from './common/primitives';
import { useBodyRead } from './Details';
import { useTaskActions } from './taskActions';
import { Button, buttonVariants } from './ui/button';
import { Chip } from './ui/chip';
import { PanelSection } from './ui/panel';
import { Popover } from './ui/popover';
import { Tip } from './ui/tooltip';
import { uamText } from './ui/uam';
import { statusLabel } from '../lib/words';

// GitLab from the conversation (DESIGN.md outcome bar): each reply that ended a turn which touched
// GitLab items carries them in its outcome bar, one chip per item that opens it in GitLab. The Thread
// header's pipeline chip opens the branch's pipeline: its jobs, a failed job's log and Investigate.

export function statusTone(status: string) {
  if (status === 'failed') return 'error';
  if (status === 'success' || status === 'opened' || status === 'merged') return 'success';
  if (status === 'running') return 'activity';
  if (status === 'manual') return 'attention';
  if (['pending', 'waiting_for_resource', 'preparing', 'scheduled'].includes(status)) return 'warning';
  return 'muted';
}

/** What the Thread knows about its GitLab project. */
export interface GitLabItems {
  sessionId: string;
  origin: GitLabOrigin;
  own?: GitLabOwnPipeline;
  state: GitLabPipelineState;
  /** Takes the state a Refresh read. */
  update: (state: GitLabPipelineState) => void;
}

export const GitLabItemsContext = createContext<GitLabItems | null>(null);

/**
 * The Thread's GitLab project and pipeline state, read once per Thread, also while a turn runs (a Thread opened mid-turn
 * links GitLab at once), again when a turn ends, and again on each `gitlab` event (`version`), when the service read
 * another commit, pipeline or pipeline status; the read itself asks GitLab nothing. The setter takes a Refresh.
 */
export function useGitLabOrigin(
  sessionId: string,
  working: boolean,
  version = 0,
): [GitLabPipelineState | undefined, (value: GitLabPipelineState) => void] {
  const api = useApi();
  const [state, setState] = useState<{ id: string; value: GitLabPipelineState }>();
  const read = useRef('');
  useEffect(() => {
    // A turn starting reads nothing new: only a Thread not read yet, a turn's end, or a change the service saw.
    const key = `${sessionId}\n${version}`;
    if (working && read.current === key) return;
    const controller = new AbortController();
    api.gitlabPipeline(sessionId, controller.signal).then(
      (value) => {
        read.current = key;
        setState({ id: sessionId, value });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, sessionId, working, version]);
  const update = useCallback((value: GitLabPipelineState) => setState({ id: sessionId, value }), [sessionId]);
  return [state?.id === sessionId ? state.value : undefined, update];
}

/* ---------- glyphs and words ---------- */

const TONE_TEXT = {
  success: 'text-success',
  error: 'text-error',
  activity: 'text-activity',
  muted: 'text-muted',
  warning: 'text-warning',
  attention: 'text-attention',
} as const;
/** The state word's colour; the word itself carries the state. */
export const toneText = (status: string) => TONE_TEXT[statusTone(status)];

/** A pipeline's or a job's state as a shape of its own, so the glyph alone tells running from waiting from canceled; any other state is the dashed circle. */
const STATE_GLYPH: Record<string, LucideIcon> = {
  failed: CircleX,
  success: CircleCheck,
  running: CirclePlay,
  pending: CirclePause,
  waiting_for_resource: CirclePause,
  preparing: CirclePause,
  scheduled: CirclePause,
  manual: CirclePause,
  canceled: CircleSlash,
  canceling: CircleSlash,
  skipped: CircleSlash,
};

export function KindGlyph({
  r,
  state,
  draft,
  className,
}: Readonly<{ r: GitLabRef; state?: string; draft?: boolean; className?: string }>) {
  const c = cn('size-3.5 shrink-0', className);
  if (r.kind === 'pipeline' || r.kind === 'job') {
    const Glyph = STATE_GLYPH[state ?? ''] ?? CircleDashed;
    return <Glyph aria-hidden="true" className={cn(c, toneText(state ?? ''))} />;
  }
  if (r.kind === 'mr')
    return draft ? (
      <GitPullRequestDraft aria-hidden="true" className={cn(c, 'text-file-link')} />
    ) : (
      <GitPullRequest aria-hidden="true" className={cn(c, 'text-file-link')} />
    );
  if (r.kind === 'epic') return <Layers aria-hidden="true" className={cn(c, 'text-file-link')} />;
  return <CircleDot aria-hidden="true" className={cn(c, 'text-file-link')} />;
}

export const KIND_WORD: Record<string, string> = {
  mr: 'Merge request',
  issue: 'Issue',
  incident: 'Incident',
  task: 'Task',
  epic: 'Epic',
  pipeline: 'Pipeline',
  job: 'Job',
};

/** The item's name as the strip and the header write it. */
export function itemLabel(r: GitLabRef, long = false): string {
  if (r.kind === 'pipeline') return `Pipeline #${r.id}`;
  if (r.kind === 'job') return `Job #${r.id}`;
  return long ? `${KIND_WORD[r.kind] ?? 'Issue'} ${refText(r)}` : refText(r);
}

/**
 * What a tip on a link to a GitLab item says: its name, its state and its title. It asks GitLab when it opens, so only
 * for an item somebody points at (docs/guide/git-and-gitlab.md When UAM asks GitLab).
 */
export function GitLabItemTip({ item }: Readonly<{ item: GitLabRef }>) {
  const api = useApi();
  const gitlab = useContext(GitLabItemsContext);
  const sessionId = gitlab?.sessionId ?? '';
  const place = gitlab ? refPlace(item, gitlab.origin) : '';
  const { kind, id } = item;
  const [read, setRead] = useState<{ state?: GitLabItemState; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    api.gitlabItem(sessionId, kind, id, place, controller.signal).then(
      (state) => setRead({ state }),
      (e) => controller.signal.aborted || setRead({ error: describeError(e) }),
    );
    return () => controller.abort();
  }, [api, sessionId, kind, id, place]);
  const { state, error } = read;
  const word = state && statusLabel(state.draft && state.state === 'opened' ? 'draft' : state.state);
  return (
    <>
      <span className="block">
        {itemLabel(item, true)}
        {word && <span className="font-medium"> · {word}</span>}
      </span>
      <span className="line-clamp-3 text-on-primary/70">{error ?? (state ? state.title : 'Asking GitLab…')}</span>
    </>
  );
}

/* ---------- the whole calls a strip reads ---------- */

// The compact view holds a call's output back; a strip reads the whole call once (DESIGN.md
// Receipts reads test output the same way) and keeps it, so scrolling back does not read again.
const BODY_LIMIT = 300;
const callBodies = new Map<string, Item>();
const bodyReads = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function rememberBody(key: string, item: Item) {
  if (callBodies.size >= BODY_LIMIT) callBodies.delete(callBodies.keys().next().value!);
  const t = item.tool;
  callBodies.set(
    key,
    t
      ? { ...item, tool: { ...t, input: t.input?.slice(0, 64 << 10), output: (t.output ?? '').slice(0, 64 << 10) } }
      : item,
  );
  version++;
  listeners.forEach((listener) => listener());
}

/** Every GitLab item a turn's calls touched (`calls` are its candidates, `gitLabCandidates`), each call's whole body read once. */
export function useTurnGitLabRefs(calls: Item[]): GitLabRef[] {
  const gl = useContext(GitLabItemsContext);
  const read = useBodyRead();
  const seen = useSyncExternalStore(subscribe, () => version);
  const sessionId = gl?.sessionId ?? '';
  useEffect(() => {
    if (!sessionId || !read) return;
    for (const call of calls) {
      const key = `${sessionId}\n${call.id}\n${call.tool?.status}`;
      if (!needsBody(call) || callBodies.has(key) || bodyReads.has(key)) continue;
      bodyReads.add(key);
      read(call)
        .then(
          (whole) => rememberBody(key, whole),
          () => {},
        )
        .finally(() => bodyReads.delete(key));
    }
  }, [calls, read, sessionId]);
  const origin = gl?.origin;
  const own = gl?.own;
  return useMemo(() => {
    if (!origin) return [];
    void seen; // A body read since the last render changes what the calls show.
    return turnGitLabRefs(
      calls.map((call) => callBodies.get(`${sessionId}\n${call.id}\n${call.tool?.status}`) ?? call),
      origin,
      own,
    );
  }, [calls, origin, own, sessionId, seen]);
}

/** A GitLab item's chip: the reply's outcome bar and the Thread header's branch place. Its number is in proportional digits, whatever the row around it sets. */
export const CHIP_CLASS =
  'min-w-0 max-w-full shrink bg-raised px-2 font-medium normal-nums text-ink shadow-raised not-aria-disabled:hover:bg-fill-hover aria-expanded:bg-fill-strong [&_svg]:size-3';
/** In the outcome bar a chip is the caption row's 20px, pressed over 44px on a coarse pointer. */
const STRIP_CHIP = 'h-5 pointer-coarse:after:-inset-y-3';
/** How many of a turn's items show before "+N more". */
const STRIP_CAP = 6;

/** What the Thread's tracked pipeline says of an item: its own state, or one of its jobs'. */
function knownState(r: GitLabRef, state: GitLabPipelineState): string | undefined {
  if (r.kind === 'pipeline') return state.pipeline?.id === r.id ? state.pipeline.status : undefined;
  return r.kind === 'job' ? state.jobs?.find((job) => job.id === r.id)?.status : undefined;
}

/** Every GitLab item a turn touched, at its reply's end, each a link to it in GitLab; `items` are its candidates (`gitLabCandidates`). */
export function TurnStrip({ items: calls }: Readonly<{ items: Item[] }>) {
  const gl = useContext(GitLabItemsContext);
  const refs = useTurnGitLabRefs(calls);
  const [all, setAll] = useState(false);
  if (!gl || !refs.length) return null;
  // One more than the cap shows too: "+1 more" would take the room of the chip it hides.
  const capped = refs.length > STRIP_CAP + 1;
  return (
    <span
      role="group"
      aria-label="GitLab items in this turn"
      className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 font-sans"
    >
      {(capped && !all ? refs.slice(0, STRIP_CAP) : refs).map((r) => {
        const state = knownState(r, gl.state);
        return (
          <Tip key={refKey(r)} label={<GitLabItemTip item={r} />}>
            <a
              href={gitLabUrl(r, gl.origin)}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ size: 'xs' }), CHIP_CLASS, STRIP_CHIP, 'text-file-link')}
            >
              <KindGlyph r={r} state={state} className="size-3" />
              <span className="min-w-0 truncate text-file-link">{itemLabel(r)}</span>
              {state && <span className={toneText(state)}>{statusLabel(state)}</span>}
            </a>
          </Tip>
        );
      })}
      {capped && (
        <Button
          size="xs"
          aria-expanded={all}
          className={cn(STRIP_CHIP, 'px-1 font-normal text-muted')}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show fewer' : `+${refs.length - STRIP_CAP} more`}
        </Button>
      )}
    </span>
  );
}

/* ---------- the branch's pipeline ---------- */

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;
const LINK = 'text-file-link hover:underline';

/**
 * The service's notes on why a GitLab Thread has no pipeline to show that the owner can act on (gitLabSelection in
 * internal/web/gitlab_monitor.go). A Thread without GitLab and a branch with no commit yet get no note.
 */
const PIPELINE_NOTES = new Set([
  'Check out a branch to follow its pipelines.',
  'The tracked commit is no longer on the current branch.',
]);

/** The header's note when a GitLab Thread has no pipeline or merge request: it opens why. */
export function pipelineNote(state: GitLabPipelineState | null | undefined): string | undefined {
  const note = state?.supported && !state.pipeline && !state.merge_requests?.length ? state.message : undefined;
  return note && PIPELINE_NOTES.has(note) ? note : undefined;
}

/** Whether the branch has something of GitLab's to show: a merge request, a pipeline, or why there is none to follow. */
export const hasGitLab = (state: GitLabPipelineState | null | undefined): boolean =>
  !!(state?.merge_requests?.length || state?.pipeline || pipelineNote(state));

/** The `pipelineNote` as a row of the work column (`className`), which opens it in words. */
export function PipelineNote({ className }: Readonly<{ className?: string }>) {
  const note = pipelineNote(useContext(GitLabItemsContext)?.state);
  if (!note) return null;
  return (
    <Popover.Root>
      <Popover.Trigger render={<button id="branch-pipeline-note" type="button" className={className} />}>
        <KindGlyph r={{ kind: 'pipeline', id: 0 }} className="size-3.5" />
        <span className="min-w-0 flex-1 truncate text-body">No pipeline</span>
      </Popover.Trigger>
      <Popover.Content side="left" align="start" sideOffset={8} className="w-80 gap-2">
        <Popover.Title>No pipeline</Popover.Title>
        <Popover.Description>{note}</Popover.Description>
      </Popover.Content>
    </Popover.Root>
  );
}

export function PipelineView({ gl }: Readonly<{ gl: GitLabItems }>) {
  const api = useApi();
  const tasks = useTaskActions();
  const { state, sessionId, origin, update } = gl;
  // The page hears of changes only, so what the service checked since is read as this opens. It asks GitLab nothing.
  useEffect(() => {
    const controller = new AbortController();
    api.gitlabPipeline(sessionId, controller.signal).then(update, () => {});
    return () => controller.abort();
  }, [api, sessionId, update]);
  const p = state.pipeline!;
  const commit = state.commit;
  // Failed jobs first, as the pipeline tool does. Failures that fail the pipeline come before allowed failures, and a stable sort keeps GitLab's order in each group.
  const rank = (job: { status: string; allow_failure: boolean }) =>
    job.status !== 'failed' ? 2 : job.allow_failure ? 1 : 0;
  const jobs = [...(state.jobs ?? [])].sort((a, b) => rank(a) - rank(b));
  const failed = jobs.filter((job) => job.status === 'failed' && !job.allow_failure).length;
  const [logId, setLogId] = useState<number>();
  const shown = jobs.find((job) => job.id === logId);
  const [busy, setBusy] = useState<'refresh' | 'investigate'>();
  const [error, setError] = useState<string>();
  const act = async (what: 'refresh' | 'investigate', run: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError(undefined);
    try {
      await run();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(undefined);
    }
  };
  const investigation =
    state.investigation_task_id && state.investigation_task_id !== sessionId ? state.investigation_task_id : undefined;
  // Why a failed pipeline offers no Investigate (and, with no commit, no job log): the service's reason, else what the state itself shows.
  const why =
    state.reason ||
    (!commit
      ? 'No commit is tracked for this pipeline, so job logs and Investigate are unavailable.'
      : state.auto_investigate
        ? 'UAM investigates this failure by itself; its thread opens from here once it starts.'
        : '');
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <KindGlyph r={{ kind: 'pipeline', id: p.id }} state={p.status} />
        <a
          href={p.web_url}
          {...external}
          className="min-w-0 truncate text-ui font-medium text-file-link hover:underline"
        >
          Pipeline #{p.id}
        </a>
        <Chip className={cn('px-0 font-medium', toneText(p.status))}>{statusLabel(p.status)}</Chip>
        <span className="flex-1" />
        <Button
          size="icon"
          aria-label="Refresh pipeline"
          className="text-muted"
          loading={busy === 'refresh'}
          onClick={() =>
            void act('refresh', async () => {
              const next = await api.refreshGitlabPipeline(sessionId);
              if (next.error && !next.pipeline) {
                setError(`Showing the previous pipeline. ${next.error}`);
                return;
              }
              update(next);
            })
          }
        >
          <RefreshCw />
        </Button>
      </div>
      {commit && (
        <p className="text-caption text-muted [overflow-wrap:anywhere]">
          {commit.source === 'head' ? 'Latest commit on ' : uamText(`UAM commit by ${commit.task_name} on `)}
          <a href={gitLabTreeUrl(origin, commit.branch)} {...external} className={cn(LINK, 'font-mono')}>
            {commit.branch}
          </a>
          {' · '}
          <a href={gitLabCommitUrl(origin, commit.sha)} {...external} className={cn(LINK, 'font-mono')}>
            {commit.sha.slice(0, 8)}
          </a>
        </p>
      )}
      {state.checked_at && (
        <p className="text-caption text-muted">
          Checked{' '}
          <time dateTime={state.checked_at} title={dateTime(state.checked_at)}>
            {timeAgo(state.checked_at)}
          </time>
          {state.waits_until && ` · waits until ${clockTime(state.waits_until)}`}
        </p>
      )}
      {investigation ? (
        <div>
          <Button size="sm" variant="secondary" onClick={() => tasks.select(investigation)}>
            Open investigation
          </Button>
        </div>
      ) : (
        p.status === 'failed' &&
        (commit && state.can_investigate && !state.auto_investigate ? (
          <div>
            <Button
              size="sm"
              variant="primary"
              loading={busy === 'investigate'}
              onClick={() =>
                void act('investigate', async () =>
                  tasks.select((await api.investigateGitlabPipeline(sessionId, commit.sha, p.id)).task_id),
                )
              }
            >
              <Search />
              Investigate
            </Button>
          </div>
        ) : (
          why && <Note>{why}</Note>
        ))
      )}
      {state.message && <Note>{state.message}</Note>}
      {state.error && (
        <Note tone="error" role="alert">
          {state.error}
        </Note>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <PanelSection label="Jobs" meta={`${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} · ${failed} failed`}>
        {jobs.length ? (
          <ul className="-mr-1 flex max-h-64 flex-col overflow-y-auto pr-1">
            {jobs.map((job) => (
              <li key={job.id} className="flex min-w-0 shrink-0 items-start gap-2 py-1 text-ui">
                <KindGlyph r={{ kind: 'job', id: job.id }} state={job.status} className="mt-0.5" />
                {/* Two lines: the name, cut when long; then the stage, the state and why it failed, wrapping as text. */}
                <div className="min-w-0 flex-1">
                  <a
                    href={job.web_url}
                    {...external}
                    title={job.name}
                    className="block truncate font-mono text-code-sm text-ink hover:underline"
                  >
                    {job.name}
                  </a>
                  <p className="text-caption text-muted [overflow-wrap:anywhere]">
                    {job.stage}
                    {' · '}
                    <span className={toneText(job.status)}>
                      {statusLabel(job.status).toLowerCase()}
                      {job.allow_failure && job.status === 'failed' && ' · allowed'}
                    </span>
                    {job.failure_kind && (
                      <>
                        {' · '}
                        <span>
                          {job.failure_detail ? `${job.failure_kind} · ${job.failure_detail}` : job.failure_kind}
                        </span>
                      </>
                    )}
                  </p>
                </div>
                {job.status === 'failed' && commit && (
                  <Button
                    size="xs"
                    aria-pressed={logId === job.id}
                    aria-label={`${job.name} log`}
                    onClick={() => setLogId(logId === job.id ? undefined : job.id)}
                  >
                    Log
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Note>No jobs were returned for this pipeline.</Note>
        )}
      </PanelSection>
      {shown && commit && (
        <JobLog key={shown.id} sessionId={sessionId} sha={commit.sha} pipelineId={p.id} job={shown} />
      )}
    </>
  );
}

/** Error lines of a job log, picked out without colour alone: they also read as errors. */
const ERROR_LINE = /\berror\b|\bfailed\b|^\s*(?:--- )?FAIL\b|\.go:\d+:\d+:|\bpanic:/i;
/** The timestamp and stream mark a runner may put before each log line ("2026-12-15T04:37:35.635651Z 01O "). */
const RUNNER_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z [0-9a-f]{2}[OE][+ ]?/;
const LOG_LINES = 60;

function JobLog({
  sessionId,
  sha,
  pipelineId,
  job,
}: Readonly<{
  sessionId: string;
  sha: string;
  pipelineId: number;
  job: NonNullable<GitLabPipelineState['jobs']>[number];
}>) {
  const api = useApi();
  const [trace, setTrace] = useState<{ text?: string; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    api.gitlabJobTrace(sessionId, job.id, sha, pipelineId, controller.signal).then(
      (value) => setTrace({ text: value.text }),
      (e: unknown) => {
        if (!controller.signal.aborted) setTrace({ error: describeError(e) });
      },
    );
    return () => controller.abort();
  }, [api, sessionId, job.id, sha, pipelineId]);
  // Each line as the job printed it.
  const lines = (trace?.text ?? '')
    .replace(/\n$/, '')
    .split('\n')
    .slice(-LOG_LINES)
    .map((line) => line.replace(RUNNER_STAMP, ''));
  // The failure is at the end: the log opens there.
  const box = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.scrollTop = box.current.scrollHeight;
    // Below a long job list the log may open out of sight.
    box.current.scrollIntoView?.({ block: 'nearest' });
  }, [trace?.text]);
  return (
    // A long job name truncates in the head instead of pushing it out of the popover; the line count keeps its room.
    <PanelSection
      label={`${job.name} log`}
      meta={trace?.text && `last ${lines.length} lines`}
      className="[&_h3]:min-w-0 [&_h3]:shrink [&_h3]:truncate [&_h3+span]:shrink-0"
    >
      {trace?.error ? (
        <Note tone="error" role="alert">
          {trace.error}
        </Note>
      ) : !trace ? (
        <Skeleton label={`Loading the ${job.name} log…`} rows={3} />
      ) : !trace.text ? (
        <Note>No log is available for this job yet.</Note>
      ) : (
        <pre
          ref={box}
          aria-label={`${job.name} log`}
          className="max-h-72 overflow-auto rounded-md bg-sunken px-3 py-2 font-mono text-code-sm leading-5 text-body"
        >
          {lines.map((line, i) => (
            <div
              key={i}
              className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]', ERROR_LINE.test(line) && 'text-error')}
            >
              {line || ' '}
            </div>
          ))}
        </pre>
      )}
    </PanelSection>
  );
}
