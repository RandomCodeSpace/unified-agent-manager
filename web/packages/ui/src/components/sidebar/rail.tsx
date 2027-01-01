import { MessagesSquare } from 'lucide-react';
import { memo, useContext, useRef, useState } from 'react';
import { usePage } from '../../lib/page';
import { PaneContext } from '../../lib/shownPane';
import { filteredProject } from '../../lib/tasks';
import { Button } from '../ui/button';
import { useWindows } from '../ui/late';
import { UsageButton } from '../UsageButton';
import { ConnectionMark } from './connection';
import {
  CanSettleButton,
  HomeButton,
  NewTaskButton,
  SearchButton,
  SettingsButton,
  type WorkspaceActions,
} from './controls';
import { SidebarToggle } from './toggle';
import { WorkingButton } from './working';

/** All threads: the button, which stays the same one when the code of the list beside it comes. */
function RailThreads() {
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLElement | null>(null);
  // The popover opens under the pointer, so its code has to be there when the pointer comes.
  const [near, setNear] = useState(false);
  const over = useRef(false);
  const windows = useWindows(near || open, open, () => {
    setNear(false);
    setOpen(false);
  });
  return (
    <>
      <Button
        ref={setButton}
        size="icon"
        aria-label="All threads"
        aria-haspopup="dialog"
        aria-expanded={false}
        tone="neutral"
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse') return;
          setNear(true);
          over.current = true;
        }}
        onPointerLeave={() => (over.current = false)}
        onClick={windows ? undefined : () => setOpen(true)}
      >
        <MessagesSquare />
      </Button>
      {windows && button && <windows.RailList open={open} onOpenChange={setOpen} button={button} over={over} />}
    </>
  );
}

/** Desktop navigation when the sidebar is collapsed. */
export const SidebarRail = memo(function SidebarRail({ actions }: Readonly<{ actions: WorkspaceActions }>) {
  const chosen = usePage((s) => filteredProject(s.projects, actions.filter));
  const anyProject = usePage((s) => s.projects.length > 0);
  const { connection } = useContext(PaneContext);
  // With the edge of the frame around it, the logo and Settings stay at the height that they have in the open sidebar.
  return (
    <nav
      aria-label="Sidebar"
      className="flex h-full w-rail-collapsed flex-col items-center gap-3 overflow-y-auto bg-rail pb-0.5 text-body pointer-coarse:gap-4"
    >
      <div className="flex shrink-0 flex-col items-center gap-[inherit]">
        <SidebarToggle
          id="sidebar-show"
          open={false}
          onToggle={actions.onToggleSidebar}
          side="right"
          onSuggestSettle={actions.onSuggestSettle}
        />
        <NewTaskButton actions={actions} side="right" />
        <SearchButton actions={actions} project={chosen} rail />
        <HomeButton actions={actions} />
        {anyProject && <RailThreads />}
        <CanSettleButton actions={actions} />
      </div>
      <div className="mt-auto flex shrink-0 flex-col items-center gap-[inherit]">
        <ConnectionMark connection={connection} side="right" />
        <WorkingButton actions={actions} />
        <UsageButton variant="rail" />
        <SettingsButton actions={actions} side="right" />
      </div>
    </nav>
  );
});
