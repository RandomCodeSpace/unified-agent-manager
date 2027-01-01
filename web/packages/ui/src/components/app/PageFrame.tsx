// The frame of the page: Nodaic's `Workspace` with the threads at its start and the view, and the list of threads over it.
import { SkipLink, Workspace } from '@nodaic/ui';
import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { BEHIND, behind, below, keepOut, leaveFocus } from '../../lib/behind';
import { cn } from '../../lib/cn';
import { Cover } from '../../lib/covered';
import { keepOldSizes } from '../../lib/oldSizes';
import { chooseSideWidth, useSideWidth } from '../../lib/sideWidth';
import type { useCatalog } from '../../lib/useMeta';
import type { PageSidebar } from '../../lib/useSidebar';
import { usePane } from '../../lib/shownPane';
import { conversation } from '../../lib/useViewFocus';
import { Sidebar } from '../Sidebar';
import { HomeButton, type WorkspaceActions } from '../sidebar/controls';
import { SidebarRail } from '../sidebar/rail';
import { FootNotices } from './PageNotices';
import { Resting } from './Resting';

keepOldSizes();

/** The page fills the window. With the keyboard of a phone open, it fills only what is visible above that (lib/viewport). */
const PAGE = 'relative h-[var(--app-height,100dvh)] mt-[var(--app-top,0px)]';
/** Each frame keeps clear of the notch, the round corners and the home indicator of an installed app (`viewport-fit=cover`). */
const FRAME =
  'h-full pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] in-data-keyboard:pb-0';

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

/**
 * Two frames, one over the other: the view with the threads beside it, and the list in the full width of the page, for
 * Home and for a search. What is behind keeps its size, so it is there again without any work.
 */
export function PageFrame({
  phone,
  sidebar: { open, change },
  over,
  actions,
  catalog: { meta, customModels },
  list,
  children,
}: Readonly<{
  phone: boolean;
  sidebar: PageSidebar;
  /** An opened sidebar lies over the content: it closes for the list in the full width. */
  over: boolean;
  actions: WorkspaceActions;
  catalog: ReturnType<typeof useCatalog>;
  /** The list in the full width (components/Home.tsx). Behind the view it stays ready. */
  list: (shown: boolean) => ReactNode;
  children: ReactNode;
}>) {
  const listShown = usePane((pane) => pane.listShown);
  const home = usePane((pane) => pane.home);
  const size = useSideWidth();
  /** Over a view, which is there again after it. */
  const searches = listShown && !home;
  const rail = !open && !phone;
  const view = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (listShown) leaveFocus(view.current);
  }, [listShown]);
  return (
    <>
      {/* Past the sidebar to the conversation, else the main pane: a press, not a link, because the fragment holds the view. */}
      <SkipLink onClick={() => conversation()?.focus()}>Skip to main content</SkipLink>
      <div className={PAGE}>
        <div
          ref={view}
          className={cn('isolate h-full', BEHIND)}
          {...(searches ? below(true) : behind(home))}
          onFocusCapture={searches ? (e) => keepOut(e, 'search-threads') : undefined}
        >
          <Cover value={listShown} hidden={home}>
            <Workspace
              storageKey="uam"
              resize="line"
              className={FRAME}
              sidebar={
                phone
                  ? undefined
                  : {
                      label: 'Threads',
                      size,
                      onSizeChange: chooseSideWidth,
                      open: open && !(listShown && over),
                      onOpenChange: (next, { reason }) => change(next, reason),
                      // The rail mounts as the sidebar closes: open, it would do its work twice.
                      rail: rail ? <SidebarRail actions={actions} /> : <></>,
                      content: (
                        <Resting rests={home} what="The list of threads" className="h-full">
                          {/* The closed sidebar stays mounted: index.css stops its rings. */}
                          <div className="contents" aria-hidden={!open || undefined}>
                            <Sidebar actions={actions} version={meta?.version} customModels={customModels} />
                          </div>
                        </Resting>
                      ),
                    }
              }
            >
              {children}
            </Workspace>
          </Cover>
        </div>
        <Resting rests={!listShown} what="Home" className="absolute inset-0">
          <Workspace
            className={FRAME}
            sidebar={
              rail
                ? {
                    label: 'Sidebar',
                    open: false,
                    onOpenChange: (next, { reason }) => change(next, reason),
                    rail: <SidebarRail actions={actions} />,
                    content: null,
                  }
                : undefined
            }
          >
            <div id="home-view" tabIndex={-1} className="relative min-h-0 flex-1 outline-hidden">
              {list(listShown)}
            </div>
            {listShown && <FootNotices home />}
          </Workspace>
        </Resting>
      </div>
    </>
  );
}
