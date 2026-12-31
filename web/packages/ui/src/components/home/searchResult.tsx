// What the search of Home found, as rows: first the projects and the names of threads, then the conversations, from the
// index of the Copilot CLI, and the settings.
import type { RowItem, RowSection } from '@nodaic/ui';
import { Clock, Settings as SettingsIcon } from 'lucide-react';
import type { Meta, SearchResults, SessionSummary, Settings } from '../../api';
import { plural } from '../../lib/plural';
import { searchProjects, taskStatus } from '../../lib/tasks';
import { projectTile } from '../common/status';
import type { WorkspaceActions } from '../sidebar/controls';
import { threadItem } from '../sidebar/items';
import type { ThreadList } from '../sidebar/useThreadList';
import type { settingHits } from './settingHits';

const PROJECT = 'project:';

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

/** The buttons beside a project. */
const PROJECT_BUTTONS = [
  { value: 'routines', label: 'Routines', icon: <Clock /> },
  { value: 'settings', label: 'Settings', icon: <SettingsIcon /> },
] as const;

export function searchResult({
  query,
  list,
  named,
  threads,
  conversations,
  hits,
  settings,
  meta,
  columns,
}: {
  query: string;
  list: ThreadList;
  /** The threads whose names match, and the rows of the first of them. */
  named: readonly SessionSummary[];
  threads: readonly RowSection[];
  conversations: { data?: SearchResults; error?: string; waits?: boolean } | null;
  hits: typeof settingHits | undefined;
  settings: Settings;
  meta: Meta | null;
  columns: boolean;
}) {
  const { projects, sessions, chosen } = list;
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
  const inSettings = hits?.(query, settings, meta) ?? [];
  if (inSettings.length)
    sections.push({
      id: 'settings',
      title: 'Settings',
      count: String(inSettings.length),
      rows: inSettings.map(({ row }) => (columns ? row : { ...row, wide: undefined })),
    });
  const place = (id: string) => places.find((p) => PROJECT + p.id === id);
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
    projectOf: place,
    buttonsOf: (id: string) => place(id) && PROJECT_BUTTONS,
    /** Whether the press was for a project, which it then does. */
    onButton: (value: string, id: string, { onRoutines, onEditProject }: WorkspaceActions) => {
      const project = place(id);
      if (!project) return false;
      if (value === 'routines') onRoutines(project);
      else onEditProject(project);
      return true;
    },
  };
}
