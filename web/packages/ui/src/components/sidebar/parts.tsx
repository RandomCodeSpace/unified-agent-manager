// The parts around the list of threads. The sidebar beside a view and Home (components/Home.tsx) have the same ones at
// the same places, so that nothing moves when one takes the place of the other.
import { Dot as Point, Note, Row, Separator } from '@nodaic/ui';
import { CheckCheck, House } from 'lucide-react';
import { memo, useCallback, useContext, useEffect, type ReactNode } from 'react';
import { readOnly, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { usePage } from '../../lib/page';
import { plural } from '../../lib/plural';
import { PaneContext, usePane } from '../../lib/shownPane';
import { canSettle, isWorkingThread, needsYouCount } from '../../lib/tasks';
import { flipShelf, useShelves } from '../../lib/useShelves';
import { BAR_ROW, Dot } from '../common/status';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { UsageButton } from '../UsageButton';
import { CONNECTION_TEXT, CONNECTION_TONE, ConnectionWords } from './connection';
import { NewTaskButton, SettingsButton, showOnly, VersionMeta, type WorkspaceActions } from './controls';
import { Shelf } from './shelf';
import { SidebarToggle } from './toggle';

/** The logo, the search and New thread. */
export function ListHead({
  actions,
  search,
  phone,
  rail = false,
}: Readonly<{
  actions: WorkspaceActions;
  search: ReactNode;
  phone?: boolean;
  /** The rail beside it has the other buttons. */
  rail?: boolean;
}>) {
  const showAll = useCallback(() => {
    actions.onOnly(null);
    actions.onHome();
  }, [actions]);
  return (
    // Flat on the rail, in the same 44px row and 36px box as the Thread header's bar (common BAR_ROW), so the two top rows line up.
    <header className={cn(BAR_ROW, '@container max-sm:h-auto max-sm:py-1')}>
      <div className="flex h-9 min-w-0 flex-1 items-center gap-0.5 pr-1 pl-1.5 @max-[19rem]:gap-0 @max-[19rem]:px-0 @max-[16rem]:[&_button.size-7]:w-6 max-sm:h-auto max-sm:py-1 pointer-coarse:gap-x-3">
        {!rail && (
          <SidebarToggle
            id="sidebar-hide"
            inHeader
            open
            phone={phone}
            onToggle={phone ? showAll : actions.onToggleSidebar}
            onSuggestSettle={actions.onSuggestSettle}
          />
        )}
        {search}
        {!rail && (
          <div className="ml-1 flex shrink-0 items-center">
            <NewTaskButton actions={actions} id="new-task" />
          </div>
        )}
      </div>
    </header>
  );
}

const SHOWS = { you: 'need you', work: 'work', settle: 'can settle' } as const;

/**
 * The line above the list: Home, always there, then how many threads need the owner and how many work. A press on a count
 * shows only these.
 */
export const Tally = memo(function Tally({
  actions,
  home = false,
  stays = false,
  children,
}: Readonly<{
  actions: WorkspaceActions;
  /** Home is on the page, without a search. */
  home?: boolean;
  /** The list still has a row that was answered a moment ago: no other row may come to its place. */
  stays?: boolean;
  /** Something at the end of the line. */
  children?: ReactNode;
}>) {
  const { only, onOnly, onHome } = actions;
  const you = usePage((s) => needsYouCount(s.sessions));
  const work = usePage((s) => s.sessions.filter((one) => !readOnly(one) && isWorkingThread(one)).length);
  const settle = usePage((s) => s.sessions.filter(canSettle).length);
  const own = usePage((s) => s.modelCalls?.background ?? 0);
  // The last one is gone: the list shows all threads again.
  const over = !!only && !stays && !{ you, work, settle }[only];
  useEffect(() => {
    if (over) onOnly(null);
  }, [over, onOnly]);
  const part = (which: 'you' | 'work', n: number, words: string, tip?: string) =>
    n > 0 && (
      <Tip label={tip ?? (only === which ? 'Show all threads' : `Show only the threads that ${SHOWS[which]}`)}>
        <Button
          size="xs"
          tone="neutral"
          aria-pressed={only === which}
          onClick={() => (only === which ? onOnly(null) : showOnly(actions, which))}
        >
          <Point tone={which === 'you' ? 'attention' : 'work'} />
          <span>
            <strong className="text-ink tabular-nums">{n}</strong> {words}
          </span>
        </Button>
      </Tip>
    );
  return (
    <div
      role="group"
      aria-label="Show only"
      className="flex h-7 shrink-0 items-center gap-1 px-2 pb-1 pointer-coarse:h-11 pointer-coarse:pb-0"
    >
      <Row
        size="tiny"
        className="w-auto flex-none"
        mark={<House aria-hidden="true" />}
        chosen={home}
        chosenAs="page"
        onClick={() => {
          // On Home already, all its threads come back.
          if (home) onOnly(null);
          onHome();
        }}
      >
        Home
      </Row>
      {part('you', you, you === 1 ? 'needs you' : 'need you')}
      {part(
        'work',
        work,
        'working',
        own > 0 ? `${work} working, and ${plural(own, 'call')} of Background AI` : undefined,
      )}
      {children}
    </div>
  );
});

/**
 * What stands under the list, outside its scroller, so that opening Settled never pushes the threads off the screen: how
 * many can settle, the settled ones, and Settings, Usage and the version.
 */
export const ListFoot = memo(function ListFoot({
  actions,
  settled,
  projectOf,
  chosen,
  current,
  rail = false,
  version,
}: Readonly<{
  actions: WorkspaceActions;
  settled: SessionSummary[];
  projectOf: ReadonlyMap<string, Project>;
  /** The project that the list is filtered to. */
  chosen: Project | null;
  current?: string;
  /** The rail beside it has the lowest line. */
  rail?: boolean;
  version?: string;
}>) {
  const loaded = usePage((s) => s.loaded);
  const ready = usePage((s) => s.sessions.filter(canSettle).length);
  const shelf = `${chosen ? chosen.id : 'all'}:settled`;
  const open = !!useShelves()[shelf];
  const { only, onOnly } = actions;
  return (
    <>
      <div className="flex shrink-0 flex-col px-2">
        {ready > 0 && (
          <Row
            size="small"
            className="mt-1 shrink-0"
            mark={<CheckCheck aria-hidden="true" className="size-3.5" />}
            chosen={only === 'settle' && 'quiet'}
            chosenAs="pressed"
            onClick={() => (only === 'settle' ? onOnly(null) : showOnly(actions, 'settle'))}
          >
            <span className="text-caption">{ready} can settle</span>
          </Row>
        )}
        {loaded && (
          <Shelf
            threads={settled}
            projectOf={projectOf}
            current={current}
            open={open}
            onToggle={() => flipShelf(shelf)}
          />
        )}
      </div>
      {!rail && <SidebarFoot actions={actions} version={version} />}
    </>
  );
});

const SidebarFoot = memo(function SidebarFoot({
  actions,
  version,
}: Readonly<{ actions: WorkspaceActions; version: string | undefined }>) {
  const { connection } = useContext(PaneContext);
  const listShown = usePane((pane) => pane.listShown);
  return (
    <>
      {/* Only where the sidebar covers the main pane's banner; side by side, that banner says it once. */}
      {connection !== 'connected' && !listShown && (
        <Note
          role="status"
          tone={connection === 'offline' ? 'danger' : 'warning'}
          className="mx-2 mb-2 shrink-0 min-[960px]:hidden"
        >
          <span className="flex items-start gap-2">
            <Dot tone={CONNECTION_TONE[connection]} className="mt-1.5" />
            <ConnectionWords connection={connection} />
          </span>
        </Note>
      )}
      {/* Connection problems appear above. The footer keeps Settings, Usage and the installed version. */}
      <footer className="@container/foot flex shrink-0 flex-col gap-1 px-2 pb-2">
        <Separator strong className="mx-1 mb-1" />
        <div className="flex min-w-0 items-center gap-0.5 pointer-coarse:gap-2">
          <SettingsButton actions={actions} />
          <UsageButton side="top" />
          {version && <VersionMeta version={version} />}
          {connection === 'connected' && <output className="sr-only">{CONNECTION_TEXT.connected}</output>}
        </div>
      </footer>
    </>
  );
});
