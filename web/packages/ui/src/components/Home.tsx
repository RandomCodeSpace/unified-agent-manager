// Home and Search: the list of threads in the full width of the page. It is the list that stands beside a thread, with
// its rows continued to the right, so no row moves when a thread opens or Home comes back.
import type { RowsControl } from '@nodaic/ui';
import {
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { inReach } from '../lib/behind';
import { cn } from '../lib/cn';
import { openRow } from '../lib/draftRows';
import { usePage } from '../lib/page';
import { plural } from '../lib/plural';
import { threadGroups } from '../lib/tasks';
import { PaneContext, usePane } from '../lib/shownPane';
import { ALL_ROUTINES } from '../lib/useHashRoute';
import type { Only } from '../lib/useListView';
import type { useCatalog } from '../lib/useMeta';
import type { PageCode } from '../lib/usePageCode';
import type { useUnsavedGuard } from '../lib/useUnsavedGuard';
import type { ThreadViews } from '../lib/useThreadViews';
import { useVisit } from '../lib/visit';
import { HomeFoot } from './home/HomeFoot';
import { HomeNews, newsOf } from './home/HomeNews';
import { HomeRows, SIDE } from './home/HomeRows';
import { HomeHead, HomeTools, NarrowHead, ProjectMenu, useMarkRead } from './home/HomeHead';
import { NoList } from './home/NoList';
import { useAnswers } from './home/useAnswers';
import { useListRoom } from './home/useListRoom';
import { SearchField } from './home/SearchField';
import { useSearch } from './home/useSearch';
import type { WorkspaceActions } from './sidebar/controls';
import { Button } from './ui/button';
import { rowsIn, type WideList } from './sidebar/items';
import { ListFoot, ListHead, Tally } from './sidebar/parts';
import { useThreadSections } from './sidebar/threadRows';
import { useThreadList, type ThreadList } from './sidebar/useThreadList';
import { useTaskActions } from './taskActions';

const TITLES = {
  you: (n: number) => (n === 1 ? '1 thread needs you' : `${n} threads need you`),
  work: (n: number) => (n === 1 ? '1 thread works' : `${n} threads work`),
  settle: (n: number) => `${n} can settle`,
};

/** What the list has now, and how many of them where the words do not say it. */
function titleOf({
  loaded,
  starts,
  only,
  query,
  search,
  list: { active, listed },
}: {
  loaded: boolean;
  /** There is no thread yet. */
  starts: boolean;
  only: Only;
  query: string;
  search: ReturnType<typeof useSearch>;
  list: ThreadList;
}): [string, number?] {
  if (!loaded) return ['Loading threads…'];
  if (search?.count) return [`${plural(search.count, 'result')} for “${query}”`];
  if (search) return [`${search.waits ? 'Searching for' : 'Nothing found for'} “${query}”`];
  if (starts) return ['Start your first thread'];
  // After the last answer the list still has its row.
  if (only && listed.length) return [TITLES[only](listed.length)];
  return !only && active.length ? ['All threads', active.length] : ['Nothing needs you'];
}

/** The question about unsaved work, in the row of its thread. Another view, or a row that is gone, takes it away. */
function useRowQuestion(
  { target, onClose, onConfirm }: ReturnType<typeof useUnsavedGuard>['rowGuard'],
  order: readonly string[] | null,
  views: ThreadViews | null,
) {
  const asking = target && order?.includes(target.id) ? target : null;
  const lost = !!target && !asking;
  const close = useEffectEvent(() => {
    if (target) onClose();
  });
  useEffect(() => {
    if (lost) close();
  }, [lost]);
  useEffect(() => () => close(), []);
  return {
    contentOf: () => asking && views && <views.SettleQuestion target={asking} onKeep={onClose} onConfirm={onConfirm} />,
    opened: asking && views ? asking.id : null,
    onOpenedChange: onClose,
  };
}

/** The result that Enter opens: the first one, until the arrow keys choose another one. */
function useMarked(order: readonly string[], search: { first?: string } | null, onType: (words: string) => void) {
  const [chose, choose] = useState<string>();
  const type = (words: string) => {
    onType(words);
    choose(undefined);
  };
  const moved = !!search && !!chose && order.includes(chose);
  return { marked: moved ? chose : search?.first, moved, choose, type };
}

/** What another view ends, so that the next visit starts without it. Nobody sees it, so it waits for that view. */
function useEnd(shown: boolean, end: () => void) {
  const ends = useEffectEvent(end);
  useEffect(() => {
    if (!shown) startTransition(() => ends());
  }, [shown]);
}

/**
 * Whether the list had a row since Home showed. The draft of a first thread has one: the list is there for it, and for its
 * Undo, until another view shows.
 */
function useListed(has: boolean) {
  const [listed, setListed] = useState(has);
  if (has && !listed) setListed(true);
  return [listed, () => setListed(has)] as const;
}

/** The settled threads as the rows of the list itself. */
function useRested(
  { settled, sessions, projectOf, doing, cards, fresh }: ThreadList,
  shown: boolean,
  wide: WideList | undefined,
  customModels: ReturnType<typeof useCatalog>['customModels'],
) {
  const sections = useMemo(() => (shown ? threadGroups(settled, sessions) : NO_BRANCHES), [shown, settled, sessions]);
  return useThreadSections({ sections, projectOf, doing, customModels, title: 'Settled', wide, cards, fresh });
}

/** What the keyboard does in a search. */
const SearchKeys = ({ marked }: { marked: boolean }) => (
  <p className="pb-0.5 text-caption text-muted pointer-coarse:hidden">
    {marked ? 'Enter opens the marked one, ↑ and ↓ choose, Esc goes back' : 'Esc goes back'}
  </p>
);

/** What a search could not read, and the way to ask for it again. */
const SearchNote = ({ note, again }: Pick<NonNullable<ReturnType<typeof useSearch>>, 'note' | 'again'>) => (
  <>
    {note}
    {again && (
      <Button size="xs" className="ml-2" onClick={again}>
        Try again
      </Button>
    )}
  </>
);
const NO_BRANCHES = { pinned: [], others: [] };
const NO_STAYS: ReadonlySet<string> = new Set();

export const Home = memo(function Home({
  shown,
  catalog: { meta, customModels },
  actions,
  code,
  question,
  rail,
  phone,
  takeFocusRef,
  onStart,
  onRoutines,
  onNotice,
}: Readonly<{
  /** Behind another view it stays ready (components/app/Resting.tsx). */
  shown: boolean;
  catalog: ReturnType<typeof useCatalog>;
  actions: WorkspaceActions;
  /** The code that comes after the page. */
  code: PageCode;
  /** Asks in its row before Settle or Archive takes away work that is saved nowhere else. */
  question: ReturnType<typeof useUnsavedGuard>['rowGuard'];
  /** The rail is beside it: the sidebar is closed. */
  rail: boolean;
  phone: boolean;
  /** Somebody pressed Home: it takes the focus. */
  takeFocusRef: RefObject<boolean>;
  /** Opens the page of a new thread. */
  onStart: (projectId: string) => void;
  /** Opens the routines of a project, or all of them (`ALL_ROUTINES`). */
  onRoutines: (projectId: string) => void;
  onNotice: (notice: string) => void;
}>) {
  const threads = useTaskActions();
  const { only, filter, onFilter, onSearchChange } = actions;
  const { searchOpen } = useContext(PaneContext);
  const loaded = usePage((s) => s.loaded);
  const atHome = usePane((pane) => pane.home);
  const page = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const control = useRef<RowsControl>(null);

  const { side, columns, fits } = useListRoom(page, rail);
  const { views } = code;
  const asked = views?.askedRow;
  const wide = useMemo<WideList>(() => ({ columns, asked, fits }), [columns, asked, fits]);

  const [typed, setTyped] = useState('');
  const query = typed.trim();
  const [stays, setStays] = useState<ReadonlySet<string>>();
  /** The page has a part right of the list, and it is for the news: a search has its results over both parts. */
  const beside = columns && !query;
  const list = useThreadList({ filter, only, shown: true, customModels, wide: columns ? undefined : wide, stays });
  const { projects, sessions, projectOf, chosen, active, settled } = list;

  // No thread is active: the settled ones stand in the list itself.
  const quiet = !only && !active.length && settled.length > 0;
  const rested = useRested(list, quiet, columns ? undefined : wide, customModels);

  const search = useSearch({ query, list, wide, code });
  const rows = quiet ? rested : list.sections;
  const sections = search?.sections ?? rows;
  const [listed, end] = useListed(rows.length > 0);
  const order = useMemo(() => sections.flatMap((section) => rowsIn(section.rows).map((row) => row.id)), [sections]);

  const news = useMemo(() => newsOf(active, only, stays ?? NO_STAYS), [active, only, stays]);
  const beforeNews = useMemo(() => (beside ? news.needs.map((s) => s.id) : order), [beside, news, order]);

  const { marked, moved, choose, type } = useMarked(order, search, setTyped);

  const rowQuestion = useRowQuestion(question, shown ? order : null, views);
  const sessionOf = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const answers = useAnswers({
    asked,
    fits,
    settles: only === 'settle' && !query && !columns,
    settling: rowQuestion.opened,
    sessionOf,
    order: beforeNews,
    view: `${useVisit()} ${only} ${filter} ${query}`,
    onNotice,
  });
  if (answers.stays !== stays) setStays(answers.stays);
  const { forget } = answers;
  useEnd(shown, () => {
    type('');
    forget();
    end();
  });
  useLayoutEffect(() => {
    if (searchOpen) field.current?.focus();
  }, [searchOpen]);
  useLayoutEffect(() => {
    if (!takeFocusRef.current) return;
    takeFocusRef.current = false;
    page.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true });
  });

  /** Back to the view before the search. */
  const leave = () => {
    type('');
    if (!searchOpen) return;
    // First: whoever asks where the focus or the selection is, in a part that just went behind, makes the browser lay out
    // all of it.
    field.current?.blur();
    getSelection()?.removeAllRanges();
    onSearchChange(false);
    requestAnimationFrame(() => inReach(rail ? 'search-rail' : 'search-threads')?.focus());
  };
  const open = (id: string) => {
    const project = search?.projectOf(id);
    if (project) {
      onFilter(project.id);
      type('');
      field.current?.focus();
    } else if (!search?.onOpen(id, actions)) openRow(threads, id);
  };
  const move = (step: 1 | -1) => {
    const next = order[Math.max(0, Math.min(order.indexOf(marked!) + step, order.length - 1))];
    choose(next);
    control.current?.goTo(next);
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || (!typed && !searchOpen)) return;
    e.preventDefault();
    leave();
  };

  // The mouse has no Esc. On Home itself the field is enough: its cross takes the words away.
  const back = searchOpen && (
    <Button size="sm" onClick={leave}>
      Back
    </Button>
  );
  const read = useMarkRead(active, onNotice);
  const { buttonsOf, onButton } = answers;
  const facts = useMemo(
    () => ({ projectOf, customModels, doing: list.doing, asked, fits, buttonsOf, onButton }),
    [projectOf, customModels, list.doing, asked, fits, buttonsOf, onButton],
  );
  const nextRuns = usePage((s) => s.nextRuns);
  const runs = useMemo(
    () =>
      nextRuns.filter((run) => projectOf.has(run.project_id) && (!chosen || run.project_id === chosen.id)).slice(0, 3),
    [nextRuns, projectOf, chosen],
  );
  const hasThreads = sessions.some((s) => projectOf.has(s.project_id));
  const starts = loaded && !hasThreads && !query && !listed;
  /** The news have the right part. The first start has its own words there. */
  const hasNews = beside && loaded && !starts;
  const nothing = search && !search.count && !search.waits;
  const [title, count] = titleOf({ loaded, starts, only, query, search, list });

  const says = search?.note && <SearchNote {...search} />;
  const allRoutines = useCallback(() => onRoutines(chosen?.id ?? ALL_ROUTINES), [onRoutines, chosen]);
  const foot = (
    <ListFoot
      actions={actions}
      settled={quiet && !query ? [] : settled}
      projectOf={projectOf}
      chosen={chosen}
      rail={rail}
      version={meta?.version}
    />
  );
  const routines = views && !list.bare && (
    <views.NextRoutines runs={runs} projectOf={projectOf} onRoutines={onRoutines} onAll={allRoutines} />
  );
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- every row and field inside is focusable; this only takes Escape from them.
    <div
      ref={page}
      data-view=""
      aria-busy={!loaded || undefined}
      className={cn(
        'absolute inset-0 isolate grid grid-rows-[auto_minmax(0,1fr)_auto] text-body [--nd-surface:var(--nd-rail)]',
        columns ? 'grid-cols-[var(--list)_minmax(0,1fr)] bg-canvas' : 'grid-cols-[minmax(0,1fr)] bg-rail',
      )}
      style={{ '--list': `${side}px` } as React.CSSProperties}
      onKeyDown={escape}
    >
      <nav aria-label="Threads" className="contents">
        <div className={cn('min-w-0', columns && SIDE)}>
          <ListHead
            actions={actions}
            rail={rail}
            phone={phone}
            search={
              <SearchField
                fieldRef={field}
                typed={typed}
                onType={type}
                chosen={chosen}
                onAllProjects={() => onFilter(null)}
                marked={marked}
                onMove={move}
                onOpen={open}
              />
            }
          />
          <Tally actions={actions} home={atHome && !query} stays={answers.stays.size > 0}>
            {!columns && (
              <>
                {back}
                <ProjectMenu list={list} actions={actions} narrow={{ ...read, onAllRoutines: allRoutines }} />
              </>
            )}
          </Tally>
          {!columns && <NarrowHead title={title} count={count} />}
        </div>
        {columns && (
          <HomeHead scope={<ProjectMenu list={list} actions={actions} />} title={title} count={count} quiet={hasNews}>
            {(query || searchOpen) && <SearchKeys marked={!!marked} />}
            {back}
            {!query && <HomeTools actions={actions} list={list} />}
          </HomeHead>
        )}
        <HomeRows
          {...{ list, quiet, search, query, marked, columns, side, beside: hasNews, customModels, answers, actions }}
          sections={rows}
          found={control}
          question={rowQuestion}
          onOpen={open}
        >
          {(!loaded || starts || nothing) && (
            <NoList
              side={columns ? SIDE : undefined}
              loads={!loaded}
              searched={
                nothing ? (
                  <>
                    {!columns && `${title}. `}
                    {says || search.looked}
                  </>
                ) : undefined
              }
              projects={projects}
              ready={!!meta}
              onStart={onStart}
              onAddProject={actions.onAddProject}
            />
          )}
        </HomeRows>
        <div className={cn('flex min-w-0 flex-col justify-end', columns && SIDE)}>
          {!columns && !nothing && says && <p className="px-4.5 py-2 text-caption text-muted">{says}</p>}
          {foot}
        </div>
        {columns && !hasNews && (
          <div className="flex min-w-0 flex-col justify-end">
            {!nothing && search && <HomeFoot>{(!search.waits && says) || search.looked}</HomeFoot>}
            {starts && routines && <div className="border-t border-hairline px-8 py-4">{routines}</div>}
          </div>
        )}
        {columns && views && <views.ListEdge side={side} />}
        <output className="sr-only">{query ? [title, search?.note].filter(Boolean).join('. ') : ''}</output>
        {views && <views.ChosenResult id={moved ? marked : undefined} sections={sections} />}
      </nav>
      {hasNews && (
        <section
          aria-label="News"
          className="col-start-2 row-span-2 row-start-2 min-h-0 min-w-0 overflow-y-auto"
          onPointerLeave={(e) => e.pointerType === 'mouse' && forget()}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) forget();
          }}
        >
          <HomeNews news={news} facts={facts} list={list} actions={actions} read={read} ready={!!meta}>
            {routines}
          </HomeNews>
        </section>
      )}
    </div>
  );
});
