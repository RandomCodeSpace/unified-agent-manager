// The dialogs about one thread: Delete, Close conversation, unsaved work before Settle or Archive, Ship, and Try
// another model.
import { useCallback, useMemo, useState, type Dispatch, type RefObject } from 'react';
import type { SessionSummary } from '../../api';
import { useApi } from '../../ApiContext';
import { sessionsUpdate } from '../../lib/overlays';
import type { useRunTask } from '../../lib/useRunTask';
import { useShipConfirm } from '../../lib/useShipConfirm';
import type { ThreadViews } from '../../lib/useThreadViews';
import { useUnsavedGuard } from '../../lib/useUnsavedGuard';
import type { Action, State } from '../../state';
import { useOpenAnchor } from '../ui/confirm';

type TaskDialog = { kind: 'delete' | 'close'; id: string } | null;

/** Which of them is open, for which thread; `askActions` are the thread's actions that open one. */
export function useThreadDialogs(latestSessions: RefObject<SessionSummary[]>) {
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
      ship: (id: string) => {
        const session = latestSessions.current.find((s) => s.id === id);
        if (session) askShip(session);
      },
      remove: (id: string) => openTaskDialog({ kind: 'delete', id }),
      close: (id: string) => openTaskDialog({ kind: 'close', id }),
      tryModel: setTryModel,
    }),
    [latestSessions, askShip, openTaskDialog],
  );
  return {
    question: { taskDialog, taskDialogOpen, setTaskDialog, setTaskDialogOpen },
    tryModel,
    setTryModel,
    unsaved,
    askShip,
    shipConfirm,
    askActions,
    dropThreadDialogs,
  };
}

export function ThreadDialogs({
  dialogs: { question, tryModel, setTryModel, unsaved, askShip, shipConfirm },
  views,
  state,
  dispatch,
  tasks: { busyTasks, runTask },
  rerun,
  onDeleted,
}: Readonly<{
  dialogs: ReturnType<typeof useThreadDialogs>;
  /** The code of the dialogs, once it is here. */
  views: ThreadViews | null;
  state: State;
  dispatch: Dispatch<Action>;
  tasks: ReturnType<typeof useRunTask>;
  rerun: (id: string, model?: string) => Promise<void>;
  /** What this page keeps of the Thread goes. */
  onDeleted: (id: string) => void;
}>) {
  const api = useApi();
  const { taskDialog, taskDialogOpen, setTaskDialog, setTaskDialogOpen } = question;
  const { ConfirmDialog, TryModelDialog, SettleGuard, ShipDialog } = views ?? {};
  const dialogTask = taskDialog ? state.sessions.find((s) => s.id === taskDialog.id) : undefined;
  const dialogBusy = !!taskDialog && !!busyTasks[taskDialog.id];
  const dialogTaskName = dialogTask ? `“${dialogTask.name || dialogTask.title || 'this thread'}”` : 'this thread';
  const dialogScratch = state.projects.some((p) => p.scratch && p.id === dialogTask?.project_id);

  const anchor = useOpenAnchor(taskDialogOpen);

  async function confirmTaskDialog() {
    if (!taskDialog) return;
    const { kind, id } = taskDialog;
    try {
      if (kind === 'close') await runTask(id, () => api.close(id), 'close the conversation');
      else {
        await runTask(id, () => api.deleteSession(id), 'delete the thread');
        onDeleted(id);
        sessionsUpdate(() => dispatch({ type: 'remove_session', id }));
      }
    } catch {
      // Reported on the notice line.
    }
    setTaskDialogOpen(false);
  }

  return (
    <>
      {ConfirmDialog && (
        <>
          <ConfirmDialog
            open={taskDialogOpen && taskDialog?.kind === 'delete'}
            anchor={anchor}
            onOpenChange={(o) => !o && setTaskDialogOpen(false)}
            onClosed={() => setTaskDialog(null)}
            title={`Delete ${dialogTaskName}?`}
            description={
              dialogScratch
                ? 'This removes the thread from UAM, with its folder unless another thread works there, and cannot be undone; the provider conversation on the host is untouched.'
                : 'This removes the thread from UAM and cannot be undone; the provider conversation on the host is untouched.'
            }
            confirmLabel="Delete thread"
            variant="danger"
            disabled={dialogBusy}
            onConfirm={confirmTaskDialog}
          />
          <ConfirmDialog
            open={taskDialogOpen && taskDialog?.kind === 'close'}
            anchor={anchor}
            onOpenChange={(o) => !o && setTaskDialogOpen(false)}
            onClosed={() => setTaskDialog(null)}
            title="Close this conversation?"
            description="Closing disconnects the provider conversation. The thread and its conversation ID are kept, so nothing is deleted; sending another prompt reopens the same conversation. To interrupt the current turn without closing, use Stop instead."
            confirmLabel="Close conversation"
            disabled={dialogBusy}
            onConfirm={confirmTaskDialog}
          />
        </>
      )}
      {SettleGuard && <SettleGuard {...unsaved.guard} />}
      {ShipDialog && (
        <ShipDialog
          {...shipConfirm}
          onShip={(id, merge, accept) =>
            void runTask(id, () => api.ship(id, merge, accept), 'ship the thread').catch(async () => {
              if (!accept) return;
              // The question was older than the Ship: it is asked again as things are now.
              const now = await api.session(id).catch(() => null);
              if (now && now.ship?.accept_review !== accept) askShip(now);
            })
          }
        />
      )}
      {TryModelDialog && (
        <TryModelDialog
          session={state.sessions.find((s) => s.id === tryModel) ?? null}
          onClose={() => setTryModel(null)}
          onRun={(model) => rerun(tryModel ?? '', model)}
        />
      )}
    </>
  );
}
