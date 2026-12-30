// Settings (a dialog) and Routines (a page), drawn over the thread, which stays mounted behind them.
import { Suspense } from 'react';
import type { ShownPane } from '../../lib/shownPane';
import { ALL_ROUTINES } from '../../lib/useHashRoute';
import type { ViewState } from '../../lib/useViewState';
import type { Connection, State } from '../../state';
import { ConnectionBanner } from './PageBars';
import { ViewLoading } from '../Panes';
import { useWindows } from '../ui/late';
import { Contained } from '../VisualBoundary';
import { lazyAgain } from '../../lib/lazyAgain';

/** Settings and Routines are off the first paint: each loads with its first open and stays. */
const SettingsView = lazyAgain(() => import('../Settings').then((m) => ({ default: m.SettingsView })));
const RoutinesView = lazyAgain(() => import('../Routines').then((m) => ({ default: m.RoutinesView })));

export function SettingsOver({
  connection,
  view: { settingsOpen, settingsAt },
  onClose,
  onLogout,
}: Readonly<{
  connection: Connection;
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
          <ConnectionBanner connection={connection} />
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

export function RoutinesOver({
  pane: { covered },
  view: { settingsOpen, routinesFor, newRoutineRequest, set },
  state,
  leading,
  onOpenTask,
  onClose,
}: Readonly<{
  pane: ShownPane;
  view: ViewState;
  state: State;
  leading: React.ReactNode;
  onOpenTask: (id: string) => void;
  onClose: () => void;
}>) {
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
            <RoutinesView
              leading={leading}
              newRoutineRequest={newRoutineRequest}
              projects={state.projects}
              scope={routinesFor === ALL_ROUTINES ? null : routinesFor}
              onScope={(id) => set.setRoutinesFor(id ?? ALL_ROUTINES)}
              sessions={state.sessions}
              onOpenTask={onOpenTask}
              onClose={onClose}
            />
          </Contained>
        </div>
      )}
    </Suspense>
  );
}
