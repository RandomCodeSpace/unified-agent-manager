import { useContext, useState } from 'react';
import { taskName, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { plural } from '../../lib/plural';
import type { ThreadActivity } from '../../lib/tasks';
import { ProjectBadge, WorkingMark } from '../common/status';
import { ModelCallsContext } from '../ModelPhase';
import { TaskList } from '../taskActions';
import { Button, rowClass } from '../ui/button';
import { Popover } from '../ui/popover';
import { Tip } from '../ui/tooltip';
import { uamText } from '../ui/uam';

/** What a working Thread does now: its model or its subagents' think, or a tool runs. "Working" between two of them. */
function useNow() {
  const calls = useContext(ModelCallsContext);
  const [model, subagents, local] = [calls?.model_threads, calls?.subagent_threads, calls?.local_threads].map(
    (ids) => new Set(ids),
  );
  const words = ({ id }: SessionSummary) => {
    if (local.has(id)) return 'Running a tool';
    if (model.has(id)) return subagents.has(id) ? 'Thinking · subagents' : 'Thinking';
    return subagents.has(id) ? 'Subagents at work' : 'Working';
  };
  return { words, background: calls?.background ?? 0 };
}

/** The Threads at work, each with what it does now; a press opens it. UAM's own model calls are the last line. */
function WorkingThreads({ activity, onOpen }: Readonly<{ activity: ThreadActivity; onOpen: () => void }>) {
  const { openTask } = useContext(TaskList);
  const { words, background } = useNow();
  return (
    <ul className="min-h-0 overflow-y-auto overscroll-contain">
      {activity.working.map((thread) => {
        const project = activity.projectOf.get(thread.project_id)!;
        const now = words(thread);
        return (
          <li key={thread.id}>
            <button
              type="button"
              className={cn(
                rowClass,
                'h-11.5 flex-col items-stretch justify-center gap-0.5 text-ink focus-visible:-outline-offset-2',
              )}
              onClick={() => {
                onOpen();
                openTask(thread.id);
              }}
            >
              <span className="truncate">{uamText(taskName(thread) || 'New thread')}</span>{' '}
              <span className="flex items-center gap-1.5 text-caption text-muted">
                <ProjectBadge badge={project.badge} />
                <span className="truncate">{project.name}</span>{' '}
                <span className={cn('ml-auto shrink-0', now === 'Running a tool' ? 'text-body' : 'text-activity')}>
                  {now}
                </span>
              </span>
            </button>
          </li>
        );
      })}
      {background > 0 && (
        <li className="flex h-8 items-center justify-between px-2 text-caption text-muted">
          <span>Background AI</span> <span className="text-activity">{plural(background, 'call')}</span>
        </li>
      )}
    </ul>
  );
}

/** Below this width of the sidebar's foot the words have no room beside the whole version: the number stands in the ring. */
const WIDE = '@max-[18.5rem]/foot:hidden';
const NARROW = 'hidden @max-[18.5rem]/foot:inline-flex';

/** The ring with the number in it: the sidebar's foot when narrow, and the collapsed rail. */
const RingCount = ({ n, className }: Readonly<{ n: number; className?: string }>) => (
  <span className={cn('relative inline-flex size-5.5 items-center justify-center', className)}>
    <WorkingMark className="absolute inset-0 size-full" />
    <span className="text-meta leading-none">{n}</span>
  </span>
);

/** How many Threads work, only while one does, and the list of them. Beside Usage in the sidebar's foot and on the rail. */
export function WorkingButton({ activity, rail }: Readonly<{ activity: ThreadActivity; rail?: boolean }>) {
  const [open, setOpen] = useState(false);
  const n = activity.working.length;
  // Closed with the last one, so the list does not come back by itself with the next.
  if (n === 0 && open) setOpen(false);
  if (n === 0) return null;
  const label = `${n} working`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip label={label} side={rail ? 'right' : 'top'}>
        <Popover.Trigger
          render={
            <Button
              size={rail ? 'icon' : 'sm'}
              aria-label={label}
              className={cn('text-activity tabular-nums', !rail && 'h-8 px-1.5 text-caption @max-[18.5rem]/foot:px-1')}
            />
          }
        >
          {/* index.css stops the ring while the sidebar is hidden under the rail. */}
          <span data-row-mark="" className="inline-flex">
            {rail ? (
              <RingCount n={n} />
            ) : (
              <>
                <span className={cn('flex items-center gap-1.5', WIDE)}>
                  <WorkingMark />
                  {label}
                </span>
                <RingCount n={n} className={NARROW} />
              </>
            )}
          </span>
        </Popover.Trigger>
      </Tip>
      <Popover.Content
        side={rail ? 'right' : 'top'}
        sideOffset={rail ? 14 : 6}
        className="w-88 max-h-[min(70dvh,var(--available-height))] p-2"
      >
        <div className="flex items-center justify-between px-2 py-1">
          <Popover.Title>Working now</Popover.Title>
          <span className="text-caption text-muted">{plural(n, 'thread')}</span>
        </div>
        <WorkingThreads activity={activity} onOpen={() => setOpen(false)} />
      </Popover.Content>
    </Popover.Root>
  );
}
