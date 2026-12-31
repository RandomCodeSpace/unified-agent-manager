// The band at the foot of Home, beside the lowest lines of the list: the next routines, the calls of Background AI, or
// what a search looked at.
import { Row, RowList } from '@nodaic/ui';
import type { ReactNode } from 'react';
import type { NextRun, Project } from '../../api';
import { usePage } from '../../lib/page';
import { plural } from '../../lib/plural';
import { comingTime, untilText } from '../../lib/routines';
import { useMinuteTick } from '../common/primitives';
import { ProjectBadge } from '../common/status';
import type { ThreadList } from '../sidebar/useThreadList';
import { Button } from '../ui/button';

/** As the columns of the list: its words with the word before them, what can be done, and the end. */
const COLUMNS =
  'grid w-full grid-cols-[minmax(0,1fr)_11.5rem_4.5rem] items-center gap-x-4 @min-[81rem]:grid-cols-[minmax(0,48.75rem)_12.5rem_minmax(5.5rem,1fr)] @min-[81rem]:gap-x-6';

function FootWords({ children }: Readonly<{ children: ReactNode }>) {
  return <p className="flex min-h-10 items-center px-2 text-caption text-muted">{children}</p>;
}

/** The next two; a press opens the routines of the project, and the word before them all routines. */
function NextRoutines({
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

/** What a search looked at. */
export const searchedWords = ({ projects, sessions }: ThreadList) =>
  `Searched: the names of ${plural(sessions.length, 'thread')}, also settled and archived ones, their conversations, ${plural(projects.length, 'project')} and the settings.`;

export function HomeFoot({
  list,
  searches,
  failed,
  works,
  onRoutines,
  onAll,
}: Readonly<{
  list: ThreadList;
  /** The list has the result of a search. */
  searches: boolean;
  /** Why the search could not read the conversations. */
  failed?: string;
  /** The list has only the threads that work. */
  works: boolean;
  onRoutines: (projectId: string) => void;
  onAll: () => void;
}>) {
  const { projectOf, chosen, bare } = list;
  const nextRuns = usePage((s) => s.nextRuns);
  const background = usePage((s) => s.modelCalls?.background ?? 0);
  const loaded = usePage((s) => s.loaded);
  let words = '';
  if (searches) words = failed || searchedWords(list);
  else if (works && background > 0) words = `Background AI makes ${plural(background, 'call')} now.`;
  if (!words && (!loaded || bare)) return null;
  return (
    <div className="flex min-h-20 min-w-0 flex-col border-t border-hairline px-4">
      {words ? (
        <FootWords>{words}</FootWords>
      ) : (
        <NextRoutines
          runs={nextRuns
            .filter((run) => projectOf.has(run.project_id) && (!chosen || run.project_id === chosen.id))
            .slice(0, 2)}
          projectOf={projectOf}
          onRoutines={onRoutines}
          onAll={onAll}
        />
      )}
    </div>
  );
}
