// The rows of the drafts of new threads in a list of threads.
import type { TaskActions } from '../components/taskActions';

const ROW = 'draft:';
/** The name of its row: no thread has one like it. */
export const draftRow = (place: string) => ROW + place;
/** Opens the thread of a row, or the draft of a new one. */
export function openRow({ select, openDraft }: Pick<TaskActions, 'select' | 'openDraft'>, id: string) {
  const place = placeOfRow(id);
  if (place === undefined) select(id);
  else openDraft?.(place);
}
/** The place of the draft of a row; none for the row of a thread. */
export const placeOfRow = (id: string) => (id.startsWith(ROW) ? id.slice(ROW.length) : undefined);
