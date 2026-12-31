// Settings (a dialog) and Routines (a page), drawn over the thread, which stays mounted behind them.
import { Suspense, useLayoutEffect, useState } from 'react';
import type { NewRoutine, RoutineDraft } from '../routineFields';
import { usePage } from '../../lib/page';
import { usePane } from '../../lib/shownPane';
import { ALL_ROUTINES } from '../../lib/useHashRoute';
import type { ViewState } from '../../lib/useViewState';
import { UsagePage } from '../UsageButton';
import { ConnectionBanner } from './PageBars';
import { ViewLoading } from '../Panes';
import { useWindows } from '../ui/late';
import { Contained } from '../VisualBoundary';
import { lazyAgain } from '../../lib/lazyAgain';

/** Settings and Routines are off the first paint: each loads with its first open and stays. */
const SettingsView = lazyAgain(() => import('../Settings').then((m) => ({ default: m.SettingsView })));
const RoutinesView = lazyAgain(() => import('../Routines').then((m) => ({ default: m.RoutinesView })));

export function SettingsOver({
  view: { settingsOpen, settingsAt },
  onClose,
  onLogout,
}: Readonly<{
  view: ViewState;
  onClose: () => void;
  /** None where the service has no sign-in. */
  onLogout: (() => void) | undefined;
}>) {
  const windows = useWindows(settingsOpen, onClose);
  if (!settingsOpen || !windows) return null;
  const { tokenPricesRequest, accountFocus, modelsFocus, pageFocus } = settingsAt;
  return (
    <windows.Dialog
      open
      header={false}
      aria-label="Settings"
      onOpenChange={(open) => !open && onClose()}
      // Settings has an address: Back leaves it by that.
      closeOnBack={false}
      finalFocus={false}
      className="min-[40rem]:h-[min(96dvh,58rem)] min-[40rem]:w-[min(92vw,70rem)]"
    >
      {(close) => (
        <div data-view="" className="flex min-h-0 flex-1 flex-col">
          <ConnectionBanner />
          <Contained what="Settings" of="settings" close={{ label: 'Close settings', onClose }}>
            <Suspense fallback={<ViewLoading leading={null} />}>
              <SettingsView
                close={close}
                onLogout={onLogout}
                tokenPricesRequest={tokenPricesRequest}
                focusAccount={accountFocus ?? undefined}
                focusModels={modelsFocus}
                focusPage={pageFocus?.page}
                focusSetting={pageFocus?.setting}
              />
            </Suspense>
          </Contained>
        </div>
      )}
    </windows.Dialog>
  );
}

/** Routines with the projects and threads that they name. */
function Routines(shown: Readonly<Omit<Parameters<typeof RoutinesView>[0], 'projects' | 'sessions'>>) {
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  return <RoutinesView {...shown} projects={projects} sessions={sessions} />;
}

export function RoutinesOver({
  view: { settingsOpen, usageOpen, routinesFor, newRoutineRequest, set },
  leading,
  onOpenTask,
  onClose,
}: Readonly<{
  view: ViewState;
  leading: React.ReactNode;
  onOpenTask: (id: string) => void;
  onClose: () => void;
}>) {
  const [drafts] = useState(() => new Map<string, NewRoutine>());
  const [unsaved] = useState(() => new Map<string, Partial<RoutineDraft>>());
  const covered = usePane((pane) => pane.covered);
  const lost = usePane((pane) => pane.routinesLost);
  const { setRoutinesFor } = set;
  useLayoutEffect(() => {
    if (lost) setRoutinesFor(null);
  }, [lost, setRoutinesFor]);
  return (
    <Suspense
      fallback={
        <div className="absolute inset-0 flex flex-col bg-canvas">
          <ViewLoading leading={leading} />
        </div>
      }
    >
      {covered && !settingsOpen && (
        <div data-view="" className="absolute inset-0 flex flex-col bg-canvas">
          <Contained what="This view" of={routinesFor}>
            {usageOpen ? (
              <UsagePage
                leading={leading}
                onClose={onClose}
                onAddPrices={() => set.putSettings({ tokenPrices: true }, true)}
              />
            ) : (
              <Routines
                leading={leading}
                drafts={drafts}
                unsaved={unsaved}
                onBackups={() => set.putSettings({ page: { page: 'backups' } }, true)}
                newRoutineRequest={newRoutineRequest}
                scope={routinesFor === ALL_ROUTINES ? null : routinesFor}
                onScope={(id) => setRoutinesFor(id ?? ALL_ROUTINES)}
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
