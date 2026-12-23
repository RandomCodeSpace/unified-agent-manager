// Revert in Changes: what may be reverted, the call that does it, and the question before a whole file. Work can be
// lost here.
import { useCallback, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, readOnly, type ChangeFile, type SessionSummary } from '../../api';
import { AlertDialog, useConfirm } from '../ui/dialog';

/** A committed rename reverts as a pair: its old path comes back and the new one goes. */
const renamedBack = (f: ChangeFile) => !!f.committed && f.status === 'renamed' && !!f.old_path;

/** Reverts one hunk or one file of a Thread's changes, then reads the list again. */
export function useRevert(session: SessionSummary, reread: () => void) {
  const api = useApi();
  const editable = !readOnly(session);
  const revertible = (f: ChangeFile) => editable && !f.session_tracked && !f.no_revert;
  const confirm = useConfirm<ChangeFile>();
  const [reverting, setReverting] = useState(false);
  const [revertError, setRevertError] = useState<string | null>(null);
  const { id } = session;
  // Stable, so that a long diff is left alone while the panel around it changes.
  const revert = useCallback(
    async (path: string, ...rest: [hunk?: string, digest?: string, oldPath?: string]) => {
      setRevertError(null);
      try {
        await api.revertChange(id, path, ...rest);
        reread();
      } catch (e) {
        // The service's refusal often names the file already, as "<path>: why".
        const message = describeError(e);
        setRevertError(message.includes(`${path}:`) ? message : `Could not revert ${path}: ${message}`);
        throw e;
      }
    },
    [api, id, reread],
  );
  const revertFile = () => {
    const f = confirm.target;
    if (!f) return;
    setReverting(true);
    (renamedBack(f) ? revert(f.path, undefined, f.digest, f.old_path) : revert(f.path, undefined, f.digest))
      .then(confirm.close, () => confirm.close())
      .finally(() => setReverting(false));
  };
  return { revertible, revert, revertError, confirm, reverting, revertFile };
}

/** Asks before a whole file is reverted. */
export function RevertDialog({
  confirm,
  reverting,
  revertFile,
}: Readonly<Pick<ReturnType<typeof useRevert>, 'confirm' | 'reverting' | 'revertFile'>>) {
  return (
    <AlertDialog
      {...confirm.props}
      className="max-w-88"
      title="Revert this file?"
      description={
        confirm.target && renamedBack(confirm.target)
          ? `${confirm.target.old_path} comes back as it was before this thread committed or changed it, and ${confirm.target.path} is deleted. Any other changes made to them are lost too.`
          : confirm.target
            ? `${confirm.target.path} goes back to how it was before this thread ${confirm.target.committed ? 'committed or changed' : 'changed'} it${confirm.target.status === 'untracked' || confirm.target.status === 'added' ? ': the new file is deleted' : ''}. Any other changes made to it are lost too.`
            : undefined
      }
      confirmLabel="Revert file"
      busy={reverting}
      onConfirm={revertFile}
    />
  );
}
