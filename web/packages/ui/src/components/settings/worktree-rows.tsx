import { Link, Meter, RowGround, RowPress, Tag } from '@nodaic/ui';
import { ArrowUp, Check, CircleDot } from 'lucide-react';
import type { ReactNode } from 'react';
import { offers, type KeptBranch, type Project, type WorktreeEntry } from '../../api';
import { worktreeSizeText } from '../../lib/worktrees';
import { ProjectBadge } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';

const STAGE = { active: 'Active', settled: 'Settled', archived: 'Archived' } as const;

/** One row of Worktrees and branches: `lead` is the size, or a word for a branch without a folder; `trail` what removing loses, and the button. */
function Row({
  entry,
  project,
  lead,
  trail,
}: Readonly<{
  entry: WorktreeEntry | KeptBranch;
  project?: Project;
  lead: ReactNode;
  trail: ReactNode;
}>) {
  const actions = useTaskActions();
  const path = 'path' in entry ? entry.path : undefined;
  return (
    <RowGround as="li" className="-ml-2.5 max-sm:-mr-2.5 sm:-mr-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-0.5 max-sm:py-1.5 sm:pr-1.5">
        <div className="flex w-32 shrink-0 flex-col items-end gap-1 max-sm:w-20">{lead}</div>
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
          {project && <ProjectBadge badge={project.badge} className="shrink-0" />}
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-2 text-ui text-ink">
              {entry.task_id ? (
                // A press anywhere on the row opens the thread.
                <RowPress className="min-w-0 truncate" onClick={() => actions.select(entry.task_id!)}>
                  {entry.thread || 'New thread'}
                </RowPress>
              ) : (
                <span className="truncate text-muted">No thread</span>
              )}
              {entry.stage && entry.stage !== 'active' && <Tag>{STAGE[entry.stage]}</Tag>}
            </p>
            {/* Above the area of the press, so the name can be selected and its tip shows. */}
            <p
              className="pointer-fine:relative pointer-fine:z-1 w-fit max-w-full truncate font-mono text-caption text-muted"
              title={path ?? entry.branch}
            >
              {entry.branch || path}
            </p>
            <Kept entry={entry} />
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 max-sm:w-full sm:ml-4 sm:grid sm:grid-cols-[10rem_4.5rem]">
          {trail}
        </div>
      </div>
    </RowGround>
  );
}

/** Why the clean-up leaves it, with a link to the open request it waits for. Files not committed are said beside it already. */
function Kept({ entry }: Readonly<{ entry: WorktreeEntry | KeptBranch }>) {
  if (!entry.kept || ('uncommitted' in entry && entry.uncommitted > 0 && entry.kept.endsWith('not committed')))
    return null;
  const text = entry.kept.charAt(0).toUpperCase() + entry.kept.slice(1);
  return (
    <p className="text-caption text-muted">
      {entry.url ? (
        <Link
          href={entry.url}
          target="_blank"
          rel="noreferrer"
          className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center"
        >
          {text}
        </Link>
      ) : (
        text
      )}
    </p>
  );
}

/** A worktree: its size against the largest one, and Remove, not shown while the service would refuse it whatever is confirmed (`unavailable`). */
export function WorktreeRow({
  w,
  project,
  largest,
  busy,
  asked,
  onRemove,
}: Readonly<{
  w: WorktreeEntry;
  project?: Project;
  largest: number;
  busy: boolean;
  asked: boolean;
  onRemove: () => void;
}>) {
  const asks = w.uncommitted > 0 || !!w.incomplete;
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
          <Meter
            aria-hidden="true"
            label="Share of the largest worktree"
            size="small"
            value={w.size_bytes ?? 0}
            max={largest || 1}
            className="w-full"
          />
        </>
      }
      trail={
        <>
          <Pending
            items={[
              { icon: CircleDot, count: w.uncommitted, least: w.incomplete, text: 'not committed' },
              { icon: ArrowUp, count: w.unpushed, text: 'not pushed' },
            ]}
          />
          {offers(w, 'remove') && (
            <Button
              size="sm"
              flush="end"
              className="sm:justify-self-end"
              aria-label={`Remove worktree ${w.branch || w.path}`}
              // Without files to lose it goes at once.
              aria-haspopup={asked || asks ? 'dialog' : undefined}
              aria-expanded={asked || asks ? asked : undefined}
              disabled={busy}
              onClick={onRemove}
            >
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
  asked,
  onDelete,
}: Readonly<{ b: KeptBranch; project?: Project; busy: boolean; asked: boolean; onDelete: () => void }>) {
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
            <Button
              size="sm"
              flush="end"
              className="sm:justify-self-end"
              aria-label={`Delete branch ${b.branch}`}
              aria-haspopup="dialog"
              aria-expanded={asked}
              disabled={busy}
              onClick={onDelete}
            >
              <span className="font-medium">Delete</span>
            </Button>
          )}
        </>
      }
    />
  );
}

/** What removing loses, in words with a shape per kind, or a muted Saved. `least`: there can be more than `count`. */
function Pending({
  items,
}: Readonly<{ items: { icon: typeof Check; count: number; least?: boolean; text: string }[] }>) {
  const lost = items.filter((i) => i.count > 0 || i.least);
  if (!lost.length) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-caption text-muted">
        <Check aria-hidden="true" className="size-3.5" />
        Saved
      </span>
    );
  }
  return (
    <span className="flex shrink-0 flex-col gap-0.5 text-caption text-warning">
      {lost.map(({ icon: Icon, count, least, text }) => (
        <span key={text} className="flex items-center gap-1 whitespace-nowrap">
          <Icon aria-hidden="true" className="size-3.5" />
          {least ? (count ? `At least ${count} ${text}` : 'Could not be read') : `${count} ${text}`}
        </span>
      ))}
    </span>
  );
}
