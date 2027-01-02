// The project that the sidebar and Home are filtered to, remembered per browser.
import { useCallback, useMemo, useState } from 'react';
import { readJSON, writeJSON } from './storage';

export const FILTER_KEY = 'uam.projectFilter';

export function useProjectFilter() {
  const [filter, setFilter] = useState<string | null>(() => readJSON<string | null>(FILTER_KEY, null));
  const applyFilter = useCallback((id: string | null) => {
    setFilter(id);
    writeJSON(FILTER_KEY, id);
  }, []);
  const filterActions = useMemo(() => ({ filter, onFilter: applyFilter }), [filter, applyFilter]);
  return { filter, setFilter, filterActions };
}

/** Where a thread leads to of its project: its settings, and Home with only its threads. */
export function useProjectPlaces(
  editProject: (id: string, opener?: Element | null) => void,
  onFilter: (id: string) => void,
  goHome: () => void,
) {
  const showProject = useCallback(
    (id: string) => {
      onFilter(id);
      goHome();
    },
    [onFilter, goHome],
  );
  return useMemo(() => ({ editProject, showProject }), [editProject, showProject]);
}
