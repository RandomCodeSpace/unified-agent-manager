import { Dialog, Row, RowArea, RowGroup, RowList, SearchFilter, SearchInput, Text } from '@nodaic/ui';
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  taskName,
  type CustomModel,
  type Project,
  type SearchResults,
  type SessionSummary,
} from '../../api';
import { usePage } from '../../lib/page';
import { sidebarTasks, threadTree } from '../../lib/tasks';
import { openAtTurn } from '../../lib/turnTarget';
import { useLateCode } from '../../lib/useLateCode';
import { PHONE } from '../../lib/phone';
import { useCodeLost, useMedia } from '../common/primitives';
import { ProjectBadge } from '../common/status';
import { KEY_HINTS, SearchProjects } from '../ProjectPicker';
import { useTaskActions } from '../taskActions';
import { uamText } from '../ui/uam';
import type { WorkspaceActions } from './controls';
import { ThreadRows, useThreadSections } from './threadRows';
import { POPUP } from '../../lib/overlays';

/** The pages of Settings name what can be found, and are read with the first word typed here; without them the search goes on. */
const loadHits = () => import('./settingHits');

/** The name matches the search shows; the status line counts the rest. */
const SPOTLIGHT_CAP = 50;

/** Words shorter than this search names only: a prefix that short matches nearly every conversation. */
const CONVERSATION_QUERY = 3;
/** And words shorter than this name nearly every setting. */
const SETTINGS_QUERY = 2;

/**
 * The Threads whose conversation holds the search words, under the name matches: the Copilot CLI's own index, read
 * once typing pauses, and the previous read is cancelled. A Thread `listed` there is not listed again.
 */
function ConversationHits({
  query,
  sessions,
  listed,
}: Readonly<{ query: string; sessions: SessionSummary[]; listed: ReadonlySet<string> }>) {
  const api = useApi();
  const a = useTaskActions();
  const q = query.trim();
  const [result, setResult] = useState<{ q: string; data?: SearchResults; error?: string } | null>(null);
  useEffect(() => {
    if (q.length < CONVERSATION_QUERY) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search(q, controller.signal).then(
        (data) => setResult({ q, data }),
        (err: unknown) => {
          if (!controller.signal.aborted) setResult({ q, error: describeError(err) });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, q]);
  if (q.length < CONVERSATION_QUERY) return null;
  const shown = result?.q === q ? result : null;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const found = shown?.data?.hits.filter((h) => byId.has(h.thread_id)) ?? [];
  const hits = found.filter((h) => !listed.has(h.thread_id));
  if (found.length > 0 && hits.length === 0) return null;
  let note = '';
  if (!shown) note = 'Searching conversations…';
  else if (shown.error) note = shown.error;
  else if (shown.data && !shown.data.available) note = shown.data.reason ?? '';
  else if (hits.length === 0) note = 'No conversation mentions it.';
  return (
    <RowList label="Matching conversations" className="mt-4">
      <RowGroup fixed title="In conversations">
        {note && (
          <li role="status" className="px-2">
            <Text as="span" size="s" tone={shown?.error ? 'danger' : 'neutral'}>
              {note}
            </Text>
          </li>
        )}
        {hits.map((h) => {
          const s = byId.get(h.thread_id)!;
          return (
            <Row
              key={h.thread_id}
              data-hit=""
              wrap
              detail={h.snippet.map((p, i) =>
                p.match ? (
                  <mark key={i} className="bg-transparent font-medium text-ink">
                    {p.text}
                  </mark>
                ) : (
                  <span key={i}>{p.text}</span>
                ),
              )}
              onClick={() => {
                if (h.turn) openAtTurn(s.id, h.turn, h.snippet);
                a.select(s.id);
              }}
            >
              {uamText(taskName(s))}
            </Row>
          );
        })}
      </RowGroup>
    </RowList>
  );
}

/** The Threads whose names match, as the list of threads shows them: a match stands in the card of the thread that started it. */
function NameHits({
  threads,
  sessions,
  projectOf,
  customModels,
  onOpen,
}: Readonly<{
  threads: SessionSummary[];
  sessions: SessionSummary[];
  projectOf: ReadonlyMap<string, Project>;
  customModels: readonly CustomModel[];
  onOpen: (id: string) => void;
}>) {
  const doing = usePage((s) => s.doing);
  const current = usePage((s) => s.selectedId) ?? undefined;
  const tree = useMemo(
    () =>
      threadTree(
        threads,
        sessions.filter((s) => projectOf.has(s.project_id)),
      ),
    [threads, sessions, projectOf],
  );
  const sections = useThreadSections({ sections: tree, projectOf, doing, customModels, current, title: 'Threads' });
  return (
    <ThreadRows
      label="Matching threads"
      fits
      sections={sections}
      projectOf={projectOf}
      customModels={customModels}
      current={current}
      onOpen={onOpen}
    />
  );
}

/** Search threads: the Projects, the Thread names and the conversations that hold the words. Closed, it starts empty. */
export const SearchDialog = memo(function SearchDialog({
  projects,
  sessions,
  projectOf,
  customModels,
  actions,
  chosen,
}: Readonly<{
  projects: Project[];
  sessions: SessionSummary[];
  projectOf: ReadonlyMap<string, Project>;
  customModels: readonly CustomModel[];
  actions: WorkspaceActions;
  /** The Project the sidebar is filtered to. */
  chosen: Project | null;
}>) {
  const { select } = useTaskActions();
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const phone = useMedia(PHONE);
  const scope = chosen
    ? 'Search threads, conversations and settings'
    : 'Search projects, threads, conversations and settings';
  const { searchOpen: spotlight, onSearchChange: setSpotlight } = actions;
  // A pick moves focus to the Thread it opens, not back to the search button.
  const [picked, setPicked] = useState(false);
  // Wait for the search dialog to return focus before opening another view.
  const afterSearch = useRef<(() => void) | null>(null);
  const leaveSearch = (run: () => void) => {
    afterSearch.current = run;
    setSpotlight(false);
  };
  const searching = !!query.trim();
  const settings = useLateCode(query.trim().length >= SETTINGS_QUERY && loadHits, useCodeLost());
  // The search, spotlight-style: the names that match (cut at SPOTLIGHT_CAP), then the conversations that hold the words.
  const named = useMemo(
    () =>
      spotlight && searching ? sidebarTasks(projects, sessions, actions.filter, query).slice(0, SPOTLIGHT_CAP) : [],
    [spotlight, searching, projects, sessions, actions.filter, query],
  );
  const spotlightBody = searching && (
    <>
      {/* It stays in the page, because a screen reader says only a change of its text. */}
      <output className="block px-2 not-empty:py-2">
        {!named.length && (
          <Text as="span" size="s" tone="neutral">
            No thread names match
          </Text>
        )}
      </output>
      {named.length > 0 && (
        <NameHits
          threads={named}
          sessions={sessions}
          projectOf={projectOf}
          customModels={customModels}
          onOpen={(id) => {
            select(id);
            setPicked(true);
            setSpotlight(false);
          }}
        />
      )}
      <ConversationHits
        query={query}
        sessions={chosen ? sessions.filter((s) => s.project_id === chosen.id) : sessions}
        listed={new Set(named.map((s) => s.id))}
      />
      {settings && (
        <settings.SettingHits
          query={query}
          onOpen={(page, setting) => leaveSearch(() => actions.onSettings({ page, setting }))}
        />
      )}
    </>
  );
  const pickProject = (id: string | null) => {
    actions.onFilter(id);
    if (id) setQuery('');
    search.current?.focus();
  };
  const searchKeys = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (event.nativeEvent.isComposing) return;
    if (target === search.current && event.key === 'Backspace' && !query && chosen) {
      event.preventDefault();
      pickProject(null);
      return;
    }
    const typing = target === search.current;
    if (typing ? event.key !== 'ArrowDown' && !(event.key === 'Enter' && searching) : event.key !== 'ArrowUp') return;
    const first = target.closest(POPUP)?.querySelector<HTMLElement>('[data-scope], [data-key], [data-hit]');
    if (!first || (!typing && target !== first)) return;
    // Up from the first row goes back to the words; the list has its other keys itself.
    event.preventDefault();
    if (!typing) search.current?.focus();
    else if (event.key === 'Enter') first.click();
    else first.focus();
  };

  return (
    <Dialog
      open={spotlight}
      onOpenChange={setSpotlight}
      onClosed={() => {
        setQuery('');
        setPicked(false);
        const run = afterSearch.current;
        afterSearch.current = null;
        run?.();
      }}
      finalFocus={picked ? false : undefined}
      aria-label="Search threads"
      hints={KEY_HINTS}
      search={
        <SearchInput
          ref={search}
          label="Search threads"
          filter={
            chosen ? (
              <SearchFilter
                label={chosen.name}
                mark={<ProjectBadge badge={chosen.badge} />}
                onRemove={() => pickProject(null)}
              />
            ) : undefined
          }
          placeholder={phone ? (chosen ? 'Search' : 'Search all') : scope}
          aria-description={scope}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={searchKeys}
        />
      }
      results={{
        onKeyDown: searchKeys,
        // On bubble, after the row's own click: closed in capture, the dialog can unmount before the row hears it.
        onClick: (e) => {
          if (!(e.target as Element).closest('[data-hit]')) return;
          setPicked(true);
          setSpotlight(false);
        },
      }}
    >
      <RowArea>
        {spotlight && (
          <SearchProjects
            projects={projects}
            query={query}
            filter={chosen?.id ?? null}
            onPick={pickProject}
            onEdit={(p) => leaveSearch(() => actions.onEditProject(p))}
            onRoutines={(p) => leaveSearch(() => actions.onRoutines(p))}
          />
        )}
        {spotlightBody}
      </RowArea>
    </Dialog>
  );
});
