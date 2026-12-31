// The frame of the page: Nodaic's `Workspace` with the threads at its start, the view, and the terminal below a thread.
import { SkipLink, Workspace } from '@nodaic/ui';
import { useCallback, useMemo, type ComponentProps, type ReactNode } from 'react';
import { keepOldSizes } from '../../lib/oldSizes';
import { usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import type { useCatalog } from '../../lib/useMeta';
import type { PageSidebar } from '../../lib/useSidebar';
import type { ThreadViews } from '../../lib/useThreadViews';
import { conversation } from '../../lib/useViewFocus';
import type { useTerminalDock } from '../Panes';
import { Sidebar } from '../Sidebar';
import { useNeedsYou, type WorkspaceActions } from '../sidebar/controls';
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

/** With the number of the threads that need the owner. */
function DrawerToggle(props: Omit<ComponentProps<typeof SidebarToggle>, 'count'>) {
  return <SidebarToggle {...props} count={useNeedsYou()} />;
}

/** On a phone the header of the view starts with the button of the drawer; a closed sidebar has it on the rail. */
export function useDrawerToggle({
  phone,
  sidebar: {
    toggleActions: { sidebarOpen, onToggleSidebar },
  },
  onSuggestSettle,
}: {
  phone: boolean;
  sidebar: PageSidebar;
  onSuggestSettle: WorkspaceActions['onSuggestSettle'];
}) {
  // Held across renders, so the memoised Task header holds while the Task streams.
  return useMemo(
    () =>
      phone ? (
        <span className="-ml-1 flex pointer-coarse:-ml-2.5">
          <DrawerToggle
            id="sidebar-show"
            size="icon-md"
            open={sidebarOpen}
            onToggle={onToggleSidebar}
            onSuggestSettle={onSuggestSettle}
          />
        </span>
      ) : null,
    [phone, sidebarOpen, onToggleSidebar, onSuggestSettle],
  );
}

export function PageFrame({
  phone,
  sidebar: { open, kept, change },
  settingsOpen,
  actions,
  catalog: { meta, customModels },
  views,
  terminal: { terminalOpens, terminalProject, terminalTask, terminalPanel, closeTerminal },
  children,
}: Readonly<{
  phone: boolean;
  sidebar: PageSidebar;
  /** It opens in a portal outside the workspace. */
  settingsOpen: boolean;
  actions: WorkspaceActions;
  catalog: ReturnType<typeof useCatalog>;
  /** The code of the search and of the terminal, once it is here. */
  views: ThreadViews | null;
  terminal: ReturnType<typeof useTerminalDock>;
  children: ReactNode;
}>) {
  const CommandRunner = views?.CommandRunner;
  // The terminal shows below a thread only. Elsewhere it is hidden, and its command goes on.
  const terminalShown = usePane((pane) => !!terminalProject && pane.threadOpen);
  const folder = usePage((s) => (terminalTask ? s.sessions.find(({ id }) => id === terminalTask)?.workdir : undefined));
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
        rail: open || phone ? <></> : <SidebarRail actions={actions} />,
        content: kept && (
          // The closed sidebar stays mounted: index.css stops its rings.
          <div className="contents" aria-hidden={!open || undefined}>
            <Sidebar
              actions={actions}
              version={meta?.version}
              SearchDialog={views?.SearchDialog}
              customModels={customModels}
            />
          </div>
        ),
      }}
      bottom={
        CommandRunner && terminalProject
          ? {
              label: 'Terminal',
              open: terminalShown,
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
