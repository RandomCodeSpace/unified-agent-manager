// The lists of threads on the screen (components/sidebar/threadRows.tsx). A thread that a press in one of them takes
// away keeps its row there for some time, with Undo in it.
import { useEffect, type RefObject } from 'react';
import type { RowsControl } from '@nodaic/ui';

type Leave = RowsControl['leave'];

const lists = new Set<RefObject<RowsControl | null>>();

export function useRowList(control: RefObject<RowsControl | null>) {
  useEffect(() => {
    lists.add(control);
    return () => void lists.delete(control);
  }, [control]);
}

/** In each list that has the row, before the row goes. `false`: none has it. */
export function leaveRow(...row: Parameters<Leave>): boolean {
  return [...lists].map((list) => !!list.current?.leave(...row)).includes(true);
}
