import { Pencil } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { hasDraft, watchDrafts } from '../../lib/drafts';

/** A quiet pencil on the row of a Thread that holds a message typed and not sent. It alone draws when that changes. */
export function DraftMark({ id }: Readonly<{ id: string }>) {
  const draft = useSyncExternalStore(watchDrafts, () => hasDraft(id));
  if (!draft) return null;
  return (
    <span data-draft-mark="" className="flex shrink-0 items-center text-muted">
      <Pencil aria-hidden="true" className="size-3" />
      <span className="sr-only">, Draft</span>
    </span>
  );
}
