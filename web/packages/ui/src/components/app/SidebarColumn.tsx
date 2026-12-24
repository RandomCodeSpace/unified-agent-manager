// The sidebar and its column: open, collapsed to the rail, laid over the content or the phone's drawer; the handle that
// changes its width, and the button in the pane's header that opens the drawer.
import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react';
import { cn } from '../../lib/cn';
import type { ThreadActivity } from '../../lib/tasks';
import type { useCatalog } from '../../lib/useMeta';
import type { PageSize } from '../../lib/usePageSize';
import { useSidebar, useSidebarWidth, type useDrawer } from '../../lib/useSidebar';
import type { ThreadViews } from '../../lib/useThreadViews';
import type { Auth, Connection, State } from '../../state';
import { useMedia } from '../common/primitives';
import { Sidebar } from '../Sidebar';
import type { WorkspaceActions } from '../sidebar/controls';
import { SidebarRail } from '../sidebar/rail';
import { SidebarToggle } from '../sidebar/toggle';
import { Sheet } from '../ui/dialog';

// iOS paints the status bar in the colour of a full-width fixed element at the page's top edge, so
// the drawer's dim (grey there) starts at the drawer's edge, which covers the rest; the bar keeps the page's colour.
const DRAWER_BACKDROP = 'supports-[-webkit-touch-callout:none]:left-[min(360px,calc(100vw-44px))]';

/** The column beside the content: whether it is open, its width, and whether the side panels fit beside both (`sheetInline`). */
export function useSidebarColumn({
  auth,
  size: { phone, narrow, over },
  emptyWorkspace,
  drawer: { drawerOpen, setDrawerOpen, drawer },
}: {
  auth: Auth;
  size: PageSize;
  emptyWorkspace: boolean;
  drawer: ReturnType<typeof useDrawer>;
}) {
  const { sidebarOpen, toggleSidebar, closeOver, aside } = useSidebar({
    auth,
    phone,
    band: narrow,
    over,
    emptyWorkspace,
    setDrawerOpen,
    drawer,
  });
  const sidebarResize = useSidebarWidth({ enabled: !phone && !over && sidebarOpen, aside });

  // An unusually wide sidebar still leaves room for the 480px chat and 288px details.
  const inlineAt = sidebarOpen ? Math.max(1280, sidebarResize.width + 768) : 1280;
  const sheetInline = useMedia(`(min-width: ${inlineAt}px)`);
  /** The drawer, or the sidebar laid over the content, closes as another view opens. */
  const closeSidebar = useCallback(() => {
    setDrawerOpen(false);
    closeOver();
  }, [setDrawerOpen, closeOver]);
  const toggleActions = useMemo(
    () => ({
      sidebarOpen: phone ? drawerOpen : sidebarOpen,
      onToggleSidebar: () => (phone ? setDrawerOpen((o) => !o) : toggleSidebar()),
    }),
    [phone, drawerOpen, sidebarOpen, setDrawerOpen, toggleSidebar],
  );
  const laidOver = over && sidebarOpen;
  return { sidebarOpen, laidOver, closeSidebar, aside, sidebarResize, sheetInline, toggleActions };
}

/** Opens the account usage in the sidebar, or in the drawer on a phone. */
export function useOpenUsage(phone: boolean, setDrawerOpen: Dispatch<SetStateAction<boolean>>) {
  return useCallback(() => {
    if (phone) setDrawerOpen(true);
    // The drawer's portal mounts before the next frame.
    requestAnimationFrame(() => {
      const buttons = document.querySelectorAll<HTMLElement>('[data-account-usage]');
      Array.from(buttons)
        .find((button) => !button.closest('[inert], [aria-hidden="true"]'))
        ?.click();
    });
  }, [phone, setDrawerOpen]);
}

/** On a phone the main pane's header starts with the drawer toggle; a collapsed sidebar keeps its toggle on the rail. */
export function useDrawerToggle({
  phone,
  drawer: { drawerOpen, setDrawerOpen },
  count,
  onSuggestSettle,
}: {
  phone: boolean;
  drawer: ReturnType<typeof useDrawer>;
  /** Threads that need the owner. */
  count: number;
  onSuggestSettle: WorkspaceActions['onSuggestSettle'];
}) {
  // Held across renders, so the memoised Task header holds while the Task streams.
  return useMemo(
    () =>
      phone ? (
        <SidebarToggle
          id="sidebar-show"
          size="icon-md"
          open={drawerOpen}
          count={count}
          onToggle={() => setDrawerOpen((o) => !o)}
          className="-ml-1 pointer-coarse:-ml-2.5"
          onSuggestSettle={onSuggestSettle}
        />
      ) : null,
    [phone, drawerOpen, count, setDrawerOpen, onSuggestSettle],
  );
}

/** The grid of the page: the sidebar's column steps between its user-chosen width and the collapsed rail's; the track never animates. */
export function pageColumns({ phone, over }: PageSize, sidebarOpen: boolean) {
  if (phone) return 'grid-cols-1';
  // Below 760px the column keeps the rail's width and the opened sidebar lays over the content.
  return sidebarOpen && !over
    ? 'grid-cols-[var(--sidebar-w,var(--spacing-rail))_minmax(0,1fr)]'
    : 'grid-cols-[var(--spacing-rail-collapsed)_minmax(0,1fr)]';
}

export function SidebarColumn({
  size: { phone, over },
  column: { sidebarOpen, laidOver, aside, sidebarResize },
  drawer: { drawerOpen, setDrawerOpen, drawerKept, drawer },
  covered,
  state,
  inRoutines,
  actions,
  activity,
  count,
  connection,
  catalog: { meta, customModels },
  SearchDialog,
}: Readonly<{
  size: PageSize;
  column: ReturnType<typeof useSidebarColumn>;
  drawer: ReturnType<typeof useDrawer>;
  /** Settings or an expanded Changes covers the page: the column takes no input. */
  covered: boolean;
  state: State;
  /** Routines is on screen: the rail marks no thread. */
  inRoutines: boolean;
  actions: WorkspaceActions;
  activity: ThreadActivity;
  /** Threads that need the owner. */
  count: number;
  connection: Connection;
  catalog: ReturnType<typeof useCatalog>;
  /** The search's code, once it is here. */
  SearchDialog: ThreadViews['SearchDialog'] | undefined;
}>) {
  const sidebar = (
    <Sidebar
      activity={activity}
      loaded={state.loaded}
      projects={state.projects}
      sessions={state.sessions}
      selectedId={state.selectedId}
      actions={actions}
      connection={connection}
      version={meta?.version}
      count={count}
      progressive
      SearchDialog={SearchDialog}
      customModels={customModels}
      providerIcons={!!state.settings.provider_icons}
    />
  );
  return (
    <>
      {/* The column steps to the collapsed rail's width at once (its width never animates); the sidebar keeps its width inside, fades in when it opens, and is inert once collapsed, under the rail that fades in. */}
      {!phone && (
        <aside
          ref={aside}
          inert={covered}
          data-over={laidOver ? '' : undefined}
          className={cn('relative min-h-0', laidOver ? 'z-30' : 'rail-edge overflow-clip')}
        >
          <div
            className={cn(
              'h-full transition-opacity duration-150 ease-app',
              over
                ? 'absolute inset-y-0 left-0 box-content w-rail border-r border-hairline shadow-float'
                : 'w-[var(--sidebar-w,var(--spacing-rail))]',
              !sidebarOpen && 'opacity-0',
            )}
            inert={!sidebarOpen}
            aria-hidden={!sidebarOpen}
          >
            {sidebar}
          </div>
          {sidebarOpen && !over && (
            <div
              {...sidebarResize.handleProps}
              className="group/handle absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize items-center justify-end focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
              title="Drag to resize sidebar · double-click to reset"
            >
              <span
                aria-hidden="true"
                className="h-full w-px flex-none bg-transparent transition-[background-color,scale] duration-100 group-hover/handle:scale-x-200 group-hover/handle:bg-accent group-active/handle:scale-x-200 group-active/handle:bg-accent"
              />
            </div>
          )}
          {!sidebarOpen && (
            <div className="absolute inset-y-0 left-0 animate-fade-in">
              <SidebarRail
                activity={activity}
                selectedId={inRoutines ? null : state.selectedId}
                actions={actions}
                connection={connection}
                count={count}
              />
            </div>
          )}
        </aside>
      )}
      {!phone && (
        <div
          ref={sidebarResize.previewRef}
          aria-hidden="true"
          data-sidebar-resize-preview=""
          className="pointer-events-none absolute inset-y-0 left-0 z-40 hidden w-0.5 translate-x-(--sidebar-preview-x) bg-accent"
        />
      )}
      {phone && (
        <Sheet
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          side="left"
          label="Threads"
          className="w-rail"
          backdropClassName={DRAWER_BACKDROP}
          keepMounted
          ref={drawer}
          initialFocus={drawer}
        >
          {drawerKept && sidebar}
        </Sheet>
      )}
    </>
  );
}
