// Settings (a dialog) and Routines (a page), drawn over the thread, which stays mounted behind them.
import { Suspense } from 'react';
import type { ShownPane } from '../../lib/shownPane';
import { ALL_ROUTINES } from '../../lib/useHashRoute';
import type { ViewState } from '../../lib/useViewState';
import type { State } from '../../state';
import { ViewLoading } from '../Panes';
import { CommandDialog } from '../ui/dialog';
import { Contained } from '../VisualBoundary';
import { lazyAgain } from '../../lib/lazyAgain';

/** Settings and Routines are off the first paint: each loads with its first open and stays. */
const SettingsView = lazyAgain(() => import('../Settings').then((m) => ({ default: m.SettingsView })));
const RoutinesView = lazyAgain(() => import('../Routines').then((m) => ({ default: m.RoutinesView })));

export function SettingsOver({
  at: { tokenPricesRequest, accountFocus, modelsFocus, pageFocus },
  onClose,
  onLogout,
}: Readonly<{
  at: ViewState['settingsAt'];
  onClose: () => void;
  /** None where the service has no sign-in. */
  onLogout: (() => void) | undefined;
}>) {
  return (
    <CommandDialog
      open
      centered
      routed
      label="Settings"
      onOpenChange={(open) => !open && onClose()}
      finalFocus={false}
      className="h-[min(94dvh,58rem)] max-w-[min(92vw,70rem)] overflow-hidden bg-canvas max-sm:h-full max-sm:pb-0 dark:[--color-canvas:var(--color-float)]"
    >
      <div data-view="" className="flex min-h-0 flex-1 flex-col">
        <Contained what="Settings" of="settings" close={{ label: 'Close settings', onClose }}>
          <Suspense fallback={<ViewLoading leading={null} />}>
            <SettingsView
              onClose={onClose}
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
    </CommandDialog>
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
