import { MessagesSquare } from 'lucide-react';
import { cloneElement, memo, useContext, useState, type PointerEvent } from 'react';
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

/** All threads: the button, and the list beside it. */
function RailThreads() {
  const [open, setOpen] = useState(false);
  // The popover opens under the pointer, so its code has to be there when the pointer comes.
  const [near, setNear] = useState(false);
  const windows = useWindows(near || open, () => {
    setNear(false);
    setOpen(false);
  });
  const button = (
    <Button size="icon" aria-label="All threads" tone="neutral">
      <MessagesSquare />
    </Button>
  );
  if (!windows)
    return cloneElement(button, {
      'aria-haspopup': 'dialog',
      'aria-expanded': false,
      onPointerEnter: (e: PointerEvent) => e.pointerType === 'mouse' && setNear(true),
      onClick: () => setOpen(true),
    });
  return <windows.RailList open={open} onOpenChange={setOpen} button={button} />;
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
