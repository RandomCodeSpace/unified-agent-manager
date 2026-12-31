// The frame of the page: Nodaic's `Workspace` with the threads at its start and the view.
import { SkipLink, Workspace } from '@nodaic/ui';
import { useCallback, useEffect, useEffectEvent, useMemo, type ReactNode } from 'react';
import { keepOldSizes } from '../../lib/oldSizes';
import type { useCatalog } from '../../lib/useMeta';
import type { PageSidebar } from '../../lib/useSidebar';
import { usePane } from '../../lib/shownPane';
import { conversation } from '../../lib/useViewFocus';
import { Sidebar } from '../Sidebar';
import { HomeButton, type WorkspaceActions } from '../sidebar/controls';
import { SidebarRail } from '../sidebar/rail';

keepOldSizes();

/**
 * The frame fills the window and keeps clear of the notch, the round corners and the home indicator of an installed app
 * (`viewport-fit=cover`). With the keyboard of a phone open, it fills only what is visible above that (lib/viewport).
 */
const FRAME =
  'h-[var(--app-height,100dvh)] mt-[var(--app-top,0px)] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] in-data-keyboard:pb-0';

/** Opens the account usage at the foot of the list of threads; a phone goes to Home for it. */
export function useOpenUsage(phone: boolean, onHome: () => void) {
  return useCallback(() => {
    const press = () => {
      const buttons = document.querySelectorAll<HTMLElement>('[data-account-usage]');
      Array.from(buttons)
        .find((button) => !button.closest('[inert]'))
        ?.click();
    };
    if (!phone) return press();
    onHome();
    // Home is there before the next frame.
    requestAnimationFrame(press);
  }, [phone, onHome]);
}

/** On a phone the header of a view starts with the way to the list of threads; a closed sidebar has it on the rail. */
export function useLeading(phone: boolean, onHome: () => void) {
  // Held across renders, so the memoised Task header holds while the Task streams.
  return useMemo(
    () =>
      phone ? (
        <span className="-ml-1 flex pointer-coarse:-ml-2.5">
          <HomeButton phone actions={{ onHome }} />
        </span>
      ) : null,
    [phone, onHome],
  );
}

export function PageFrame({
  phone,
  sidebar: { open, change, fitWindow },
  settingsOpen,
  actions,
  catalog: { meta, customModels },
  narrow,
  children,
}: Readonly<{
  phone: boolean;
  sidebar: PageSidebar;
  /** It opens in a portal outside the workspace. */
  settingsOpen: boolean;
  actions: WorkspaceActions;
  catalog: ReturnType<typeof useCatalog>;
  narrow: boolean;
  children: ReactNode;
}>) {
  // On Home and for a search the list has the full width of the page (components/Home.tsx), so there is no sidebar.
  const listShown = usePane((pane) => pane.listShown);
  const fit = useEffectEvent(() => listShown && fitWindow());
  useEffect(() => {
    fit();
  }, [narrow]);
  const rail = !open && !phone;
  const workspace = (
    <Workspace
      inert={settingsOpen}
      storageKey="uam"
      resize="line"
      className={FRAME}
      sidebar={
        phone
          ? undefined
          : {
              label: 'Threads',
              open: open && !listShown,
              onOpenChange: (next, { reason }) => change(next, reason),
              // The rail mounts as the sidebar closes: open, it would do its work twice.
              rail: rail ? <SidebarRail actions={actions} /> : listShown ? undefined : <></>,
              content: !listShown && (
                // The closed sidebar stays mounted: index.css stops its rings.
                <div className="contents" aria-hidden={!open || undefined}>
                  <Sidebar actions={actions} version={meta?.version} customModels={customModels} />
                </div>
              ),
            }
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
