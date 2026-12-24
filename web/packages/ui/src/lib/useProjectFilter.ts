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
