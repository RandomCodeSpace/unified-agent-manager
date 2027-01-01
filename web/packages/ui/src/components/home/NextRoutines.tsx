// The next routines, below the threads on Home.
import { memo } from 'react';
import type { NextRun, Project } from '../../api';
import { comingTime, untilText } from '../../lib/routines';
import { useMinuteTick } from '../common/primitives';
import { ProjectBadge } from '../common/status';
import { Button } from '../ui/button';

/** The next ones; a press opens the routines of the project, and the button beside the title all routines. */
export const NextRoutines = memo(function NextRoutines({
  runs,
  projectOf,
  onRoutines,
  onAll,
}: Readonly<{
  runs: readonly NextRun[];
  projectOf: ReadonlyMap<string, Project>;
  onRoutines: (projectId: string) => void;
  onAll: () => void;
}>) {
  useMinuteTick();
  return (
    <section aria-label="Next routines">
      <div className="flex min-h-7 items-center gap-2">
        <h2 className="text-ui font-semibold text-ink">Next routines</h2>
        {!runs.length && <span className="text-ui text-muted">No routine has a next run.</span>}
        <Button size="xs" tone="neutral" className="ml-auto" onClick={onAll}>
          All routines
        </Button>
      </div>
      <ul className="divide-y divide-hairline">
        {runs.map((run) => {
          const { badge, name } = projectOf.get(run.project_id)!;
          return (
            <li key={run.routine_id} className="relative flex min-w-0 items-center gap-3 py-2 text-ui text-muted">
              <ProjectBadge badge={badge} size="m" />
              <button
                type="button"
                className="min-w-0 truncate text-left font-medium text-ink after:absolute after:inset-0"
                onClick={() => onRoutines(run.project_id)}
              >
                {run.name}
              </button>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="shrink-0">{comingTime(run.at)}</span>
              <span className="shrink-0 tabular-nums">{untilText(run.at)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
});
