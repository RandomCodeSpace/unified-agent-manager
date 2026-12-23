import { Check, X } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type Backups } from '../../api';
import {
  backupEventsFor,
  backupsEvent,
  countsText,
  jobActive,
  markImportSeen,
  mergeBackups,
  RESTART_WAIT_MS,
  seenImport,
} from '../../lib/backups';
import { cn } from '../../lib/cn';
import { Note, Skeleton, useApp } from '../common';
import type { SettingsPage } from '../SettingsNav';
import { Button, corner } from '../ui/button';
import { PendingSection, Section, type AddSetting } from './parts';
import { focusRow } from './backups/parts';
import { MakeBackup } from './backups/makeBackup';
import { BackupList } from './backups/list';
import { ImportPreview } from './backups/importPreview';

/** The page's subtitle under its title and switch. */
export const BACKUPS_SUBTITLE =
  'Move projects, threads and settings to another machine. Copilot sign-in never leaves this machine.';

/**
 * Settings → Server → Backups (mock D): Make backup, the backups kept on the server, Upload backup, and the import
 * preview as a page of its own. The Features switch controls whether the page is available.
 * A restore is the server's running job (kind `restore`); once UAM has restarted,
 * `last_import` says what came in until this browser dismisses it.
 */
export function BackupsSettings({
  enabled,
  page,
  onOpenPage,
}: Readonly<{
  enabled: boolean;
  page: (body: ReactNode) => ReactNode;
  onOpenPage: (id: SettingsPage) => void;
}>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const [data, setData] = useState<Backups | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null);
  const [seen, setSeen] = useState(seenImport);
  const [stalled, setStalled] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [reload, setReload] = useState(0);
  // Another service (a connected instance) starts afresh: nothing of the last one's list, preview or wait stays.
  const [forApi, setForApi] = useState(api);
  if (forApi !== api) {
    setForApi(api);
    setData(null);
    setLoadError(null);
    setPreview(null);
    setStalled(false);
    setGaveUp(false);
  }
  // Every read and applied frame takes a number; a read answered after a newer one is dropped.
  const seq = useRef(0);
  // The last SSE frame's own `seq`: an older frame is dropped. A read resets it (a restarted service counts anew).
  const frameSeq = useRef(0);
  // The page as last rendered, for the event listener: a frame merges into it, or a read fetches it first.
  const current = useRef<Backups | null>(null);
  useEffect(() => {
    current.current = data;
  });
  // Where focus goes when the preview closes: the row it was opened from, or the running restore.
  const returnTo = useRef<string | null>(null);

  const apply = useCallback((next: Backups) => {
    seq.current++;
    frameSeq.current = 0;
    setData(next);
    setLoadError(null);
  }, []);

  /** Reads the page; `quiet` leaves a failure unsaid (the service is restarting). */
  const refresh = useCallback(
    (quiet = false) => {
      const mine = ++seq.current;
      return api.backups().then(
        (next) => {
          if (mine !== seq.current) return;
          frameSeq.current = 0;
          setData(next);
          setLoadError(null);
        },
        (e: unknown) => {
          if (mine === seq.current && !quiet) setLoadError(describeError(e));
        },
      );
    },
    [api],
  );

  useEffect(() => {
    if (!enabled) return;
    // Starting a read; a new effect's read is newer than any still out from the last one.
    void refresh();
    const target = backupEventsFor(api);
    const onEvent = (e: Event) => {
      const frame = backupsEvent((e as CustomEvent).detail);
      if (!frame || !current.current) {
        void refresh();
        return;
      }
      if (frame.seq <= frameSeq.current) return;
      frameSeq.current = frame.seq;
      seq.current++;
      setData((d) => d && mergeBackups(d, frame));
    };
    target.addEventListener('backups', onEvent);
    return () => target.removeEventListener('backups', onEvent);
  }, [api, enabled, refresh, reload]);

  // A restore under way: the stream goes with the old process, so the page is read every 2 s until the job is gone.
  const restoring = data?.running?.kind === 'restore' && jobActive(data.running);
  useEffect(() => {
    if (!restoring || gaveUp) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > RESTART_WAIT_MS) setStalled(true);
      void refresh(true);
    }, 2000);
    return () => clearInterval(timer);
  }, [restoring, gaveUp, refresh]);
  // Once it has gone, the wait is over and the catalogs (Copilot's sign-in) are read again.
  const [wasRestoring, setWasRestoring] = useState(false);
  if (restoring !== wasRestoring) {
    setWasRestoring(restoring);
    if (!restoring) {
      setStalled(false);
      setGaveUp(false);
    }
  }
  const readCatalogs = useEffectEvent(refreshMeta);
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current && !restoring) readCatalogs();
    ran.current = restoring;
  }, [restoring]);

  useEffect(() => {
    if (preview || !returnTo.current) return;
    const to = returnTo.current;
    returnTo.current = null;
    focusRow(to);
  }, [preview]);

  async function startRestore(run: () => Promise<unknown>) {
    await run();
    returnTo.current = 'running';
    setPreview(null);
    void refresh();
  }

  function openPreview(item: { id: string; name: string }) {
    returnTo.current = item.id;
    setPreview({ id: item.id, name: item.name });
  }

  if (preview && enabled)
    return (
      <ImportPreview
        key={preview.id}
        id={preview.id}
        name={preview.name}
        onBack={() => setPreview(null)}
        onRestore={startRestore}
      />
    );

  const last = data?.last_import;
  const signedOut = !!meta?.providers.some((p) => p.name === 'copilot' && p.signed_out);
  let body: ReactNode = null;
  if (enabled)
    body = (
      <>
        {loadError && (
          <Note tone="error" role="alert">
            Could not read the backups: {loadError}{' '}
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>
              Retry
            </Button>
          </Note>
        )}
        {data && (
          <>
            <MakeBackup data={data} refresh={refresh} />
            <BackupList
              data={data}
              locked={restoring}
              stalled={stalled && !gaveUp}
              refresh={refresh}
              apply={apply}
              onStopWaiting={() => setGaveUp(true)}
              onPreview={openPreview}
              onRestore={(run) => startRestore(run)}
            />
          </>
        )}
        {!data && !loadError && <Skeleton label="Loading backups…" rows={3} />}
      </>
    );
  return (
    <>
      {enabled && last && last.at !== seen && !restoring && (
        <ImportBanner
          counts={last.counts}
          signedOut={signedOut}
          onSignIn={() => onOpenPage('copilot')}
          onDismiss={() => {
            markImportSeen(last.at);
            setSeen(last.at);
          }}
        />
      )}
      {page(body)}
    </>
  );
}

/** What the last restore brought in, after UAM restarted, and the next step while Copilot is signed out. */
function ImportBanner({
  counts,
  signedOut,
  onSignIn,
  onDismiss,
}: Readonly<{
  counts: { projects: number; threads: number; routines: number };
  signedOut: boolean;
  onSignIn: () => void;
  onDismiss: () => void;
}>) {
  return (
    <div
      role="status"
      className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 bg-success-wash px-4 py-3', corner.md)}
    >
      <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-ui font-semibold text-ink">Imported {countsText(counts)}</p>
        {signedOut && <p className="text-caption text-body">Threads cannot run until you sign in to GitHub Copilot.</p>}
      </div>
      {signedOut && (
        <Button variant="primary" onClick={onSignIn}>
          Sign in to Copilot
        </Button>
      )}
      <Button size="icon" aria-label="Dismiss" className="text-muted" onClick={onDismiss}>
        <X />
      </Button>
    </div>
  );
}

export function searchBackups(add: AddSetting) {
  add('backups', 'backup-usage', 'Include the detailed usage database', 'make backup export');
  add('backups', 'backup-keys', 'Include keys and tokens', 'make backup export secrets passphrase');
}

export function BackupsPage({ open }: Readonly<{ open: (id: SettingsPage) => void }>) {
  const { settings, loaded } = useApp();
  return loaded ? (
    <BackupsSettings
      enabled={!!settings.backups}
      onOpenPage={open}
      page={(body) => (
        <Section id="backups" title="Backups" subtitle={BACKUPS_SUBTITLE}>
          {body}
        </Section>
      )}
    />
  ) : (
    <PendingSection id="backups" title="Backups" label="Loading settings…" />
  );
}
