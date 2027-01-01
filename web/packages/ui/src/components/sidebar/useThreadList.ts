// The list of threads as data, for the sidebar and for Home: which threads it has, the cards that are open, and the rows.
import { useCallback, useMemo } from 'react';
import type { CustomModel, SessionSummary } from '../../api';
import { usePage } from '../../lib/page';
import {
  canSettle,
  filteredProject,
  groupTasks,
  isWorkingThread,
  needsYouNow,
  settledChildren,
  sidebarTasks,
  threadTree,
} from '../../lib/tasks';
import type { Only } from '../../lib/useListView';
import { flipShelf, useShelves } from '../../lib/useShelves';
import type { WideList } from './items';
import { NO_DOING, useThreadSections } from './threadRows';

const SHOWS = { you: needsYouNow, work: isWorkingThread, settle: canSettle };
const NONE: ReadonlySet<string> = new Set();

export function useThreadList({
  filter,
  only,
  shown,
  current,
  customModels,
  wide,
  stays = NONE,
}: {
  /** The project that the list is filtered to. */
  filter: string | null;
  only: Only;
  /** A list that is not on the screen has no use for what the threads do now. */
  shown: boolean;
  current?: string;
  customModels: readonly CustomModel[];
  wide?: WideList;
  /** These stay where `only` leaves them out: they were answered a moment ago. */
  stays?: ReadonlySet<string>;
}) {
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  const doing = usePage((s) => (shown ? s.doing : NO_DOING));
  const shelves = useShelves();
  const projectOf = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const chosen = filteredProject(projects, filter);
  const { active, settled } = useMemo(
    () => groupTasks(sidebarTasks(projects, sessions, filter, '')),
    [projects, sessions, filter],
  );
  const context = useMemo(() => sessions.filter((s) => projectOf.has(s.project_id)), [sessions, projectOf]);
  // Of the Threads this Project filter lists, as the cards' other children are.
  const settledKids = useMemo(() => settledChildren(settled), [settled]);
  /** The threads that `only` asks for. */
  const listed = useMemo(() => (only ? active.filter(SHOWS[only]) : active), [active, only]);
  // One that can settle stands with its children: they say what else is open.
  const rows = useMemo(() => {
    const ids = new Set(listed.map((s) => s.id));
    const child = (s: SessionSummary) => only === 'settle' && !!s.spawned_by && ids.has(s.spawned_by);
    return only ? active.filter((s) => ids.has(s.id) || stays.has(s.id) || child(s)) : active;
  }, [active, listed, only, stays]);
  const tree = useMemo(() => threadTree(rows, chosen || only ? context : undefined), [rows, chosen, context, only]);
  const scope = chosen ? chosen.id : 'all';
  const cards = useMemo(
    () => ({ closed: (id: string) => !!shelves[`${scope}:closed:${id}`], settled: settledKids }),
    [shelves, scope, settledKids],
  );
  const foldCard = useCallback((id: string) => flipShelf(`${scope}:closed:${id}`), [scope]);
  const sections = useThreadSections({
    sections: tree,
    projectOf,
    doing,
    customModels,
    current,
    wide,
    settles: only === 'settle',
    cards,
  });
  /** The first start: neither a project nor a thread. */
  const bare = !sessions.length && projects.every((p) => p.scratch);
  return useMemo(
    () => ({
      projects,
      sessions,
      bare,
      projectOf,
      chosen,
      active,
      listed,
      settled,
      tree,
      sections,
      scope,
      cards,
      foldCard,
      doing,
    }),
    [
      projects,
      sessions,
      bare,
      projectOf,
      chosen,
      active,
      listed,
      settled,
      tree,
      sections,
      scope,
      cards,
      foldCard,
      doing,
    ],
  );
}

export type ThreadList = ReturnType<typeof useThreadList>;
