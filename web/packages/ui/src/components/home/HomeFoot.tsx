// The band at the foot of Home, beside the lowest lines of the list: the next routines, the calls of Background AI, or
// what a search looked at.
import { memo, useMemo, type ReactNode } from 'react';
import { usePage } from '../../lib/page';
import { plural } from '../../lib/plural';
import type { ThreadViews } from '../../lib/useThreadViews';
import type { ThreadList } from '../sidebar/useThreadList';

export function FootWords({ children }: Readonly<{ children: ReactNode }>) {
  return <p className="flex min-h-10 items-center px-2 text-caption text-muted">{children}</p>;
}

export const FootPlace = ({ children }: Readonly<{ children?: ReactNode }>) => (
  <div className="flex min-h-20 min-w-0 flex-col border-t border-hairline px-4">{children}</div>
);

/** What a search looked at. */
export const searchedWords = ({ projects, sessions }: ThreadList) =>
  `Searched: the names of ${plural(sessions.length, 'thread')}, also settled and archived ones, their conversations, ${plural(projects.length, 'project')} and the settings.`;

export const HomeFoot = memo(function HomeFoot({
  views,
  list,
  side,
  searches,
  failed,
  works,
  onRoutines,
  onAll,
}: Readonly<{
  /** The code that comes after the page: until then the place of the routines is empty. */
  views: ThreadViews | null;
  list: ThreadList;
  /** The width of the list beside a thread. */
  side: number;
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
  const runs = useMemo(
    () =>
      nextRuns.filter((run) => projectOf.has(run.project_id) && (!chosen || run.project_id === chosen.id)).slice(0, 2),
    [nextRuns, projectOf, chosen],
  );
  let words = '';
  if (searches) words = failed || searchedWords(list);
  else if (works && background > 0) words = `Background AI makes ${plural(background, 'call')} now.`;
  if (!words && (!loaded || bare)) return null;
  return (
    <>
      {(words || !views) && <FootPlace>{words && <FootWords>{words}</FootWords>}</FootPlace>}
      {views && loaded && !bare && (
        <div className="contents" hidden={!!words}>
          <views.NextRoutines runs={runs} projectOf={projectOf} wide={side} onRoutines={onRoutines} onAll={onAll} />
        </div>
      )}
    </>
  );
});
