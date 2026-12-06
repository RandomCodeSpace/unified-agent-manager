import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  GitPullRequest,
  GitPullRequestDraft,
  Layers,
  RefreshCw,
  Search,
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
import { describeError, type GitLabPipelineState, type Item } from '../api';
import { cn } from '../lib/cn';
import {
  gitLabCommitUrl,
  gitLabTreeUrl,
  gitLabUrl,
  needsBody,
  refKey,
  refText,
  turnGitLabRefs,
  type GitLabOrigin,
  type GitLabOwnPipeline,
  type GitLabRef,
} from '../lib/gitlabRefs';
import { Note, Skeleton } from './common/primitives';
import { useBodyRead } from './Details';
import { useTaskActions } from './taskActions';
import type { Block, BlockTone } from './ui/blocks';
import { Button, buttonVariants } from './ui/button';
import { Chip, type ChipProps } from './ui/chip';
import { PanelSection } from './ui/panel';
import { Popover } from './ui/popover';

// GitLab from the conversation (DESIGN.md outcome bar): each reply that ended a turn which touched
// GitLab items carries them in its outcome bar, one chip per item that opens it in GitLab. The Thread
// header's pipeline chip opens the branch's pipeline: its jobs, a failed job's log and Investigate.

export function statusTone(status: string): ChipProps['tone'] {
  if (status === 'failed') return 'error';
  if (status === 'success' || status === 'opened') return 'success';
  if (status === 'merged') return 'accent';
  if (status === 'running' || status === 'pending') return 'accent';
  return 'muted';
}

export function statusLabel(status: string) {
  if (status === 'opened') return 'Open';
  const label = status.replaceAll('_', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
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
 * links GitLab at once), and again when a turn ends; the service reads no GitLab data for it. The setter takes a Refresh.
 */
export function useGitLabOrigin(
  sessionId: string,
  working: boolean,
): [GitLabPipelineState | undefined, (value: GitLabPipelineState) => void] {
  const api = useApi();
  const [state, setState] = useState<{ id: string; value: GitLabPipelineState }>();
  const read = useRef('');
  useEffect(() => {
    // A turn starting reads nothing new: only a Thread not read yet, or a turn's end.
    if (working && read.current === sessionId) return;
    const controller = new AbortController();
    api.gitlabPipeline(sessionId, controller.signal).then(
      (value) => {
        read.current = sessionId;
        setState({ id: sessionId, value });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, sessionId, working]);
  const update = useCallback((value: GitLabPipelineState) => setState({ id: sessionId, value }), [sessionId]);
  return [state?.id === sessionId ? state.value : undefined, update];
}

/* ---------- glyphs and words ---------- */

const TONE_TEXT = {
  success: 'text-success',
  error: 'text-error',
  accent: 'text-accent',
  muted: 'text-muted',
  warning: 'text-warning',
  attention: 'text-attention',
} as const;
/** The state word's colour; the word itself carries the state. */
export const toneText = (status: string) => TONE_TEXT[statusTone(status) ?? 'muted'];

export function KindGlyph({
  r,
  state,
  draft,
  className,
}: Readonly<{ r: GitLabRef; state?: string; draft?: boolean; className?: string }>) {
  const c = cn('size-3.5 shrink-0', className);
  if (r.kind === 'pipeline' || r.kind === 'job') {
    if (state === 'failed') return <CircleX aria-hidden="true" className={cn(c, 'text-error')} />;
    if (state === 'success') return <CircleCheck aria-hidden="true" className={cn(c, 'text-success')} />;
    return <CircleDashed aria-hidden="true" className={cn(c, 'text-muted')} />;
  }
  if (r.kind === 'mr')
    return draft ? (
      <GitPullRequestDraft aria-hidden="true" className={cn(c, 'text-muted')} />
    ) : (
      <GitPullRequest aria-hidden="true" className={cn(c, 'text-muted')} />
    );
  if (r.kind === 'epic') return <Layers aria-hidden="true" className={cn(c, 'text-muted')} />;
  return <CircleDot aria-hidden="true" className={cn(c, 'text-muted')} />;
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

const BLOCK_TONE: Record<NonNullable<ChipProps['tone']>, BlockTone> = {
  success: 'success',
  error: 'error',
  accent: 'accent',
  warning: 'warning',
  attention: 'warning',
  muted: 'none',
};
export const blockTone = (status: string): BlockTone => BLOCK_TONE[statusTone(status) ?? 'muted'];

/** A merge request's state as a block: its state word, "draft" for an open draft. */
export function stateBlocks(mr: Readonly<{ state: string; draft?: boolean }>): Block[] {
  const word = mr.draft && mr.state === 'opened' ? 'draft' : statusLabel(mr.state).toLowerCase();
  return [{ key: 'state', tone: blockTone(mr.draft ? 'draft' : mr.state), label: word, title: word }];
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

/** A GitLab item's chip: the reply's outcome bar and the Thread header's branch place. */
export const CHIP_CLASS =
  'min-w-0 max-w-full shrink bg-raised pr-0.5 pl-2 font-normal text-ink shadow-raised not-aria-disabled:hover:bg-fill-hover aria-expanded:bg-fill-strong [&_svg]:size-3';

/** Every GitLab item a turn touched, at its reply's end, each a link to it in GitLab; `items` are its candidates (`gitLabCandidates`). */
export function TurnStrip({ items: calls }: Readonly<{ items: Item[] }>) {
  const gl = useContext(GitLabItemsContext);
  const refs = useTurnGitLabRefs(calls);
  if (!gl || !refs.length) return null;
  return (
    <span
      role="group"
      aria-label="GitLab items in this turn"
      className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 font-sans"
    >
      {refs.map((r) => (
        <a
          key={refKey(r)}
          href={gitLabUrl(r, gl.origin)}
          target="_blank"
          rel="noopener noreferrer"
          title={itemLabel(r, true)}
          className={cn(buttonVariants({ size: 'xs' }), CHIP_CLASS)}
        >
          <KindGlyph r={r} className="size-3" />
          <span className={cn('min-w-0 truncate font-semibold', r.kind === 'job' && 'font-mono font-medium')}>
            {itemLabel(r)}
          </span>
        </a>
      ))}
    </span>
  );
}

/* ---------- the branch's pipeline ---------- */

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;
const LINK = 'text-link hover:underline';

/** The header's pipeline chip: it opens the pipeline's jobs, a failed job's log, Refresh and Investigate. */
export function PipelineChip({ compact }: Readonly<{ compact: boolean }>) {
  const gl = useContext(GitLabItemsContext);
  const p = gl?.state.pipeline;
  if (!gl || !p) return null;
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button
            id="branch-pipeline"
            size="xs"
            aria-label={`Pipeline #${p.id}: ${statusLabel(p.status).toLowerCase()}`}
            className={cn(CHIP_CLASS, 'shrink-0', compact && 'pr-0')}
          />
        }
      >
        <KindGlyph r={{ kind: 'pipeline', id: p.id }} state={p.status} className="size-3" />
        {!compact && <span className="pr-1 font-semibold">#{p.id}</span>}
      </Popover.Trigger>
      <Popover.Content
        aria-label={`Pipeline #${p.id}`}
        side="bottom"
        align="end"
        sideOffset={4}
        className="w-md gap-3 p-3"
      >
        <PipelineView gl={gl} />
      </Popover.Content>
    </Popover.Root>
  );
}

function PipelineView({ gl }: Readonly<{ gl: GitLabItems }>) {
  const api = useApi();
  const tasks = useTaskActions();
  const { state, sessionId, origin } = gl;
  const p = state.pipeline!;
  const commit = state.commit;
  const jobs = state.jobs ?? [];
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
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <KindGlyph r={{ kind: 'pipeline', id: p.id }} state={p.status} />
        <a href={p.web_url} {...external} className="min-w-0 truncate text-ui font-medium text-ink hover:underline">
          Pipeline #{p.id}
        </a>
        <Chip tone={statusTone(p.status)} className="px-0 font-medium">
          {statusLabel(p.status)}
        </Chip>
        <span className="flex-1" />
        <Button
          size="icon"
          aria-label="Refresh pipeline"
          className="text-muted"
          loading={busy === 'refresh'}
          onClick={() => void act('refresh', async () => gl.update(await api.refreshGitlabPipeline(sessionId)))}
        >
          <RefreshCw />
        </Button>
      </div>
      {commit && (
        <p className="text-caption text-muted [overflow-wrap:anywhere]">
          {commit.source === 'head' ? 'Latest commit on ' : `UAM commit by ${commit.task_name} on `}
          <a href={gitLabTreeUrl(origin, commit.branch)} {...external} className={cn(LINK, 'font-mono')}>
            {commit.branch}
          </a>
          {' · '}
          <a href={gitLabCommitUrl(origin, commit.sha)} {...external} className={cn(LINK, 'font-mono')}>
            {commit.sha.slice(0, 8)}
          </a>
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
          state.reason && <Note>{state.reason}</Note>
        ))
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <PanelSection label="Jobs" meta={`${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} · ${failed} failed`}>
        {jobs.length ? (
          <ul className="flex flex-col">
            {jobs.map((job) => (
              <li key={job.id} className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-ui">
                <KindGlyph r={{ kind: 'job', id: job.id }} state={job.status} />
                <a
                  href={job.web_url}
                  {...external}
                  className="min-w-0 truncate font-mono text-code-sm text-ink hover:underline"
                >
                  {job.name}
                </a>
                <span className="text-caption text-muted">{job.stage}</span>
                <span className={cn('text-caption', toneText(job.status))}>
                  {statusLabel(job.status).toLowerCase()}
                  {job.allow_failure && job.status === 'failed' && ' · allowed'}
                </span>
                {job.failure_kind && (
                  <Chip fill="well">
                    {job.failure_detail ? `${job.failure_kind} · ${job.failure_detail}` : job.failure_kind}
                  </Chip>
                )}
                <span className="flex-1" />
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
const ERROR_LINE = /\berror\b|\bfailed\b|^FAIL|\.go:\d+:\d+:|\bpanic:/i;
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
  const lines = (trace?.text ?? '').replace(/\n$/, '').split('\n').slice(-LOG_LINES);
  // The failure is at the end: the log opens there.
  const box = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [trace?.text]);
  return (
    <PanelSection label={`${job.name} log`} meta={trace?.text && `last ${lines.length} lines`}>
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
