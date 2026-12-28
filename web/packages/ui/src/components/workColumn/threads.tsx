import { CircleX } from 'lucide-react';
import { memo, use } from 'react';
import type { ChildThread, SubagentStatus } from '../../api';
import { cn } from '../../lib/cn';
import { workCount, workCountText } from '../../lib/subagents';
import { TaskList, useTaskActions } from '../taskActions';
import { childRow, type ChildRow } from '../transcript/childThread';
import { Button } from '../ui/button';
import { GLYPH, Head, ROW, SECTION } from './parts';
import { Elapsed, Runs } from './runs';

function threadStatus(t: ChildRow): SubagentStatus {
  if (t.running) return 'running';
  if (t.failed) return 'failed';
  return t.stopped ? 'cancelled' : 'completed';
}

/**
 * The row of a thread that this one started: its name over its state, or the question it waits on with Answer, and its
 * time. A press opens it, here or on its instance.
 */
function ThreadRow({ t }: Readonly<{ t: ChildRow }>) {
  const actions = useTaskActions();
  return (
    <li className="relative">
      <button type="button" className={ROW} onClick={() => actions.select(t.id)}>
        {t.failed && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn('truncate', t.running ? 'text-ink' : 'text-body')}>{t.name}</span>{' '}
          <span
            className={cn('truncate text-meta', t.question ? 'pr-16 text-attention' : 'text-muted')}
            title={t.question || undefined}
          >
            {t.question || t.state}
          </span>
        </span>{' '}
        <Elapsed start={t.started_at} end={t.ended_at} running={t.running} />
        <span className="sr-only">{t.question && `, thread, ${t.state}`}. Open it</span>
      </button>
      {t.question && (
        <Button
          variant="subtle"
          size="xs"
          aria-label={`Answer in ${t.name}`}
          className="absolute right-0 bottom-0.5"
          onClick={() => actions.select(t.id)}
        >
          Answer
        </Button>
      )}
    </li>
  );
}

/** Threads: the threads that this one started, a row each. A row opens its thread. */
export const ThreadsSection = memo(function ThreadsSection({
  sessionId,
  threads,
}: Readonly<{ sessionId: string; threads: readonly ChildThread[] }>) {
  const { sessions } = use(TaskList);
  const rows = threads.map((t) => childRow(t, sessions));
  return (
    <section data-work-section="threads" aria-label="Threads" className={SECTION}>
      <Head label="Threads" right={workCountText(workCount(rows.map((t) => t.running)))} />
      <Runs
        items={rows}
        status={threadStatus}
        row={(t) => <ThreadRow key={t.id} t={t} />}
        storageKey={`${sessionId}:threads`}
      />
    </section>
  );
});
