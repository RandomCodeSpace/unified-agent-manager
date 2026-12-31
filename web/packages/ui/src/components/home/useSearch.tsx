// The search of Home: the list of threads with only what holds the words. First the projects and the names of threads,
// then the conversations, from the index of the Copilot CLI, and the settings.
import type { RowItem, RowSection } from '@nodaic/ui';
import { Clock, Settings as SettingsIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SearchResults, type SessionSummary } from '../../api';
import { plural } from '../../lib/plural';
import { searchProjects, sidebarTasks, taskStatus, threadTree } from '../../lib/tasks';
import { useLateCode } from '../../lib/useLateCode';
import { useApp, useCodeLost } from '../common/primitives';
import { projectTile } from '../common/status';
import type { WorkspaceActions } from '../sidebar/controls';
import { threadItem, type WideList } from '../sidebar/items';
import { useThreadSections } from '../sidebar/threadRows';
import type { ThreadList } from '../sidebar/useThreadList';

/** Without the pages of Settings the search goes on. */
const loadHits = () => import('./settingHits');

/** The name matches the search shows; the title counts them all. */
const SPOTLIGHT_CAP = 50;
/** Words shorter than this search names only: a prefix that short matches nearly every conversation. */
const CONVERSATION_QUERY = 3;
/** And words shorter than this name nearly every setting. */
const SETTINGS_QUERY = 2;

const PROJECT = 'project:';

/** The conversations that hold the words, read once typing pauses; the previous read is cancelled. Null while there is nothing to read. */
function useConversations(query: string): { data?: SearchResults; error?: string; waits?: boolean } | null {
  const api = useApi();
  const [result, setResult] = useState<{ query: string; data?: SearchResults; error?: string } | null>(null);
  const wanted = query.length >= CONVERSATION_QUERY;
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search(query, controller.signal).then(
        (data) => setResult({ query, data }),
        (err: unknown) => {
          if (!controller.signal.aborted) setResult({ query, error: describeError(err) });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, query, wanted]);
  if (!wanted) return null;
  return result?.query === query ? result : { waits: true };
}

/** A thread whose conversation has the words: with its project and state, and the words where they stand. */
function conversationRow(
  s: SessionSummary,
  hit: SearchResults['hits'][number],
  { projectOf, doing }: ThreadList,
  columns: boolean,
): RowItem {
  const project = projectOf.get(s.project_id);
  const row = threadItem(s, { project, doing: doing[s.id], columns });
  const { state } = row;
  const passage = hit.snippet.map((part) => part.text).join('');
  const put = s.stage && s.stage !== 'active' ? `, ${taskStatus(s, false).label.toLowerCase()}` : '';
  if (columns) return { ...row, ...(!state && { detail: `${project?.name}${put}` }), wide: { lines: [passage] } };
  // On a narrow page the words have the second line, with the point of the state before them.
  return { ...row, signs: [], meter: undefined, ...(state ? { wide: { lines: [passage] } } : { detail: passage }) };
}

export function useSearch({
  query,
  list,
  wide,
  current,
}: {
  /** Without spaces at its ends; '' when nothing is searched. */
  query: string;
  list: ThreadList;
  wide: WideList;
  current?: string;
}) {
  const { projects, sessions, projectOf, chosen, doing } = list;
  const { settings, meta } = useApp();
  const hits = useLateCode(query.length >= SETTINGS_QUERY && loadHits, useCodeLost());
  const named = useMemo(
    () => (query ? sidebarTasks(projects, sessions, chosen?.id ?? null, query) : []),
    [query, projects, sessions, chosen],
  );
  const tree = useMemo(
    () =>
      threadTree(
        named.slice(0, SPOTLIGHT_CAP),
        sessions.filter((s) => projectOf.has(s.project_id)),
      ),
    [named, sessions, projectOf],
  );
  const threads = useThreadSections({ sections: tree, projectOf, doing, current, wide, title: 'Threads' });
  const conversations = useConversations(query);

  if (!query) return null;
  const { columns } = wide;
  const sections: RowSection[] = [];
  const places = projects.length && !chosen ? searchProjects(projects, query) : [];
  if (places.length)
    sections.push({
      id: 'projects',
      title: 'Projects',
      count: String(places.length),
      rows: places.map((p) => ({
        id: PROJECT + p.id,
        title: p.name,
        tile: projectTile(p.badge),
        detail:
          columns || p.scratch ? plural(sessions.filter((one) => one.project_id === p.id).length, 'thread') : p.dir,
        ...(columns && { wide: { lines: [p.scratch ? '' : p.dir] as const } }),
      })),
    });
  if (named.length)
    sections.push(
      ...threads.map((section) => (section.id === 'threads' ? { ...section, count: String(named.length) } : section)),
    );
  const listed = new Set(named.map((s) => s.id));
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const inScope = conversations?.data?.hits.filter((hit) => {
    const s = byId.get(hit.thread_id);
    return !!s && (!chosen || s.project_id === chosen.id);
  });
  const found = inScope?.filter((hit) => !listed.has(hit.thread_id)) ?? [];
  if (found.length)
    sections.push({
      id: 'conversations',
      title: 'In conversations',
      count: String(found.length),
      rows: found.map((hit) => conversationRow(byId.get(hit.thread_id)!, hit, list, columns)),
    });
  const inSettings = hits?.settingHits(query, settings, meta) ?? [];
  if (inSettings.length)
    sections.push({
      id: 'settings',
      title: 'Settings',
      count: String(inSettings.length),
      rows: inSettings.map(({ row }) => (columns ? row : { ...row, wide: undefined })),
    });
  let note = '';
  if (conversations?.waits) note = 'Searching conversations…';
  else if (conversations?.error) note = conversations.error;
  else if (conversations?.data && !conversations.data.available) note = conversations.data.reason ?? '';
  return {
    sections,
    count: places.length + named.length + found.length + inSettings.length,
    note,
    failed: !!conversations?.error,
    waits: !!conversations?.waits,
    hitOf: (id: string) => found.find((hit) => hit.thread_id === id),
    settingOf: (id: string) => inSettings.find(({ row }) => row.id === id),
    projectOf: (id: string) => places.find((p) => PROJECT + p.id === id),
  };
}

/** The buttons beside a project that the search found. */
export const PROJECT_BUTTONS = [
  { value: 'routines', label: 'Routines', icon: <Clock /> },
  { value: 'settings', label: 'Settings', icon: <SettingsIcon /> },
] as const;

/** Whether the press was for a project, which it then does. */
export function onProjectButton(
  value: string,
  project: ReturnType<ThreadList['projectOf']['get']>,
  { onRoutines, onEditProject }: WorkspaceActions,
): boolean {
  if (!project) return false;
  if (value === 'routines') onRoutines(project);
  else onEditProject(project);
  return true;
}
