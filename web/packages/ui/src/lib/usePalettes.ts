// The two dialogs of the sidebar's head: the New palette (a thread, a project, a routine) and the search.
import { useCallback, useMemo, useRef, useState } from 'react';
import { useStore } from './page';

export function usePalettes() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const sidebarOpener = useRef<Element | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const closePalettes = useCallback(() => {
    setPaletteOpen(false);
    setSearchOpen(false);
  }, []);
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
  return { paletteOpen, setPaletteOpen, searchOpen, searchActions, closePalettes, sidebarOpener };
}

/** What New opens: the palette (`openPalette`), or for Alt+N and Home at once the draft of the only Project (`openNewTask`). */
export function useOpenPalette({
  palettes: { setPaletteOpen, sidebarOpener: sidebarOpenerRef },
  mismatched,
  select,
  startTask,
}: {
  palettes: ReturnType<typeof usePalettes>;
  /** The provider signed in as another account, which blocks the app. */
  mismatched: object | null;
  select: (id: string | null) => void;
  startTask: (projectId: string) => void;
}) {
  const store = useStore();
  const openPalette = useCallback(() => {
    // Blocked: no draft, no palette; leaving Settings shows the block.
    if (mismatched) select(null);
    else {
      sidebarOpenerRef.current = document.activeElement;
      setPaletteOpen(true);
    }
  }, [mismatched, select, sidebarOpenerRef, setPaletteOpen]);
  // Alt+N and Home skip the picker for a single Project. Sidebar New always offers the other actions.
  const openNewTask = useCallback(() => {
    const { projects } = store.now();
    if (projects.length === 1 && !mismatched) startTask(projects[0].id);
    else if (projects.length || mismatched) openPalette();
  }, [store, mismatched, startTask, openPalette]);
  return { openPalette, openNewTask };
}
