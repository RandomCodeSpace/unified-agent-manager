// The New palette (components/ProjectPicker.tsx) as the page opens it: a new thread in a project, a new project, or a
// routine.
import { usePage } from '../../lib/page';
import { filteredProject, newTaskProject } from '../../lib/tasks';
import { ALL_ROUTINES } from '../../lib/useHashRoute';
import type { usePalettes } from '../../lib/usePalettes';
import type { ThreadViews } from '../../lib/useThreadViews';
import type { ViewOpeners } from '../../lib/useViewOpeners';
import type { WorkspaceActions } from '../sidebar/controls';

export function NewPalette({
  NewTaskPalette,
  palettes: { paletteOpen, setPaletteOpen, sidebarOpener },
  blocked,
  actions: { filter, onAddProject },
  onPick,
  showRoutines,
}: Readonly<{
  /** Its code, once it is here. */
  NewTaskPalette: ThreadViews['NewTaskPalette'] | undefined;
  palettes: ReturnType<typeof usePalettes>;
  /** A provider signed in as another account blocks the app. */
  blocked: boolean;
  actions: WorkspaceActions;
  onPick: (projectId: string) => void;
  showRoutines: ViewOpeners['showRoutines'];
}>) {
  const projects = usePage((s) => s.projects);
  const start = usePage((s) => newTaskProject(s.projects, s.sessions, filter, s.selectedId)?.id);
  if (!NewTaskPalette) return null;
  return (
    <NewTaskPalette
      open={paletteOpen && !blocked}
      onOpenChange={setPaletteOpen}
      projects={projects}
      start={start}
      onPick={onPick}
      onAddProject={onAddProject}
      onNewRoutine={() =>
        showRoutines(filteredProject(projects, filter)?.id ?? ALL_ROUTINES, true, sidebarOpener.current)
      }
      onAllRoutines={() => showRoutines(ALL_ROUTINES, false, sidebarOpener.current)}
    />
  );
}
