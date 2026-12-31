// The next routines at the foot of Home, in the columns of the list.
import { Row, RowList } from '@nodaic/ui';
import type { NextRun, Project } from '../../api';
import { comingTime, untilText } from '../../lib/routines';
import { useMinuteTick } from '../common/primitives';
import { ProjectBadge } from '../common/status';
import { Button } from '../ui/button';
import { FootWords } from './HomeFoot';

/** As the columns of the list: its words with the word before them, what can be done, and the end. */
const COLUMNS =
  'grid w-full grid-cols-[minmax(0,1fr)_11.5rem_4.5rem] items-center gap-x-4 @min-[81rem]:grid-cols-[minmax(0,48.75rem)_12.5rem_minmax(5.5rem,1fr)] @min-[81rem]:gap-x-6';

/** The next two; a press opens the routines of the project, and the word before them all routines. */
export function NextRoutines({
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
    <div className="flex min-w-0">
      <div className="flex h-10 w-30 shrink-0 items-center">
        <Button id="next-routines" size="sm" tone="neutral" className="-ml-0.75" onClick={onAll}>
          Next routines
        </Button>
      </div>
      {runs.length ? (
        <RowList label="Next routines" className="min-w-0 flex-1">
          {runs.map((run) => {
            const project = projectOf.get(run.project_id)!;
            return (
              <Row key={run.routine_id} size="large" onClick={() => onRoutines(project.id)}>
                <span className={COLUMNS}>
                  <span className="flex min-w-0 items-center gap-2">
                    <ProjectBadge badge={project.badge} />
                    <span className="truncate font-medium text-ink">{run.name}</span>
                    <span className="truncate text-caption text-muted">{project.name}</span>
                  </span>
                  <span className="text-caption text-muted">{comingTime(run.at)}</span>
                  <span className="text-end text-caption text-muted">{untilText(run.at)}</span>
                </span>
              </Row>
            );
          })}
        </RowList>
      ) : (
        <FootWords>No routine has a next run.</FootWords>
      )}
    </div>
  );
}
