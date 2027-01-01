// The head of Home: the projects that the list has, its title, and what can be done with the list as a whole.
import { ChevronDown, Layers, SquarePen } from 'lucide-react';
import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionSummary } from '../../api';
import { endedUnread, needsYouNow } from '../../lib/tasks';
import { HomeNotices } from '../app/PageNotices';
import { ProjectBadge } from '../common/status';
import type { WorkspaceActions } from '../sidebar/controls';
import type { ThreadList } from '../sidebar/useThreadList';
import { Button } from '../ui/button';
import { ButtonPopover, useWindows } from '../ui/late';

/** Marks the threads of the list that ended, and were not opened since, as read; `ended` is how many these are. */
export function useMarkRead(active: readonly SessionSummary[], onNotice: (notice: string) => void) {
  const api = useApi();
  const ids = useMemo(() => active.filter(endedUnread).map((s) => s.id), [active]);
  const markRead = useCallback(
    () => void api.markRead(ids).catch((e: unknown) => onNotice(`Could not mark as read: ${describeError(e)}`)),
    [api, ids, onNotice],
  );
  return useMemo(() => ({ ended: ids.length, markRead }), [ids, markRead]);
}

/** The projects: a press filters the list, and beside each stand its routines, its page on the web and its settings. */
export const ProjectMenu = memo(function ProjectMenu({
  list: { projects, sessions, chosen, bare },
  actions: { onFilter, onEditProject, onRoutines },
  narrow,
}: Readonly<{
  list: ThreadList;
  actions: WorkspaceActions;
  /** On a narrow page it is only its mark, and it has what stands elsewhere on a wide one. */
  narrow?: ReturnType<typeof useMarkRead> & { onAllRoutines: () => void };
}>) {
  const [open, setOpen] = useState(false);
  const windows = useWindows(open, open, () => setOpen(false));
  const name = chosen?.name ?? 'All projects';
  const mark = chosen ? <ProjectBadge badge={chosen.badge} /> : <Layers />;
  const then = (run: () => void) => {
    setOpen(false);
    // The page that opens now gives it the focus back.
    document.getElementById('projects')?.focus();
    run();
  };
  if (bare) return null;
  return (
    <ButtonPopover
      open={open}
      onOpenChange={setOpen}
      aria-label="Projects"
      side="bottom"
      align={narrow ? 'end' : 'start'}
      className="w-[28rem] max-w-[calc(100vw-1.5rem)]"
      button={
        narrow ? (
          <Button id="projects" size="icon" tone="neutral" aria-label={`Projects: ${name}`} className="ml-auto">
            {mark}
          </Button>
        ) : (
          <Button
            id="projects"
            size="xs"
            tone="neutral"
            aria-label={`Projects: ${name}`}
            className="-ml-1.5 max-w-full self-start"
          >
            {mark}
            <span className="truncate">{name}</span>
            <ChevronDown />
          </Button>
        )
      }
    >
      {windows && (
        <windows.ProjectList
          projects={projects}
          chosen={chosen?.id ?? null}
          need={(id) => sessions.filter((s) => (!id || s.project_id === id) && needsYouNow(s)).length}
          onPick={(id) => then(() => onFilter(id))}
          onEdit={(p) => then(() => onEditProject(p))}
          onRoutines={(p) => then(() => onRoutines(p))}
          narrow={
            narrow && {
              ended: narrow.ended,
              markRead: () => then(narrow.markRead),
              onAllRoutines: () => then(narrow.onAllRoutines),
            }
          }
        />
      )}
    </ButtonPopover>
  );
});

/** The line of the projects, the title and the buttons, as the head of a thread has them. */
export function HomeHead({
  scope,
  title,
  count,
  children,
}: Readonly<{ scope?: ReactNode; title: string; count?: number; children?: ReactNode }>) {
  return (
    <header className="flex min-w-0 items-end gap-2 border-b border-hairline px-6 pb-2.5">
      <div className="flex min-w-0 flex-1 flex-col">
        {scope}
        <h1 className="truncate text-heading text-ink">
          {title}
          {count !== undefined && (
            <>
              {' '}
              <span className="font-medium text-muted tabular-nums">{count}</span>
            </>
          )}
        </h1>
      </div>
      <div className="flex min-h-7 items-center gap-2 empty:hidden">
        <HomeNotices />
      </div>
      {children}
    </header>
  );
}

/** On a narrow page the counts have the place of the title, which only a screen reader is told. */
export function NarrowHead({ title, count }: Readonly<{ title: string; count?: number }>) {
  return (
    <>
      <div className="flex flex-col gap-1.5 px-4.5 pb-1.5 empty:hidden">
        <HomeNotices />
      </div>
      <h1 className="sr-only">{count === undefined ? title : `${title} ${count}`}</h1>
    </>
  );
}

/** Beside the title: what waits in other projects, Mark as read and New thread. */
export const HomeTools = memo(function HomeTools({
  actions: { only, onOnly, onFilter, onNewTask },
  list: { sessions, chosen, projectOf },
  read: { ended, markRead },
  start,
}: Readonly<{
  actions: WorkspaceActions;
  list: ThreadList;
  read: ReturnType<typeof useMarkRead>;
  /** Whether New thread can be pressed; none where it stands on the page itself. */
  start: boolean | undefined;
}>) {
  const elsewhere = chosen
    ? sessions.filter((s) => s.project_id !== chosen.id && projectOf.has(s.project_id) && needsYouNow(s)).length
    : 0;
  return (
    <>
      {elsewhere > 0 && (
        <Button
          size="sm"
          onClick={() => {
            onFilter(null);
            onOnly('you');
          }}
        >
          {elsewhere === 1 ? '1 needs you' : `${elsewhere} need you`} in other projects
        </Button>
      )}
      {ended > 0 && !only && (
        <Button size="sm" tone="neutral" onClick={markRead}>
          Mark {ended} as read
        </Button>
      )}
      {start !== undefined && (
        <Button variant="primary" disabled={!start} onClick={onNewTask}>
          <SquarePen aria-hidden="true" />
          New thread
        </Button>
      )}
    </>
  );
});
