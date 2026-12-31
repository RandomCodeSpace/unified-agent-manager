// The branch's pipeline in the work column: a row that opens in its place, with the job that failed first, its log, and
// Investigate. Without a pipeline, one line says for which repository and branch, and why.

import { ButtonLink, CodeBlock, Link, List, ListItem, Row, Text } from '@nodaic/ui';
import { RefreshCw } from 'lucide-react';
import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { describeError, type GitLabPipelineState } from '../../api';
import { useApi } from '../../ApiContext';
import { clockTime, dateTime } from '../../lib/clock';
import { gitLabCommitUrl, gitLabTreeUrl } from '../../lib/gitlabRefs';
import { plural } from '../../lib/plural';
import { statusLabel } from '../../lib/words';
import { Note, Skeleton, relTime, timeAgo } from '../common/primitives';
import { useDisclosure } from '../Details';
import { GitLabItemsContext, KindGlyph, pipelineNote, toneText, type GitLabItems } from '../GitLabStrip';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { uamText } from '../ui/uam';
import { RIGHT, ROW } from './parts';

type Job = NonNullable<GitLabPipelineState['jobs']>[number];

const external = { target: '_blank' } as const;

/** Why the branch has no pipeline to follow, as one line. */
export function NoPipeline() {
  const gl = useContext(GitLabItemsContext);
  const note = pipelineNote(gl?.state);
  if (!gl || !note) return null;
  return (
    <Row
      size="small"
      className={ROW}
      mark={<KindGlyph r={{ kind: 'pipeline', id: 0 }} />}
      wrap="all"
      detail={
        <>
          <span className="block">{gl.branch ? `${gl.origin.path}, ${gl.branch}` : gl.origin.path}</span>
          {note}
        </>
      }
    >
      No pipeline{' '}
    </Row>
  );
}

/** A failure that the pipeline permits does not count. */
const breaks = (job: Job) => job.status === 'failed' && !job.allow_failure;

const ENDED = new Set(['success', 'failed', 'canceled', 'skipped']);

/** The job that failed first, then the failures that the pipeline permits, the jobs that did not end, and the others. */
function rank(job: Job) {
  if (job.status === 'failed') return job.allow_failure ? 1 : 0;
  return ENDED.has(job.status) ? 3 : 2;
}

/** The state of the pipeline in words: how many jobs failed, and its own state if that is not "failed". */
function stateWords({ pipeline, jobs = [] }: GitLabPipelineState) {
  const { status } = pipeline!;
  const failed = jobs.filter(breaks).length;
  const own = status === 'success' ? 'Passed' : statusLabel(status);
  if (!failed) return own;
  const count = `${failed} of ${plural(jobs.length, 'job')} failed`;
  return status === 'failed' ? count : `${own}, ${count}`;
}

export function PipelineRow({ gl }: Readonly<{ gl: GitLabItems }>) {
  // It stays open when a refresh brings the next pipeline.
  const [open, setOpen] = useDisclosure(`work:pipeline:${gl.sessionId}`);
  const p = gl.state.pipeline!;
  return (
    <Row
      size="small"
      className={ROW}
      mark={<KindGlyph r={{ kind: 'pipeline', id: p.id }} state={p.status} />}
      detail={<span className={toneText(p.status)}>{stateWords(gl.state)}</span>}
      end={
        p.updated_at && (
          <time dateTime={p.updated_at} title={dateTime(p.updated_at)} className={RIGHT}>
            {relTime(p.updated_at)}
          </time>
        )
      }
      foldPlace="none"
      expanded={open}
      onExpandedChange={setOpen}
      contentOf={() => <PipelineContent gl={gl} />}
    >
      Pipeline #{p.id}{' '}
    </Row>
  );
}

/** How many jobs show before the others are asked for. */
const JOBS = 6;

function PipelineContent({ gl }: Readonly<{ gl: GitLabItems }>) {
  const api = useApi();
  const tasks = useTaskActions();
  const { state, sessionId, update } = gl;
  // The page hears of changes only, so what the service checked since is read as this opens. It asks GitLab nothing.
  useEffect(() => {
    const controller = new AbortController();
    api.gitlabPipeline(sessionId, controller.signal).then(update, () => {});
    return () => controller.abort();
  }, [api, sessionId, update]);
  const p = state.pipeline!;
  const commit = state.commit;
  // A stable sort keeps the order of GitLab in each group.
  const jobs = [...(state.jobs ?? [])].sort((a, b) => rank(a) - rank(b));
  const [all, setAll] = useState(false);
  // "1 more job" would take the room of the job that it hides.
  const capped = jobs.length > JOBS + 1;
  const [logId, setLogId] = useState<number>();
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
  const refresh = async () => {
    const next = await api.refreshGitlabPipeline(sessionId);
    if (next.error && !next.pipeline) {
      setError(`Showing the previous pipeline. ${next.error}`);
      return;
    }
    update(next);
  };
  const investigation =
    state.investigation_task_id && state.investigation_task_id !== sessionId ? state.investigation_task_id : undefined;
  const failed = p.status === 'failed' && !investigation;
  const investigable = failed && commit && state.can_investigate && !state.auto_investigate;
  // Why a failed pipeline offers no Investigate (and, with no commit, no job log): the service's reason, else what the state itself shows.
  const why =
    failed &&
    !investigable &&
    (state.reason ||
      (!commit
        ? 'No commit is tracked for this pipeline, so job logs and Investigate are unavailable.'
        : state.auto_investigate
          ? 'UAM investigates this failure by itself; its thread opens from here once it starts.'
          : ''));
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Only keeps a press in here from the column, which closes over the page when one of its rows opened something.
    <div className="flex min-w-0 flex-col gap-2" onClick={(e) => e.stopPropagation()}>
      {jobs.length ? (
        // Its marks stand below the mark of the row.
        <List compact aria-label="Jobs" className="-ms-6">
          {(capped && !all ? jobs.slice(0, JOBS) : jobs).map((job) => (
            <Fragment key={job.id}>
              <JobItem
                job={job}
                log={logId === job.id}
                onLog={
                  job.status === 'failed' && commit ? () => setLogId(logId === job.id ? undefined : job.id) : undefined
                }
              />
              {logId === job.id && commit && (
                // As wide as the card: the lines of a log are long.
                <li className="pb-1">
                  <JobLog sessionId={sessionId} sha={commit.sha} pipelineId={p.id} job={job} />
                </li>
              )}
            </Fragment>
          ))}
        </List>
      ) : (
        <Note>No jobs were returned for this pipeline.</Note>
      )}
      {capped && (
        <Button size="xs" tone="neutral" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer jobs' : `${jobs.length - JOBS} more jobs`}
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-2 pointer-coarse:gap-4">
        {investigation && (
          <Button size="sm" variant="secondary" onClick={() => tasks.select(investigation)}>
            Open investigation
          </Button>
        )}
        {investigable && (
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
            Investigate
          </Button>
        )}
        <ButtonLink href={p.web_url} {...external} rel="noopener noreferrer" variant="secondary" size="small">
          Open in GitLab
        </ButtonLink>
        <Button
          size="icon"
          aria-label="Refresh pipeline"
          tone="neutral"
          className="ms-auto"
          loading={busy === 'refresh'}
          onClick={() => void act('refresh', refresh)}
        >
          <RefreshCw />
        </Button>
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {state.error && (
        <Note tone="error" role="alert">
          {state.error}
        </Note>
      )}
      {why && <Note>{why}</Note>}
      {state.message && <Note>{state.message}</Note>}
      <Facts gl={gl} />
      {commit && gl.branch && gl.branch !== commit.branch && (
        <Text as="p" size="xs" tone="warning">
          The thread is on another branch now: <span translate="no">{gl.branch}</span>
        </Text>
      )}
    </div>
  );
}

/** The commit of the pipeline, whose it is, and when the service read it. */
function Facts({ gl: { state, origin, sessionId } }: Readonly<{ gl: GitLabItems }>) {
  const { commit, checked_at, waits_until } = state;
  if (!commit && !checked_at) return null;
  return (
    <Text as="p" size="xs" tone="neutral">
      {commit && (
        <>
          <Link quiet href={gitLabTreeUrl(origin, commit.branch)} {...external} translate="no">
            <span className="text-accent">{commit.branch}</span>
          </Link>
          {' at '}
          <Link quiet href={gitLabCommitUrl(origin, commit.sha)} {...external} translate="no">
            <span className="text-accent">{commit.sha.slice(0, 8)}</span>
          </Link>
          {commit.source === 'head'
            ? ', its latest commit'
            : commit.task_id === sessionId
              ? ', from this thread'
              : uamText(`, from the thread ${commit.task_name}`)}
        </>
      )}
      {checked_at && (
        <>
          {commit ? ', read ' : 'Read '}
          <time dateTime={checked_at} title={dateTime(checked_at)}>
            {timeAgo(checked_at)}
          </time>
          {waits_until && `, waits until ${clockTime(waits_until)}`}
        </>
      )}
    </Text>
  );
}

const JOB_WORDS: Record<string, string> = { success: 'Passed', manual: 'Waits for a start by hand' };

function jobWords(job: Job) {
  if (job.status !== 'failed') return JOB_WORDS[job.status] ?? statusLabel(job.status);
  return [job.failure_kind || 'Failed', job.failure_detail, job.allow_failure && 'allowed to fail']
    .filter(Boolean)
    .join(', ');
}

function JobItem({ job, log, onLog }: Readonly<{ job: Job; log: boolean; onLog?: () => void }>) {
  // A job that the pipeline does not wait for needs nobody.
  const tone = job.status === 'manual' && job.allow_failure ? 'text-muted' : toneText(job.status);
  return (
    <ListItem
      mark={<KindGlyph r={{ kind: 'job', id: job.id }} state={job.status} tone={tone} />}
      title={
        <Link quiet href={job.web_url} {...external} title={`Stage ${job.stage}`} translate="no">
          <span className="text-accent">{job.name}</span>
        </Link>
      }
      actions={
        onLog && (
          <Button size="xs" aria-expanded={log} aria-label={`${job.name} log`} onClick={onLog}>
            Log
          </Button>
        )
      }
    >
      <span className={tone}>{jobWords(job)}</span>
    </ListItem>
  );
}

/** Error lines of a job log, picked out without colour alone: they also read as errors. */
const ERROR_LINE = /\berror\b|\bfailed\b|^\s*(?:--- )?FAIL\b|\.go:\d+:\d+:|\bpanic:/i;
/** The timestamp and stream mark a runner may put before each log line ("2026-12-15T04:37:35.635651Z 01O "). */
const RUNNER_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z [0-9a-f]{2}[OE][+ ]?/;
const LOG_LINES = 60;

/** The end of a failed job's log, where the failure is. */
function JobLog({
  sessionId,
  sha,
  pipelineId,
  job,
}: Readonly<{ sessionId: string; sha: string; pipelineId: number; job: Job }>) {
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
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const scroller = box.current?.querySelector('pre');
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
    // Below a long job list the log may open out of sight.
    box.current!.scrollIntoView?.({ block: 'nearest' });
  }, [trace?.text]);
  if (trace?.error)
    return (
      <Note tone="error" role="alert">
        {trace.error}
      </Note>
    );
  if (!trace) return <Skeleton label={`Loading the ${job.name} log…`} rows={3} />;
  if (!trace.text) return <Note>No log is available for this job yet.</Note>;
  return (
    <CodeBlock
      ref={box}
      label={`${job.name} log, last ${plural(lines.length, 'line')}`}
      variant="quiet"
      copy="hover"
      copyLabel={`Copy the ${job.name} log`}
      height="medium"
      wrap="anywhere"
      code={lines.map((text) => [{ text, tone: ERROR_LINE.test(text) ? ('danger' as const) : undefined }])}
    />
  );
}
