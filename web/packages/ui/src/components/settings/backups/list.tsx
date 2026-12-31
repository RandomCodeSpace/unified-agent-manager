import { List, SettingGroup, UploadIcon } from '@nodaic/ui';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, type BackupItem, type Backups } from '../../../api';
import { backupWhen, jobActive } from '../../../lib/backups';
import { Button } from '../../ui/button';
import { Refusal, Said } from '../parts';
import { focusRow } from './parts';
import { ProgressRow, RunRow, ItemRow } from './rows';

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
  const [asked, setAsked] = useState<{ id: string; what: 'restore' | 'delete' } | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // The file a backup just made: its row has Download as the main action. It is the export the list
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

  async function remove(item: BackupItem) {
    const index = data.items.indexOf(item);
    setAsked(null);
    if (!(await act(() => api.deleteBackup(item.id), 'Could not delete the backup'))) return;
    await refresh();
    // The next one in the list takes the focus of the row that is gone.
    requestAnimationFrame(() => focusRow(null, index));
  }
  function restore(item: BackupItem) {
    setAsked(null);
    void act(() => onRestore(() => api.restoreBackup(item.id, {})), 'Could not restore');
  }

  return (
    <SettingGroup
      title="On this server"
      detail={`UAM keeps the 5 newest. The daily copy keeps 7 days, ${data.daily_copy ? `the last one ${backupWhen(data.daily_copy)}` : 'none yet'}.`}
      aside={
        <>
          <Button
            size="sm"
            variant="secondary"
            data-backups-upload=""
            disabled={!!upload || locked}
            onClick={() => file.current?.click()}
          >
            <UploadIcon />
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
        </>
      }
    >
      {error && <Refusal text={error} />}
      {(upload || data.running || data.items.length > 0) && (
        <List columns aria-label="Backups">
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
              asked={asked?.id === item.id ? asked.what : null}
              onAsk={(what) => setAsked(what && { id: item.id, what })}
              onPreview={() => onPreview(item)}
              onRestore={() => restore(item)}
              onDelete={() => void remove(item)}
            />
          ))}
        </List>
      )}
      {!upload && !data.running && data.items.length === 0 && <Said>No backups yet.</Said>}
      <Said>
        An import replaces the data of this machine and keeps a backup first. The daily copy has the projects, the
        threads and the settings, and not the conversations of Copilot.
      </Said>
    </SettingGroup>
  );
}
