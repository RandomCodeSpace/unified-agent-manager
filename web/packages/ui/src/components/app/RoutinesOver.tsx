// Routines, a page over the thread, which stays mounted behind it.
import { Suspense, useState } from 'react';
import type { NewRoutine, RoutineDraft } from '../routineFields';
import { usePane } from '../../lib/shownPane';
import { ALL_ROUTINES } from '../../lib/useHashRoute';
import type { ViewState } from '../../lib/useViewState';
import { ViewLoading } from '../Panes';
import { Contained } from '../VisualBoundary';
import { lazyAgain } from '../../lib/lazyAgain';

/** Off the first paint: it loads with its first open and stays. */
const Routines = lazyAgain(() => import('../Routines').then((m) => ({ default: m.RoutinesPage })));

/** What is written in Routines and not saved, by its project or its routine. `tell` is called at each change. */
class Written<T> extends Map<string, T> {
  readonly #tell: () => void;
  constructor(tell: () => void) {
    super();
    this.#tell = tell;
  }
  override set(key: string, value: T) {
    super.set(key, value);
    this.#tell();
    return this;
  }
  override delete(key: string) {
    const had = super.delete(key);
    this.#tell();
    return had;
  }
}

export function RoutinesOver({
  view: { page, set },
  leading,
  onOpenTask,
  onClose,
}: Readonly<{
  view: ViewState;
  leading: React.ReactNode;
  onOpenTask: (id: string) => void;
  onClose: () => void;
}>) {
  const [written, setWritten] = useState(false);
  const [{ drafts, unsaved }] = useState(() => {
    const tell = () => setWritten(drafts.size + unsaved.size > 0);
    const drafts = new Written<NewRoutine>(tell);
    const unsaved = new Written<Partial<RoutineDraft>>(tell);
    return { drafts, unsaved };
  });
  const shown = usePane((pane) => pane.under);
  const open = shown && page?.kind === 'routines' ? page : null;
  return (
    <Suspense
      fallback={
        <div className="absolute inset-0 flex flex-col bg-canvas">
          <ViewLoading leading={leading} />
        </div>
      }
    >
      {written && <span hidden data-draft="" />}
      {open && (
        <div data-view="" className="absolute inset-0 flex flex-col bg-canvas">
          <Contained what="This view" of={open.project}>
            <Routines
              leading={leading}
              drafts={drafts}
              unsaved={unsaved}
              onBackups={() => set.putPage({ kind: 'settings', at: { page: 'backups' } })}
              newRoutineRequest={open.request}
              scope={open.project === ALL_ROUTINES ? null : open.project}
              onScope={(id) => set.turnRoutines(id ?? ALL_ROUTINES)}
              onOpenTask={onOpenTask}
              onClose={onClose}
            />
          </Contained>
        </div>
      )}
    </Suspense>
  );
}
