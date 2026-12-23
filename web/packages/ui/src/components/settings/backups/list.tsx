import { Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, type BackupItem, type Backups } from '../../../api';
import { backupWhen, jobActive } from '../../../lib/backups';
import { cn } from '../../../lib/cn';
import { Note } from '../../common';
import { AlertDialog, useConfirm } from '../../ui/dialog';
import { Button, corner } from '../../ui/button';
import { focusRow, Heading } from './parts';
import { ProgressRow, RunRow, ItemRow } from './rows';

const listClass = cn('flex flex-col divide-y divide-hairline overflow-hidden border border-hairline', corner.md);

/** The backups kept on the server, newest first, under the run in progress or an upload. */
export function BackupList({
  data,
  locked,
  stalled,
  refresh,
  apply,
  onStopWaiting,
  onPreview,
  onRestore,
}: Readonly<{
  data: Backups;
  /** A restore runs: nothing else may start or go. */
  locked: boolean;
  /** UAM has not come back from the restore in time. */
  stalled: boolean;
  refresh: () => Promise<void>;
  apply: (next: Backups) => void;
  onStopWaiting: () => void;
  onPreview: (item: { id: string; name: string }) => void;
  onRestore: (run: () => Promise<unknown>) => Promise<void>;
}>) {
  const api = useApi();
  const file = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ name: string; fraction: number; abort: () => void } | null>(null);
  const abortUpload = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const removal = useConfirm<BackupItem>();
  const restore = useConfirm<BackupItem>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // The row to focus once the delete's confirmation has closed: the next one in the list.
  const deleted = useRef<number | null>(null);
  // The file a backup just made: its row stays marked, with Download as the main action. It is the export the list
  // gained when the run ended; a failed or cancelled run adds none.
  const [run, setRun] = useState<{ id: string; ids: string[] } | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const exporting = data.running?.kind === 'export' && jobActive(data.running) ? data.running.id : null;
  if (exporting && run?.id !== exporting) setRun({ id: exporting, ids: data.items.map((i) => i.id) });
  else if (!exporting && run) {
    const added = data.items.find((i) => i.kind === 'export' && !run.ids.includes(i.id));
    if (added) setFresh(added.id);
    setRun(null);
  }
  const active = jobActive(data.running);

  // Leaving the page drops an upload under way.
  useEffect(() => () => abortUpload.current?.(), []);

  /** Runs one action at a time; a second press while one runs does nothing. */
  async function act(run: () => Promise<unknown>, failed: string): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await run();
      return true;
    } catch (err) {
      setError(`${failed}: ${describeError(err)}`);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function startUpload(f: File) {
    setError(null);
    const sent = api.uploadBackup(f, (fraction) => setUpload((u) => u && { ...u, fraction }));
    abortUpload.current = sent.abort;
    setUpload({ name: f.name, fraction: 0, abort: sent.abort });
    sent.done.then(
      ({ id }) => {
        abortUpload.current = null;
        setUpload(null);
        onPreview({ id, name: f.name });
      },
      (err: unknown) => {
        abortUpload.current = null;
        setUpload(null);
        if (describeError(err) !== 'Upload cancelled') setError(`Could not upload ${f.name}: ${describeError(err)}`);
      },
    );
  }

  return (
    <div className="flex flex-col gap-3 border-t border-hairline pt-4">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Heading>Backups on this server</Heading>
          <p className="text-caption text-muted">
            UAM keeps the 5 newest. Import replaces this machine&apos;s data and keeps a backup first.
          </p>
        </div>
        <Button
          variant="secondary"
          data-backups-upload=""
          disabled={!!upload || locked}
          onClick={() => file.current?.click()}
        >
          <Upload />
          Upload backup
        </Button>
        <input
          ref={file}
          type="file"
          accept=".tar.gz,.tgz,application/gzip"
          aria-label="Backup file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) startUpload(f);
          }}
        />
      </div>
      {(upload || data.running || data.items.length > 0) && (
        <ul aria-label="Backups" className={listClass}>
          {upload && (
            <ProgressRow
              title={`Uploading ${upload.name}…`}
              share={upload.fraction}
              caption={`${Math.round(upload.fraction * 100)}% sent`}
              action={{ text: 'Cancel', label: `Cancel the upload of ${upload.name}`, onClick: upload.abort }}
            />
          )}
          {data.running && (
            <RunRow
              run={data.running}
              busy={busy}
              stalled={stalled}
              onStopWaiting={onStopWaiting}
              onCancel={() => void act(() => api.cancelBackup().then(apply), 'Could not cancel')}
            />
          )}
          {data.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              fresh={item.id === fresh}
              locked={locked}
              jobRunning={active}
              href={api.backupDownloadUrl(item.id)}
              onPreview={() => onPreview(item)}
              onRestore={() => restore.ask(item)}
              onDelete={() => removal.ask(item)}
            />
          ))}
        </ul>
      )}
      {!upload && !data.running && data.items.length === 0 && <Note>No backups yet.</Note>}
      <p className="text-caption text-muted">
        UAM also copies its projects, threads and settings once a day and keeps the last 7 copies. The copies do not
        hold Copilot&apos;s conversations.{' '}
        {data.daily_copy ? `Last copy: ${backupWhen(data.daily_copy)}.` : 'No copy yet.'}
      </p>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <AlertDialog
        {...removal.props}
        onOpenChange={(open) => !open && !inFlight.current && removal.close()}
        onClosed={() => {
          removal.props.onClosed();
          if (deleted.current === null) return;
          focusRow(null, deleted.current);
          deleted.current = null;
        }}
        title={`Delete ${removal.target?.name ?? 'this backup'}?`}
        description="The file is removed from this server. Copies you downloaded stay."
        confirmLabel="Delete backup"
        danger
        busy={busy}
        onConfirm={() => {
          const item = removal.target;
          if (!item) return;
          const index = data.items.indexOf(item);
          void act(() => api.deleteBackup(item.id), 'Could not delete the backup').then(async (ok) => {
            if (ok) {
              deleted.current = index;
              await refresh();
            }
            removal.close();
          });
        }}
      />
      <AlertDialog
        {...restore.props}
        onOpenChange={(open) => !open && !inFlight.current && restore.close()}
        title={`Restore ${restore.target?.name ?? 'this backup'}?`}
        description="UAM puts this data back in place of its current projects, threads and settings, then restarts. The current data is backed up first."
        confirmLabel="Restore"
        danger
        busy={busy}
        onConfirm={() => {
          const item = restore.target;
          if (!item) return;
          void act(() => onRestore(() => api.restoreBackup(item.id, {})), 'Could not restore').then(() =>
            restore.close(),
          );
        }}
      />
    </div>
  );
}
