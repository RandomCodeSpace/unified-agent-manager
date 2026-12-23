import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, isStatus, type BackupPreview } from '../../../api';
import { initialRemap, remapBody } from '../../../lib/backups';
import { useConfirm } from '../../ui/dialog';

/**
 * What the preview holds: the backup as the server reads it, the folder chosen for each Project, the passphrase that
 * unlocks its keys, and the restore under way.
 */
export function useImportPreview(id: string, onRestore: (run: () => Promise<unknown>) => Promise<void>) {
  const api = useApi();
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remap, setRemap] = useState<Record<string, string>>({});
  // The field; the passphrase that unlocked the keys moves out of it into `unlocked`, sent with the restore.
  const [passphrase, setPassphrase] = useState('');
  const unlocked = useRef('');
  const [without, setWithout] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const replace = useConfirm<true>();
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    title.current?.focus();
    let alive = true;
    api.previewBackup(id).then(
      (p) => {
        if (!alive) return;
        setPreview(p);
        setRemap(initialRemap(p.projects));
      },
      (e: unknown) => alive && setLoadError(describeError(e)),
    );
    return () => {
      alive = false;
    };
  }, [api, id]);

  async function unlock() {
    const typed = passphrase;
    setUnlocking(true);
    setUnlockError(null);
    setPassphrase('');
    try {
      const p = await api.previewBackup(id, typed);
      if (p.secrets === 'unlocked') unlocked.current = typed;
      setPreview((prev) => prev && { ...prev, secrets: p.secrets, tries_left: p.tries_left });
    } catch (e) {
      setUnlockError(`Could not check the passphrase: ${describeError(e)}`);
    } finally {
      setUnlocking(false);
    }
  }

  async function restore(p: BackupPreview) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const secret = p.secrets === 'unlocked' && !without ? unlocked.current : '';
    try {
      await onRestore(() =>
        api.restoreBackup(id, {
          remap: remapBody(p.projects, remap),
          ...(secret ? { passphrase: secret } : {}),
          ...(without ? { without_secrets: true } : {}),
        }),
      );
    } catch (e) {
      replace.close();
      if (isStatus(e, 422) && typeof e.body.tries_left === 'number') {
        const tries = e.body.tries_left;
        setPreview((prev) => prev && { ...prev, secrets: 'wrong_passphrase', tries_left: tries });
      } else {
        setError(`Could not import: ${describeError(e)}`);
        // The passphrase is not kept past a failed restore: the keys are locked again.
        setPreview((prev) => prev && (prev.secrets === 'unlocked' ? { ...prev, secrets: 'encrypted' } : prev));
      }
    } finally {
      unlocked.current = '';
      setPassphrase('');
      inFlight.current = false;
      setBusy(false);
    }
  }

  return {
    preview,
    loadError,
    remap,
    setRemap,
    passphrase,
    setPassphrase,
    without,
    setWithout,
    unlocking,
    unlockError,
    unlock,
    busy,
    inFlight,
    error,
    replace,
    restore,
    /** The heading, which takes the focus as the preview opens. */
    title,
  };
}
