// What the list of threads shows, on Home and beside a thread: only a part of them, or the result of a search, which has
// the page of Home for as long as it is open.
import { useCallback, useMemo, useRef, useState } from 'react';

/** Only the threads that need the owner, that work, or that can settle. */
export type Only = 'you' | 'work' | 'settle' | null;

export function useListView() {
  /** The control that opened the search, while that is open. */
  const searchOpener = useRef<Element | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [only, onOnly] = useState<Only>(null);
  const closeSearch = useCallback(() => {
    searchOpener.current = null;
    setSearchOpen(false);
  }, []);
  const listActions = useMemo(
    () => ({
      only,
      onOnly,
      searchOpen,
      onSearchChange: (open: boolean) => {
        searchOpener.current = open ? document.activeElement : null;
        setSearchOpen(open);
      },
    }),
    [only, searchOpen],
  );
  return { searchOpen, listActions, closeSearch, searchOpener };
}

/** Home takes the focus of the control that opened it, which is gone then. */
export function useGoHome(select: (id: null) => void) {
  const homeFocus = useRef(false);
  const goHome = useCallback(() => {
    homeFocus.current = true;
    select(null);
  }, [select]);
  return { goHome, homeFocus };
}
