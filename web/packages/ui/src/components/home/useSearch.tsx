// The search of Home: the list of threads with only what holds the words.
import type { RowButtons, RowSection } from '@nodaic/ui';
import { useEffect, useMemo, useState } from 'react';
import type { SessionSummary } from '../../api';
import { useApi } from '../../ApiContext';
import { sidebarTasks, threadGroups } from '../../lib/tasks';
import { useLateCode } from '../../lib/useLateCode';
import { useApp, useCodeLost } from '../common/primitives';
import type { PageCode } from '../../lib/usePageCode';
import type { ThreadViews } from '../../lib/useThreadViews';
import { rowsIn, type WideList } from '../sidebar/items';
import { useThreadSections } from '../sidebar/threadRows';
import type { ThreadList } from '../sidebar/useThreadList';
import type { Conversations } from './searchResult';

/** Without the pages of Settings the search goes on. */
const loadHits = () => import('./settingHits');

/** The name matches the search shows; the title counts them all. */
const SPOTLIGHT_CAP = 50;
/** Words shorter than this search names only: a prefix that short matches nearly every conversation. */
const CONVERSATION_QUERY = 3;
/** And words shorter than this name nearly every setting. */
const SETTINGS_QUERY = 2;

/** The conversations that hold the words. Null while there is nothing to read. */
function useConversations(query: string, read: ThreadViews['readConversations'] | undefined): Conversations | null {
  const api = useApi();
  const [result, setResult] = useState<(Conversations & { query: string }) | null>(null);
  const wanted = query.length >= CONVERSATION_QUERY;
  useEffect(() => (wanted && read ? read(api, query, setResult) : undefined), [api, query, wanted, read]);
  if (!wanted) return null;
  return result?.query === query ? result : { waits: true };
}

const nothing = () => undefined;
/** Until the code of the result is here, the list has the names that match. */
const SOON = {
  count: 0,
  note: '',
  looked: '',
  waits: true,
  again: undefined,
  projectOf: nothing,
  onOpen: nothing,
  buttonsOf: (_: string, own: RowButtons) => own,
  onButton: nothing,
};

/** The first row that the words found: not a parent in `threads` that only says where its child stands. */
function firstFound(sections: readonly RowSection[], threads: readonly RowSection[], named: readonly SessionSummary[]) {
  const names = new Set(named.map((s) => s.id));
  const around = new Set(
    threads.flatMap(({ rows }) => rowsIn(rows).map(({ id }) => id)).filter((id) => !names.has(id)),
  );
  return sections.flatMap(({ rows }) => rowsIn(rows)).find(({ id }) => !around.has(id))?.id;
}

export function useSearch({
  query,
  list,
  wide,
  code: { views, viewsFailed, retryViews, onSearchWaits },
}: {
  /** Without spaces at its ends; '' when nothing is searched. */
  query: string;
  list: ThreadList;
  wide: WideList;
  /** Makes the rows, once it is here. */
  code: PageCode;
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
      threadGroups(
        named.slice(0, SPOTLIGHT_CAP),
        sessions.filter((s) => projectOf.has(s.project_id)),
      ),
    [named, sessions, projectOf],
  );
  const threads = useThreadSections({ sections: tree, projectOf, doing, wide, title: 'Threads' });
  const conversations = useConversations(query, views?.readConversations);
  const waits = !!query && !views;
  useEffect(() => {
    if (!waits) return;
    onSearchWaits(true);
    return () => onSearchWaits(false);
  }, [waits, onSearchWaits]);

  if (!query) return null;
  if (!views) {
    const soon = { ...SOON, sections: threads, first: firstFound(threads, threads, named) };
    if (!viewsFailed) return soon;
    return { ...soon, waits: false, count: named.length, note: 'The search did not load in full.', again: retryViews };
  }
  const result = views.searchResult({
    query,
    list,
    named,
    threads,
    conversations,
    hits: hits?.settingHits,
    settings,
    meta,
    columns: wide.columns,
  });
  return { ...result, first: firstFound(result.sections, threads, named) };
}
