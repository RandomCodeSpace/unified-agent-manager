import { Row, RowList, Text } from '@nodaic/ui';
import { useContext, useId, useState } from 'react';
import { taskName, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { useStillMarks } from '../../lib/motion';
import { plural } from '../../lib/plural';
import type { ThreadActivity } from '../../lib/tasks';
import { ProjectBadge, WorkingMark } from '../common/status';
import { ModelCallsContext } from '../ModelPhase';
import { TaskList } from '../taskActions';
import { Button } from '../ui/button';
import { ButtonPopover } from '../ui/late';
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
    // The row's own side room is taken back, so its words start where the title does.
    <RowList label="Threads at work" className="-mx-2.5">
      {activity.working.map((thread) => {
        const project = activity.projectOf.get(thread.project_id)!;
        const now = words(thread);
        return (
          <Row
            key={thread.id}
            mark={<ProjectBadge badge={project.badge} size="m" />}
            detail={project.name}
            detailEnd={
              <Text as="span" size="s" tone={now === 'Running a tool' ? undefined : 'info'}>
                {now}
              </Text>
            }
            onClick={() => {
              onOpen();
              openTask(thread.id);
            }}
          >
            {uamText(taskName(thread) || 'New thread')}
          </Row>
        );
      })}
      {background > 0 && (
        <Row
          look="quiet"
          end={
            <Text as="span" size="s" tone="info">
              {plural(background, 'call')}
            </Text>
          }
        >
          Background AI
        </Row>
      )}
    </RowList>
  );
}

/** Below this width of the sidebar's foot the words have no room beside the whole version: the number stands in the ring. */
const WIDE = '@max-[18.5rem]/foot:hidden';
const NARROW = '-mx-1 hidden @max-[18.5rem]/foot:inline-flex';

/** The ring with the number in it: the sidebar's foot when narrow, and the collapsed rail. */
const RingCount = ({ n, className = 'inline-flex' }: Readonly<{ n: number; className?: string }>) => (
  <span className={cn('relative size-5.5 items-center justify-center', className)}>
    <WorkingMark className="absolute inset-0 size-full" />
    <span className="text-meta leading-none">{n}</span>
  </span>
);

/** How many Threads work, only while one does, and the list of them. Beside Usage in the sidebar's foot and on the rail. */
export function WorkingButton({ activity, rail }: Readonly<{ activity: ThreadActivity; rail?: boolean }>) {
  const [open, setOpen] = useState(false);
  const countId = useId();
  const still = useStillMarks();
  const n = activity.working.length;
  // Closed with the last one, so the list does not come back by itself with the next.
  if (n === 0 && open) setOpen(false);
  if (n === 0) return null;
  const label = `${n} working`;
  return (
    <ButtonPopover
      open={open}
      onOpenChange={setOpen}
      side={rail ? 'right' : 'top'}
      className="w-88 max-w-88"
      title={
        <span className="flex flex-wrap items-baseline justify-between gap-2">
          Working now
          <span aria-hidden="true" id={countId} className="text-caption font-normal text-muted tabular-nums">
            {plural(n, 'thread')}
          </span>
        </span>
      }
      aria-describedby={countId}
      button={
        <Tip label={label} side={rail ? 'right' : 'top'}>
          <Button
            size={rail ? 'icon' : 'xs'}
            aria-label={label}
            className={cn('tabular-nums', !rail && 'h-8')}
            tone="info"
          >
            {/* index.css stops the ring while the sidebar is hidden under the rail. */}
            <span data-row-mark="" data-nd-marks={still} className="inline-flex">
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
          </Button>
        </Tip>
      }
    >
      <WorkingThreads activity={activity} onOpen={() => setOpen(false)} />
    </ButtonPopover>
  );
}
