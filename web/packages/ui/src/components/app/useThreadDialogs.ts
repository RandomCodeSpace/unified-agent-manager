// Which of the dialogs about one thread is open (ThreadDialogs.tsx), for which thread.
import { useCallback, useMemo, useState } from 'react';
import { codeHere } from '../../lib/useThreadViews';
import { useShipConfirm } from '../../lib/useShipConfirm';
import { useUnsavedGuard } from '../../lib/useUnsavedGuard';

type TaskDialog = { kind: 'delete' | 'close'; id: string } | null;

/** Which of them is open, for which thread; `askActions` are the thread's actions that open one. */
export function useThreadDialogs() {
  const [taskDialog, setTaskDialog] = useState<TaskDialog>(null);
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [tryModel, setTryModel] = useState<string | null>(null);
  const { askShip, shipConfirm } = useShipConfirm();
  const setShipOpen = shipConfirm.onOpenChange;
  const dropPlain = useCallback(() => {
    setTryModel(null);
    setTaskDialog(null);
    setTaskDialogOpen(false);
    setShipOpen(false);
  }, [setShipOpen]);
  const unsaved = useUnsavedGuard(dropPlain);
  const { dropUnsaved, pressOn } = unsaved;
  /** Closes those whose code comes later. */
  const dropThreadDialogs = useCallback(() => {
    dropPlain();
    dropUnsaved();
  }, [dropPlain, dropUnsaved]);
  const askActions = useMemo(() => {
    /** Until their code is here only one waits: the newest. */
    const alone = (open: (id: string) => void) => (id: string) => {
      if (!codeHere()) dropThreadDialogs();
      pressOn(id);
      open(id);
    };
    const ask = (kind: 'delete' | 'close') =>
      alone((id: string) => {
        setTaskDialog({ kind, id });
        setTaskDialogOpen(true);
      });
    return { ship: alone(askShip), remove: ask('delete'), close: ask('close'), tryModel: alone(setTryModel) };
  }, [askShip, pressOn, dropThreadDialogs]);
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
