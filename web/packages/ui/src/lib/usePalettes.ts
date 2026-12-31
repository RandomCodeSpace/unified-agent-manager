// The search of the sidebar's head, and what New opens.
import { useCallback, useMemo, useRef, useState } from 'react';
import { useStore } from './page';
import { newTaskProject } from './tasks';

export function usePalettes() {
  const sidebarOpener = useRef<Element | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const closePalettes = useCallback(() => setSearchOpen(false), []);
  const searchActions = useMemo(
    () => ({
      searchOpen,
      onSearchChange: (open: boolean) => {
        if (open) sidebarOpener.current = document.activeElement;
        setSearchOpen(open);
      },
    }),
    [searchOpen],
  );
  return { searchOpen, searchActions, closePalettes, sidebarOpener };
}

/**
 * New: the page of a new Thread, in the Project of the open Thread, else in the one with the newest activity; from there
 * another one is a press away. Without a Project it is Add project.
 */
export function useOpenNew({
  mismatched,
  select,
  startTask,
  filter,
  draftProject,
  onAddProject,
}: {
  /** The provider signed in as another account, which blocks the app. */
  mismatched: object | null;
  select: (id: string | null) => void;
  startTask: (projectId: string) => void;
  filter: string | null;
  /** The Project of the new Thread that is open already. */
  draftProject: string | undefined;
  onAddProject: () => void;
}) {
  const store = useStore();
  return useCallback(() => {
    // Blocked: no draft; leaving Settings shows the block.
    if (mismatched) return select(null);
    const { projects, sessions, selectedId, loaded } = store.now();
    const id = draftProject ?? newTaskProject(projects, sessions, filter, selectedId)?.id;
    if (id) startTask(id);
    else if (loaded) onAddProject();
  }, [store, mismatched, select, startTask, filter, draftProject, onAddProject]);
}
