import { ArrowUp, Check, CircleDot } from 'lucide-react';
import type { ReactNode } from 'react';
import { offers, type KeptBranch, type Project, type WorktreeEntry } from '../../api';
import { cn } from '../../lib/cn';
import { worktreeSizeText } from '../../lib/worktrees';
import { ProjectBadge } from '../common';
import { useTaskActions } from '../taskActions';
import { Button, coarseHit } from '../ui/button';
import { Chip } from '../ui/chip';

const STAGE = { active: 'Active', settled: 'Settled', archived: 'Archived' } as const;

/** One row of Worktrees and branches: `lead` is the size, or a word for a branch without a folder; `trail` what removing loses, and the button. */
function Row({
  entry,
  project,
  lead,
  trail,
}: Readonly<{ entry: WorktreeEntry | KeptBranch; project?: Project; lead: ReactNode; trail: ReactNode }>) {
  const actions = useTaskActions();
  const path = 'path' in entry ? entry.path : undefined;
  return (
    // For a finger the lines stand apart: the thread's name and the button react on 44px, which is more than they show.
    <li className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-2 hover:bg-fill-hover pointer-coarse:gap-y-2 pointer-coarse:py-3">
      <div className="flex w-32 shrink-0 flex-col items-end gap-1 max-sm:w-20">{lead}</div>
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {project ? (
            <ProjectBadge badge={project.badge} />
          ) : (
            <span aria-hidden="true" className="mx-1 inline-block size-2 shrink-0" />
          )}
          {entry.task_id ? (
            // The name truncates inside, so the button's own hit area (::after) is not clipped with it.
            <button
              type="button"
              className={cn(
                "relative flex min-w-0 text-left text-ui text-ink after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] hover:underline",
                coarseHit,
              )}
              onClick={() => actions.select(entry.task_id!)}
            >
              <span className="min-w-0 truncate">{entry.thread || 'New thread'}</span>
            </button>
          ) : (
            <span className="min-w-0 truncate text-ui text-muted">No thread</span>
          )}
          {entry.stage && entry.stage !== 'active' && <Chip fill="outline">{STAGE[entry.stage]}</Chip>}
        </div>
        <span className="truncate font-mono text-code-sm text-muted" title={path ?? entry.branch}>
          {entry.branch || path}
        </span>
        <Kept entry={entry} />
      </div>
      <div className="ml-auto flex shrink-0 items-center justify-between gap-3 max-sm:w-full">{trail}</div>
    </li>
  );
}

/** Why the clean-up leaves it, with a link to the open request it waits for. Files not committed are said beside it already. */
function Kept({ entry }: Readonly<{ entry: WorktreeEntry | KeptBranch }>) {
  if (!entry.kept || ('uncommitted' in entry && entry.uncommitted > 0 && entry.kept.endsWith('not committed')))
    return null;
  const text = entry.kept.charAt(0).toUpperCase() + entry.kept.slice(1);
  if (!entry.url) return <span className="text-caption text-body">{text}</span>;
  return (
    <a
      href={entry.url}
      target="_blank"
      rel="noreferrer"
      className="self-start text-caption text-link underline-offset-2 hover:underline pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center"
    >
      {text}
    </a>
  );
}

/** A worktree: its size against the largest one, and Remove, not shown while the service would refuse it whatever is confirmed (`unavailable`). */
export function WorktreeRow({
  w,
  project,
  largest,
  busy,
  onRemove,
}: Readonly<{ w: WorktreeEntry; project?: Project; largest: number; busy: boolean; onRemove: () => void }>) {
  return (
    <Row
      entry={w}
      project={project}
      lead={
        <>
          <span className="text-ui text-ink tabular-nums">
            {w.size_bytes === undefined ? (
              <span className="text-muted">Measuring…</span>
            ) : (
              `${w.size_partial ? '≥ ' : ''}${worktreeSizeText(w.size_bytes)}`
            )}
          </span>
          <span aria-hidden="true" className="h-1 w-full overflow-hidden rounded-full bg-sunken">
            <span
              className="block h-full origin-right rounded-full bg-accent"
              style={{ transform: `scaleX(${w.size_bytes ? Math.min(1, w.size_bytes / largest) : 0})` }}
            />
          </span>
        </>
      }
      trail={
        <>
          <Pending
            items={[
              { icon: CircleDot, count: w.uncommitted, text: 'not committed' },
              { icon: ArrowUp, count: w.unpushed, text: 'not pushed' },
            ]}
          />
          {offers(w, 'remove') && (
            <Button size="sm" aria-label={`Remove worktree ${w.branch || w.path}`} disabled={busy} onClick={onRemove}>
              Remove
            </Button>
          )}
        </>
      }
    />
  );
}

/** A branch UAM made that has no folder: how many commits are nowhere else, and Delete, which always asks. */
export function BranchRow({
  b,
  project,
  busy,
  onDelete,
}: Readonly<{ b: KeptBranch; project?: Project; busy: boolean; onDelete: () => void }>) {
  return (
    <Row
      entry={b}
      project={project}
      lead={<span className="text-caption text-muted">Branch only</span>}
      trail={
        <>
          <Pending
            items={[
              { icon: ArrowUp, count: b.commits, text: b.commits === 1 ? 'commit only here' : 'commits only here' },
            ]}
          />
          {offers(b, 'remove') && (
            <Button size="sm" aria-label={`Delete branch ${b.branch}`} disabled={busy} onClick={onDelete}>
              Delete
            </Button>
          )}
        </>
      }
    />
  );
}

/** What removing loses, in words with a shape per kind, or a muted Saved. */
function Pending({ items }: Readonly<{ items: { icon: typeof Check; count: number; text: string }[] }>) {
  const lost = items.filter((i) => i.count > 0);
  if (!lost.length) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-caption text-muted sm:w-40">
        <Check aria-hidden="true" className="size-3.5" />
        Saved
      </span>
    );
  }
  return (
    <span className="flex shrink-0 flex-col gap-0.5 text-caption text-warning sm:w-40">
      {lost.map(({ icon: Icon, count, text }) => (
        <span key={text} className="flex items-center gap-1 whitespace-nowrap">
          <Icon aria-hidden="true" className="size-3.5" />
          {count} {text}
        </span>
      ))}
    </span>
  );
}
