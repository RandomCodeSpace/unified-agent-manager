// Settings, Routines and Usage: pages drawn over the thread, which stays mounted behind them.
import { Suspense, useState } from 'react';
import type { NewRoutine, RoutineDraft } from '../routineFields';
import { usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import { ALL_ROUTINES } from '../../lib/useHashRoute';
import type { ViewState } from '../../lib/useViewState';
import { UsagePage } from '../UsageButton';
import { ViewLoading } from '../Panes';
import { Contained } from '../VisualBoundary';
import { lazyAgain } from '../../lib/lazyAgain';

/** Settings and Routines are off the first paint: each loads with its first open and stays. */
const SettingsView = lazyAgain(() => import('../Settings').then((m) => ({ default: m.SettingsView })));
const RoutinesView = lazyAgain(() => import('../Routines').then((m) => ({ default: m.RoutinesView })));

/** What is typed in Settings and not saved, by the setting: it stays as long as this window is signed in. Never a secret. */
const typed = () => new Map<string, unknown>();
/** What Settings read last and shows until it read it again: nobody loses it with the page. */
const isTyped = (name: string) => !name.startsWith('last ');

export function SettingsOver({
  view: { page },
  ...props
}: Readonly<{
  view: ViewState;
  /** Opens another page of Settings; `step` when Back takes that back. */
  onPage: (page: string, step?: boolean) => void;
  onClose: () => void;
  /** None where the service has no sign-in. */
  onLogout: (() => void) | undefined;
}>) {
  const [kept] = useState(typed);
  // `data-draft`: an update of the page waits while something here is not saved.
  if (page?.kind !== 'settings') return [...kept.keys()].some(isTyped) ? <span hidden data-draft="" /> : null;
  return (
    <div data-view="" data-draft="" className="absolute inset-0 flex flex-col bg-canvas">
      <Contained what="Settings" of="settings" close={{ label: 'Close Settings', onClose: props.onClose }}>
        <Suspense fallback={<ViewLoading leading={null} />}>
          <SettingsView at={page.at} kept={kept} {...props} />
        </Suspense>
      </Contained>
    </div>
  );
}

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

/** Routines with the projects and threads that they name. */
function Routines(shown: Readonly<Omit<Parameters<typeof RoutinesView>[0], 'projects' | 'sessions'>>) {
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  return <RoutinesView {...shown} projects={projects} sessions={sessions} />;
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
  const shown = usePane((pane) => pane.pageShown);
  const open = shown && (page?.kind === 'usage' || page?.kind === 'routines') ? page : null;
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
          <Contained what="This view" of={open.kind === 'routines' ? open.project : null}>
            {open.kind === 'usage' ? (
              <UsagePage
                leading={leading}
                onClose={onClose}
                onAddPrices={() => set.putPage({ kind: 'settings', at: { page: 'models', setting: 'token-prices' } })}
              />
            ) : (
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
            )}
          </Contained>
        </div>
      )}
    </Suspense>
  );
}
