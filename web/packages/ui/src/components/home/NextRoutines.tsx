// The next routines at the foot of Home, in the columns of the list.
import { RowsBand } from '@nodaic/ui';
import { memo } from 'react';
import type { NextRun, Project } from '../../api';
import { comingTime, untilText } from '../../lib/routines';
import { useMinuteTick } from '../common/primitives';
import { projectTile } from '../common/status';
import { Button } from '../ui/button';
import { FootPlace, FootWords } from './HomeFoot';

/** The next two; a press opens the routines of the project, and the word before them all routines. */
export const NextRoutines = memo(function NextRoutines({
  runs,
  projectOf,
  wide,
  onRoutines,
  onAll,
}: Readonly<{
  runs: readonly NextRun[];
  projectOf: ReadonlyMap<string, Project>;
  /** The width of the list beside a thread, as the list above has it. */
  wide: number;
  onRoutines: (projectId: string) => void;
  onAll: () => void;
}>) {
  useMinuteTick();
  if (!runs.length)
    return (
      <FootPlace>
        <div className="flex min-w-0 items-center">
          <Button size="sm" tone="neutral" className="-ml-0.75" onClick={onAll}>
            Next routines
          </Button>
          <FootWords>No routine has a next run.</FootWords>
        </div>
      </FootPlace>
    );
  return (
    <RowsBand
      label="Next routines"
      className="min-h-20"
      wide={wide}
      rows={runs.map((run) => {
        const { badge, name } = projectOf.get(run.project_id)!;
        return {
          id: run.routine_id,
          title: run.name,
          tile: projectTile(badge),
          detail: name,
          beside: comingTime(run.at),
          end: untilText(run.at),
        };
      })}
      onOpen={(id) => onRoutines(runs.find((run) => run.routine_id === id)!.project_id)}
      onOpenAll={onAll}
    />
  );
});
