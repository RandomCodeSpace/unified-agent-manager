// The search of Home: the list of threads with only what holds the words.
import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SearchResults } from '../../api';
import { sidebarTasks, threadTree } from '../../lib/tasks';
import { useLateCode } from '../../lib/useLateCode';
import { useApp, useCodeLost } from '../common/primitives';
import type { ThreadViews } from '../../lib/useThreadViews';
import type { WideList } from '../sidebar/items';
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

const nothing = () => undefined;
/** Until the code of the result is here, the list has the names that match. */
const SOON = {
  count: 0,
  note: '',
  failed: false,
  waits: true,
  hitOf: nothing,
  settingOf: nothing,
  projectOf: nothing,
  buttonsOf: nothing,
  onButton: nothing,
};

export function useSearch({
  query,
  list,
  wide,
  views,
}: {
  /** Without spaces at its ends; '' when nothing is searched. */
  query: string;
  list: ThreadList;
  wide: WideList;
  /** Makes the rows, once its code is here. */
  views: ThreadViews | null;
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
  const threads = useThreadSections({ sections: tree, projectOf, doing, wide, title: 'Threads' });
  const conversations = useConversations(query);

  if (!query) return null;
  if (!views) return { ...SOON, sections: threads };
  return views.searchResult({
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
}
