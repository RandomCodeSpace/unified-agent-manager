// What the tip of a thread's row says: all that the row cuts or leaves out. It is made when the tip opens.

import { GitBranch } from 'lucide-react';
import { readOnly, taskName, type CustomModel, type Project, type SessionSummary } from '../../api';
import { formatCredits, lineCountsText } from '../../lib/cost';
import { threadBrands, type BrandUse } from '../../lib/models';
import { plural } from '../../lib/plural';
import { childParts, putAwayWork, taskStatus } from '../../lib/tasks';
import { dateTime } from '../../lib/clock';
import { ProjectBadge } from '../common/status';
import { uamText } from '../ui/uam';
import { brandName } from './items';

/** Why the service settled a Thread. */
const SETTLED_BY = {
  auto: 'Settled automatically after 7 quiet days',
  merged: 'Settled automatically once its branch was merged',
  reviewed: 'Settled after you reviewed it',
} as const;

const DAY = 86_400_000;

/** What a brand used: AI credits, or requests while it reports none. */
const brandUse = (use: BrandUse) =>
  use.ai_units > 0 ? `${formatCredits(use.ai_units)} AI credits` : plural(use.requests, 'request');

/** Every model that the Thread used, the most used first: the row has two logos and "+N". */
function ModelsUsed({ s }: Readonly<{ s: SessionSummary }>) {
  const use = threadBrands(s);
  if (!use?.used) return null;
  return (
    <span className="mt-1 block text-muted">
      {[...use.shown, ...use.more].map((b) => (
        <span key={b.brand ?? b.model} className="flex justify-between gap-3 tabular-nums">
          <span className="min-w-0 [overflow-wrap:anywhere]">{brandName(b)}</span>
          <span className="shrink-0">{brandUse(b)}</span>
        </span>
      ))}
    </span>
  );
}

function At({ label, iso }: Readonly<{ label: string; iso?: string }>) {
  return (
    iso && (
      <span className="block">
        {label} <time dateTime={iso}>{dateTime(iso)}</time>
      </span>
    )
  );
}

/** A Settled row: the Project with its folder, and when the Thread was made and settled. */
function SettledFacts({ s, project }: Readonly<{ s: SessionSummary; project?: Project }>) {
  return (
    <>
      {project && !project.scratch && <span className="block text-muted [overflow-wrap:anywhere]">{project.dir}</span>}
      <span className="mt-1 block text-muted">
        <At label="Created" iso={s.created_at} />
        <At label="Settled" iso={s.settled_at} />
        {s.stage === 'settled' && s.settled_by && <span className="block">{SETTLED_BY[s.settled_by]}</span>}
      </span>
    </>
  );
}

const CHILD_STATE: readonly (readonly [string, string, string])[] = [
  ['y', 'needs you', 'need you'],
  ['e', 'failed', 'failed'],
  ['w', 'works', 'work'],
  ['r', 'waits', 'wait'],
  ['d', 'done', 'done'],
];

/** "1 thread: 1 failed" — what the threads that `s` started did, for its hover tooltip. */
function childSummary(s: SessionSummary, sessions: readonly SessionSummary[]): string {
  const kids = sessions.filter((one) => one.spawned_by === s.id);
  const parts = childParts(
    kids.filter((one) => (one.stage ?? 'active') === 'active'),
    kids.filter((one) => one.stage === 'settled').length,
  );
  const counts = CHILD_STATE.flatMap(([letter, one, many]) => {
    const n = parts.split(letter).length - 1;
    return n ? [`${n} ${n === 1 ? one : many}`] : [];
  });
  return counts.length ? `${plural(parts.length, 'thread')}: ${counts.join(', ')}` : '';
}

/** An active row: its state in words, its branch, its changes and why it does not settle. */
function ActiveFacts({
  s,
  project,
  customModels,
  now,
  sessions,
}: Readonly<{
  s: SessionSummary;
  project?: Project;
  customModels?: readonly CustomModel[];
  now: number;
  sessions: readonly SessionSummary[];
}>) {
  // Its worktree's branch or its folder's, else (older servers, a detached head) the Project's.
  const branch = s.worktree?.branch ?? s.branch ?? project?.branch;
  // The 7-day settle skips a Thread with unsaved work: the tip says why it is still here. The summary shows that work
  // only for a Thread in its own worktree; in a shared folder the folder's counts are not the Thread's.
  const quietDays = putAwayWork(s) ? Math.floor((now - Date.parse(s.updated_at)) / DAY) : 0;
  const children = childSummary(s, sessions);
  return (
    <span className="mt-1 block text-muted">
      <span className="block">{taskStatus(s, !!s.unread, now, customModels).text}</span>
      {children && <span className="block">{children}</span>}
      {s.routine_id && <span className="block">Started by a routine</span>}
      {s.settle_suggestion && <span className="block">Can settle: {s.settle_suggestion}</span>}
      {branch && (
        <span className="flex items-center gap-1">
          <GitBranch aria-hidden="true" className="size-3 shrink-0" />
          {branch}
        </span>
      )}
      {s.diff && s.diff.files > 0 && (
        <span className="block">
          {plural(s.diff.files, 'file')} changed · {lineCountsText(s.diff.additions, s.diff.deletions)} lines
        </span>
      )}
      {quietDays >= 7 && (
        <span className="block">{`Quiet ${quietDays} days; stays active until this work is saved`}</span>
      )}
    </span>
  );
}

/** `sessions`: all threads, for what those that it started did. */
export function threadTip(
  s: SessionSummary,
  project: Project | undefined,
  customModels: readonly CustomModel[] | undefined,
  sessions: readonly SessionSummary[],
) {
  return (
    <>
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
      {project && (
        <span className="mt-1 flex items-center gap-1.5">
          <ProjectBadge badge={project.badge} />
          {project.name}
        </span>
      )}
      {readOnly(s) ? (
        <SettledFacts s={s} project={project} />
      ) : (
        <ActiveFacts s={s} project={project} customModels={customModels} now={Date.now()} sessions={sessions} />
      )}
      <ModelsUsed s={s} />
    </>
  );
}
