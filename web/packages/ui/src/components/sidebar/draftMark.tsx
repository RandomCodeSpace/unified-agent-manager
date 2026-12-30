import { Pencil } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { hasDraft, watchDrafts } from '../../lib/drafts';

/** A quiet pencil on the row of a Thread that holds a message typed and not sent. It alone draws when that changes. */
/** `open`: the Thread shows its box, so its row has no mark and typing does not draw it. */
export const useDraft = (id: string, open = false) => useSyncExternalStore(watchDrafts, () => !open && hasDraft(id));

export function DraftMark({ id }: Readonly<{ id: string }>) {
  if (!useDraft(id)) return null;
  return (
    <span data-draft-mark="" className="flex shrink-0 items-center text-muted">
      <Pencil aria-hidden="true" className="size-3" />
      <span className="sr-only">, Draft</span>
    </span>
  );
}
