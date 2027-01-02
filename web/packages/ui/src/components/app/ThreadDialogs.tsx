// The dialogs about one thread and its group.
import { ConfirmDialog } from '@nodaic/ui';
import { memo } from 'react';
import { useApi } from '../../ApiContext';
import { lastPrompt } from '../../lib/history';
import { sessionsUpdate } from '../../lib/overlays';
import { usePage, useStore } from '../../lib/page';
import type { useRunTask } from '../../lib/useRunTask';
import { TryModelDialog } from '../Assist';
import { SettleGuard } from '../SettleGuard';
import { ShipDialog } from '../ShipDialog';
import { useOpenAnchor } from '../ui/confirm';
import { EditGroup } from './EditGroup';
import type { useThreadDialogs } from './useThreadDialogs';

export const ThreadDialogs = memo(function ThreadDialogs({
  dialogs: { question, group, setGroup, tryModel, setTryModel, unsaved, shipConfirm },
  tasks: { busyTasks, runTask },
  rerun,
  onDeleted,
}: Readonly<{
  dialogs: ReturnType<typeof useThreadDialogs>;
  tasks: ReturnType<typeof useRunTask>;
  rerun: (id: string, model?: string) => Promise<void>;
  /** What this page keeps of the Thread goes. */
  onDeleted: (id: string) => void;
}>) {
  const api = useApi();
  const { dispatch } = useStore();
  const { taskDialog, taskDialogOpen, setTaskDialog, setTaskDialogOpen } = question;
  const dialogTask = usePage((s) => (taskDialog ? s.sessions.find(({ id }) => id === taskDialog.id) : undefined));
  const dialogBusy = !!taskDialog && !!busyTasks[taskDialog.id];
  const dialogTaskName = dialogTask ? `“${dialogTask.name || dialogTask.title || 'this thread'}”` : 'this thread';
  const dialogScratch = usePage((s) => s.projects.some((p) => p.scratch && p.id === dialogTask?.project_id));
  const { target: ship, ...shipDialog } = shipConfirm;
  const shipped = usePage((s) => (ship ? s.sessions.find(({ id }) => id === ship.id) : undefined));
  const tried = usePage((s) => (tryModel ? s.sessions.find(({ id }) => id === tryModel) : undefined));
  // The files of its last message, which a second run does not send: known for the thread that is open.
  const triedFiles = usePage((s) =>
    tryModel && s.detail?.id === tryModel ? (lastPrompt(s.detail.items)?.attachments?.length ?? 0) : 0,
  );

  const anchor = useOpenAnchor(taskDialogOpen);

  async function confirmTaskDialog() {
    if (!taskDialog) return;
    const { kind, id } = taskDialog;
    try {
      if (kind === 'close') await runTask(id, () => api.close(id), 'close the conversation');
      else if (kind === 'delete') {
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
      {group && (
        <EditGroup
          key={group.turn}
          target={group}
          open={group.open}
          close={() => setGroup({ ...group, open: false })}
          onClosed={() => setGroup(null)}
        />
      )}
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
        // The popup that asked says at once that it is closed, and would keep the focus itself.
        finalFocus={() => (anchor instanceof HTMLElement ? anchor : null)}
        onOpenChange={(o) => !o && setTaskDialogOpen(false)}
        onClosed={() => setTaskDialog(null)}
        title="Close this conversation?"
        description="Nothing is deleted: your next message opens the same conversation again. To end only the current turn, use Stop."
        confirmLabel="Close conversation"
        disabled={dialogBusy}
        onConfirm={confirmTaskDialog}
      />
      <SettleGuard {...unsaved.guard} />
      <ShipDialog {...shipDialog} session={shipped} anchor={ship?.anchor ?? null} />
      <TryModelDialog
        session={tried ?? null}
        files={triedFiles}
        onClose={() => setTryModel(null)}
        onRun={(model) => rerun(tryModel ?? '', model)}
      />
    </>
  );
});
