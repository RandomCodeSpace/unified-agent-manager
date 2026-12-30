// The frame of the page: Nodaic's `Workspace` with the threads at its start, the view, and the terminal below a thread.
import { SkipLink, Workspace } from '@nodaic/ui';
import { useCallback, useMemo, type ReactNode } from 'react';
import type { ThreadActivity } from '../../lib/tasks';
import { keepOldSizes } from '../../lib/oldSizes';
import type { useCatalog } from '../../lib/useMeta';
import type { PageSidebar } from '../../lib/useSidebar';
import type { ThreadViews } from '../../lib/useThreadViews';
import { conversation } from '../../lib/useViewFocus';
import type { ViewState } from '../../lib/useViewState';
import type { Connection, State } from '../../state';
import type { useTerminalDock } from '../Panes';
import { Sidebar } from '../Sidebar';
import type { WorkspaceActions } from '../sidebar/controls';
import { SidebarRail } from '../sidebar/rail';
import { SidebarToggle } from '../sidebar/toggle';

keepOldSizes();

/**
 * The frame fills the window and keeps clear of the notch, the round corners and the home indicator of an installed app
 * (`viewport-fit=cover`). With the keyboard of a phone open, it fills only what is visible above that (lib/viewport).
 */
const FRAME =
  'h-[var(--app-height,100dvh)] mt-[var(--app-top,0px)] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] in-data-keyboard:pb-0';

/** Opens the account usage in the sidebar, or in the drawer on a phone. */
export function useOpenUsage(phone: boolean, change: PageSidebar['change']) {
  return useCallback(() => {
    if (phone) change(true);
    // The drawer opens before the next frame.
    requestAnimationFrame(() => {
      const buttons = document.querySelectorAll<HTMLElement>('[data-account-usage]');
      Array.from(buttons)
        .find((button) => !button.closest('[inert]'))
        ?.click();
    });
  }, [phone, change]);
}

/** On a phone the header of the view starts with the button of the drawer; a closed sidebar has it on the rail. */
export function useDrawerToggle({
  phone,
  sidebar: {
    toggleActions: { sidebarOpen, onToggleSidebar },
  },
  count,
  onSuggestSettle,
}: {
  phone: boolean;
  sidebar: PageSidebar;
  /** Threads that need the owner. */
  count: number;
  onSuggestSettle: WorkspaceActions['onSuggestSettle'];
}) {
  // Held across renders, so the memoised Task header holds while the Task streams.
  return useMemo(
    () =>
      phone ? (
        <span className="-ml-1 flex pointer-coarse:-ml-2.5">
          <SidebarToggle
            id="sidebar-show"
            size="icon-md"
            open={sidebarOpen}
            count={count}
            onToggle={onToggleSidebar}
            onSuggestSettle={onSuggestSettle}
          />
        </span>
      ) : null,
    [phone, sidebarOpen, count, onToggleSidebar, onSuggestSettle],
  );
}

export function PageFrame({
  phone,
  sidebar: { open, kept, change },
  state,
  view: { routinesFor, settingsOpen },
  actions,
  activity,
  count,
  connection,
  catalog: { meta, customModels },
  views,
  terminal: { terminalOpens, terminalProject, terminalTask, terminalPanel, closeTerminal },
  threadOpen,
  children,
}: Readonly<{
  phone: boolean;
  sidebar: PageSidebar;
  state: State;
  /** Settings opens in a portal outside the workspace. In Routines the rail marks no thread. */
  view: Pick<ViewState, 'routinesFor' | 'settingsOpen'>;
  actions: WorkspaceActions;
  activity: ThreadActivity;
  /** Threads that need the owner. */
  count: number;
  connection: Connection;
  catalog: ReturnType<typeof useCatalog>;
  /** The code of the search and of the terminal, once it is here. */
  views: ThreadViews | null;
  terminal: ReturnType<typeof useTerminalDock>;
  /** The terminal shows below a thread only. Elsewhere it is hidden, and its command goes on. */
  threadOpen: boolean;
  children: ReactNode;
}>) {
  const CommandRunner = views?.CommandRunner;
  const folder = terminalTask ? state.sessions.find((s) => s.id === terminalTask)?.workdir : undefined;
  const workspace = (
    <Workspace
      inert={settingsOpen}
      storageKey="uam"
      resize="line"
      className={FRAME}
      sidebar={{
        label: 'Threads',
        open,
        onOpenChange: (next, { reason }) => change(next, reason),
        // The rail mounts as the sidebar closes: open, it would do its work twice.
        rail:
          open || phone ? (
            <></>
          ) : (
            <SidebarRail
              activity={activity}
              selectedId={routinesFor ? null : state.selectedId}
              actions={actions}
              connection={connection}
              count={count}
            />
          ),
        content: kept && (
          // The closed sidebar stays mounted: index.css stops its rings.
          <div className="contents" aria-hidden={!open || undefined}>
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
              SearchDialog={views?.SearchDialog}
              customModels={customModels}
              providerIcons={!!state.settings.provider_icons}
            />
          </div>
        ),
      }}
      bottom={
        CommandRunner && terminalProject
          ? {
              label: 'Terminal',
              open: threadOpen,
              content: (
                <div data-command-runner="" className="flex min-h-0 flex-1 flex-col">
                  <CommandRunner
                    key={`${terminalOpens}:${terminalProject.id}:${terminalTask ?? ''}`}
                    ref={terminalPanel}
                    project={terminalProject}
                    thread={terminalTask ? { id: terminalTask, dir: folder ?? terminalProject.dir } : undefined}
                    onClose={closeTerminal}
                  />
                </div>
              ),
            }
          : undefined
      }
    >
      {children}
    </Workspace>
  );
  return (
    <>
      {/* Past the sidebar to the conversation, else the main pane: a press, not a link, because the fragment holds the view. */}
      <SkipLink inert={settingsOpen} onClick={() => conversation()?.focus()}>
        Skip to main content
      </SkipLink>
      {workspace}
    </>
  );
}
