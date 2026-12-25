import { Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, taskName, type Project, type SearchResults, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { sidebarTasks, threadTree } from '../../lib/tasks';
import { openAtTurn } from '../../lib/turnTarget';
import { useLateCode } from '../../lib/useLateCode';
import { useCodeLost } from '../common/primitives';
import { ProjectBadge } from '../common/status';
import { KeyHints, SearchProjects } from '../ProjectPicker';
import { useTaskActions } from '../taskActions';
import { Button, rowClass as baseRowClass } from '../ui/button';
import { CommandDialog } from '../ui/dialog';
import { uamText } from '../ui/uam';
import type { WorkspaceActions } from './controls';
import { NAV, onListKeyDown } from './keys';
import { ThreadLists, type RenderRow } from './tree';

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
    <section aria-label="In conversations" className="mt-4 flex flex-col gap-1">
      <h2 className="px-2 py-1 text-caption text-muted">In conversations</h2>
      {note && (
        <p role="status" className={cn('px-2 text-caption', shown?.error ? 'text-error' : 'text-muted')}>
          {note}
        </p>
      )}
      {hits.length > 0 && (
        <ul className="flex flex-col gap-1 animate-fade-in">
          {hits.map((h) => {
            const s = byId.get(h.thread_id)!;
            return (
              <li key={h.thread_id}>
                <button
                  type="button"
                  data-hit=""
                  onClick={() => {
                    const found = h.snippet.flatMap((p) => (p.match ? [p.text] : []));
                    if (h.turn) openAtTurn(s.id, h.turn, found);
                    a.select(s.id);
                  }}
                  className={cn(
                    baseRowClass,
                    'flex-col items-stretch gap-0.5 px-2.5 py-2 text-caption focus-visible:-outline-offset-2',
                  )}
                >
                  <span className="truncate text-ui text-ink">{uamText(taskName(s))}</span>
                  <span className="line-clamp-2 text-muted">
                    {h.snippet.map((p, i) =>
                      p.match ? (
                        <mark key={i} className="bg-transparent font-medium text-ink">
                          {p.text}
                        </mark>
                      ) : (
                        <span key={i}>{p.text}</span>
                      ),
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Search threads: the Projects, the Thread names and the conversations that hold the words. Closed, it starts empty. */
export function SearchDialog({
  projects,
  sessions,
  context,
  selectedId,
  actions,
  chosen,
  renderThread,
}: Readonly<{
  projects: Project[];
  sessions: SessionSummary[];
  /** The Threads of the Projects shown, for the creators of the matches. */
  context: SessionSummary[];
  selectedId: string | null;
  actions: WorkspaceActions;
  /** The Project the sidebar is filtered to. */
  chosen: Project | null;
  /** The list's own row, so a match looks and acts as it does there. */
  renderThread: RenderRow;
}>) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const { searchOpen: spotlight, onSearchChange: setSpotlight } = actions;
  // A pick moves focus to the Thread it opens, not back to the search button.
  const picked = useRef(false);
  // Wait for the search dialog to return focus before opening another view.
  const afterSearch = useRef<(() => void) | null>(null);
  const leaveSearch = (run: () => void) => {
    afterSearch.current = run;
    setSpotlight(false);
  };
  const searching = !!query.trim();
  const settings = useLateCode(query.trim().length >= SETTINGS_QUERY && loadHits, useCodeLost());
  const matches = useMemo(
    () => (spotlight && searching ? sidebarTasks(projects, sessions, actions.filter, query) : []),
    [spotlight, searching, projects, sessions, actions.filter, query],
  );

  // The search, spotlight-style: the names that match (cut at SPOTLIGHT_CAP), then the conversations that hold the words.
  const named = searching ? matches.slice(0, SPOTLIGHT_CAP) : [];
  const spotlightBody = searching && (
    <>
      <h2 className="px-2 py-2 text-caption font-medium text-muted" aria-live="polite">
        {matches.length ? 'Threads' : 'No thread names match'}
      </h2>
      <ThreadLists
        label="Matching threads"
        sections={threadTree(named, context)}
        render={renderThread}
        selectedId={selectedId}
      />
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
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      !(target === search.current && event.key === 'Enter' && searching)
    ) {
      if (target.closest('[data-task-row]')) onListKeyDown(event);
      return;
    }
    const results = target.closest('[data-popup]')?.querySelectorAll<HTMLElement>(`[data-scope], ${NAV}, [data-hit]`);
    if (!results?.length) return;
    event.preventDefault();
    if (event.key === 'Enter') return results[0].click();
    const index = Array.from(results).indexOf(target);
    if (event.key === 'ArrowUp' && index <= 0) search.current?.focus();
    else results[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  };

  return (
    <CommandDialog
      open={spotlight}
      onOpenChange={setSpotlight}
      onClosed={() => {
        setQuery('');
        picked.current = false;
        const run = afterSearch.current;
        afterSearch.current = null;
        run?.();
      }}
      initialFocus={search}
      finalFocus={() => !picked.current}
      label="Search threads"
    >
      <div className="flex items-center gap-2 border-b border-hairline px-3 text-muted">
        <Search aria-hidden="true" className="size-4 shrink-0" />
        {chosen && (
          <Button
            size="xs"
            className="max-w-[42%] bg-tint-selected text-ink"
            aria-label={`Clear project filter: ${chosen.name}`}
            onClick={() => pickProject(null)}
          >
            <ProjectBadge badge={chosen.badge} />
            <span className="truncate">{chosen.name}</span>
            <X />
          </Button>
        )}
        <input
          ref={search}
          type="search"
          aria-label="Search threads"
          placeholder={
            chosen
              ? 'Search threads, conversations and settings'
              : 'Search projects, threads, conversations and settings'
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={searchKeys}
          className="text-ellipsis h-11 min-w-0 w-full bg-transparent text-ui text-ink outline-none placeholder:text-muted forced-edge"
        />
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the rows are buttons; this relays arrow keys and closes the search once one opens its Thread. */}
      <div
        className="max-h-[min(60dvh,32rem)] overflow-y-auto overscroll-contain p-2 empty:hidden"
        onKeyDown={searchKeys}
        // On bubble, after the row's own click: closed in capture, the dialog can unmount before the row hears it.
        onClick={(e) => {
          if (!(e.target as Element).closest('[data-nav], [data-hit]')) return;
          picked.current = true;
          setSpotlight(false);
        }}
      >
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
      </div>
      <KeyHints />
    </CommandDialog>
  );
}
