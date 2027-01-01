// Which of the dialogs about one thread is open (ThreadDialogs.tsx), for which thread.
import { useCallback, useMemo, useState } from 'react';
import { useShipConfirm } from '../../lib/useShipConfirm';
import { useUnsavedGuard } from '../../lib/useUnsavedGuard';

type TaskDialog = { kind: 'delete' | 'close'; id: string } | null;

/** Which of them is open, for which thread; `askActions` are the thread's actions that open one. */
export function useThreadDialogs() {
  const [taskDialog, setTaskDialog] = useState<TaskDialog>(null);
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [tryModel, setTryModel] = useState<string | null>(null);
  const unsaved = useUnsavedGuard();
  const { askShip, shipConfirm } = useShipConfirm();
  const { dropUnsaved } = unsaved;
  const setShipOpen = shipConfirm.onOpenChange;
  /** Closes those whose code comes later. */
  const dropThreadDialogs = useCallback(() => {
    setTryModel(null);
    setTaskDialog(null);
    setTaskDialogOpen(false);
    dropUnsaved();
    setShipOpen(false);
  }, [dropUnsaved, setShipOpen]);
  const openTaskDialog = useCallback((d: Exclude<TaskDialog, null>) => {
    setTaskDialog(d);
    setTaskDialogOpen(true);
  }, []);
  const askActions = useMemo(
    () => ({
      ship: askShip,
      remove: (id: string) => openTaskDialog({ kind: 'delete', id }),
      close: (id: string) => openTaskDialog({ kind: 'close', id }),
      tryModel: setTryModel,
    }),
    [askShip, openTaskDialog],
  );
  return {
    question: { taskDialog, taskDialogOpen, setTaskDialog, setTaskDialogOpen },
    tryModel,
    setTryModel,
    unsaved,
    shipConfirm,
    askActions,
    dropThreadDialogs,
  };
}
