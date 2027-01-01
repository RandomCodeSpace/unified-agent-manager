import { ButtonLink } from '@nodaic/ui';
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
  type LucideIcon,
} from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useApi } from '../ApiContext';
import { describeError, type GitLabItemState, type GitLabPipelineState, type Item } from '../api';
import { arrive } from '../lib/arrive';
import { cn } from '../lib/cn';
import { callBodies, gitLabSignIn } from '../lib/gitlabMemory';
import { usePage } from '../lib/page';
import { same } from '../state/same';
import {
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
import { useBodyRead } from './Details';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { statusLabel } from '../lib/words';

// GitLab from the conversation (DESIGN.md outcome bar): each reply that ended a turn which touched
// GitLab items carries them in its outcome bar, one chip per item that opens it in GitLab. The branch's pipeline is in
// the work column (workColumn/pipeline.tsx).

function statusTone(status: string) {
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
  /** The branch the thread is on now, when known. */
  branch?: string;
  /** Takes the state a Refresh read. */
  update: (state: GitLabPipelineState) => void;
}

export const GitLabItemsContext = createContext<GitLabItems | null>(null);

/**
 * The Thread's GitLab project and pipeline state, read once per Thread, also while a turn runs (a Thread opened mid-turn
 * links GitLab at once), again when a turn ends, and again on each `gitlab` event (`version`), when the service read
 * another commit, pipeline or pipeline status; the read itself asks GitLab nothing. The setter takes a Refresh. What
 * another sign-in to GitLab could read goes at once.
 */
export function useGitLabOrigin(
  sessionId: string,
  working: boolean,
  version = 0,
): [GitLabPipelineState | undefined, (value: GitLabPipelineState) => void] {
  const api = useApi();
  const signIn = usePage((s) => gitLabSignIn(s.settings));
  const [state, setState] = useState<{ id: string; signIn: string; value: GitLabPipelineState }>();
  if (state && state.signIn !== signIn) setState(undefined);
  const read = useRef('');
  useEffect(() => {
    // A turn starting reads nothing new: only a Thread not read yet, a turn's end, or a change the service saw.
    const key = `${sessionId}\n${version}\n${signIn}`;
    if (working && read.current === key) return;
    const controller = new AbortController();
    api.gitlabPipeline(sessionId, controller.signal).then(
      (value) =>
        arrive(() => {
          if (controller.signal.aborted) return;
          read.current = key;
          setState((was) => same(was, { id: sessionId, signIn, value }));
        }),
      () => {},
    );
    return () => controller.abort();
  }, [api, sessionId, working, version, signIn]);
  // After a read that waits: that one is older.
  const update = useCallback(
    (value: GitLabPipelineState) => arrive(() => setState({ id: sessionId, signIn, value })),
    [sessionId, signIn],
  );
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
  tone = toneText(state ?? ''),
  className = 'size-3.5',
}: Readonly<{ r: GitLabRef; state?: string; draft?: boolean; tone?: string; className?: string }>) {
  const c = cn('shrink-0', className);
  if (r.kind === 'pipeline' || r.kind === 'job') {
    const Glyph = STATE_GLYPH[state ?? ''] ?? CircleDashed;
    return <Glyph aria-hidden="true" className={cn(c, tone)} />;
  }
  if (r.kind === 'mr')
    return draft ? (
      <GitPullRequestDraft aria-hidden="true" className={cn(c, 'text-accent')} />
    ) : (
      <GitPullRequest aria-hidden="true" className={cn(c, 'text-accent')} />
    );
  if (r.kind === 'epic') return <Layers aria-hidden="true" className={cn(c, 'text-accent')} />;
  return <CircleDot aria-hidden="true" className={cn(c, 'text-accent')} />;
}

const KIND_WORD: Record<string, string> = {
  mr: 'Merge request',
  issue: 'Issue',
  incident: 'Incident',
  task: 'Task',
  epic: 'Epic',
  pipeline: 'Pipeline',
  job: 'Job',
};

/** The item's name as the strip and the header write it. */
function itemLabel(r: GitLabRef, long = false): string {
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
      <span className="line-clamp-3 text-muted">{error ?? (state ? state.title : 'Asking GitLab…')}</span>
    </>
  );
}

/* ---------- the whole calls a strip reads ---------- */

// The compact view holds a call's output back; a strip reads the whole call once (DESIGN.md
// Receipts reads test output the same way) and keeps it, so scrolling back does not read again.
const bodyReads = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function rememberBody(key: string, item: Item) {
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
function useTurnGitLabRefs(calls: Item[]): GitLabRef[] {
  const gl = useContext(GitLabItemsContext);
  const read = useBodyRead();
  const seen = useSyncExternalStore(subscribe, () => version);
  const sessionId = gl?.sessionId ?? '';
  useEffect(() => {
    if (!sessionId || !read) return;
    for (const call of calls) {
      const key = `${sessionId} ${call.id} ${call.tool?.status}`;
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
      calls.map((call) => callBodies.get(`${sessionId} ${call.id} ${call.tool?.status}`) ?? call),
      origin,
      own,
    );
  }, [calls, origin, own, sessionId, seen]);
}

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
            <ButtonLink
              href={gitLabUrl(r, gl.origin)}
              target="_blank"
              rel="noopener noreferrer"
              size="tiny"
              className="max-w-full min-w-0"
            >
              <KindGlyph r={r} state={state} className="size-3" />
              <span className="min-w-0 truncate text-accent">{itemLabel(r)}</span>
              {state && <span className={toneText(state)}>{statusLabel(state)}</span>}
            </ButtonLink>
          </Tip>
        );
      })}
      {capped && (
        <Button size="xs" aria-expanded={all} tone="neutral" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `+${refs.length - STRIP_CAP} more`}
        </Button>
      )}
    </span>
  );
}

/* ---------- the branch's pipeline ---------- */

/**
 * The service's notes on why a GitLab Thread has no pipeline to show that the owner can act on (gitLabSelection in
 * internal/web/gitlab_monitor.go). A Thread without GitLab and a branch with no commit yet get no note.
 */
const PIPELINE_NOTES = new Set([
  'Check out a branch to follow its pipelines.',
  'The tracked commit is no longer on the current branch.',
]);

/** Why a GitLab Thread has no pipeline or merge request to show. */
export function pipelineNote(state: GitLabPipelineState | null | undefined): string | undefined {
  const note = state?.supported && !state.pipeline && !state.merge_requests?.length ? state.message : undefined;
  return note && PIPELINE_NOTES.has(note) ? note : undefined;
}

/** Whether the branch has something of GitLab's to show: a merge request, a pipeline, or why there is none to follow. */
export const hasGitLab = (state: GitLabPipelineState | null | undefined): boolean =>
  !!(state?.merge_requests?.length || state?.pipeline || pipelineNote(state));
